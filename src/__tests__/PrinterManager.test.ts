import { PrintCommand, PrinterManager } from "../PrinterManager";
import { __resetSessionForTests } from "../session";
import { resetSim, sim } from "./fakeNative";

jest.mock(
  "../ReactNativeEpsonEposModule",
  () => require("./fakeNative").fakeNativeModule,
);

const PRINTER = {
  target: "TCP:10.0.0.5",
  ip: "10.0.0.5",
  mac: "00:11:22:33:44:55",
  name: "TM-m30III",
};

const ticket = (text: string): PrintCommand[] => [
  { type: "align", align: "center" },
  { type: "text", text: `${text}\n` },
  { type: "feed", lines: 1 },
  { type: "cut" },
];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const count = (name: string) =>
  sim.calls.filter((call) => call === name).length;

let manager: PrinterManager;

beforeEach(() => {
  resetSim();
  __resetSessionForTests();
  manager = new PrinterManager({
    retryDelayMs: 1,
    idleDisconnectMs: 0,
    settleFactor: 0,
  });
  manager.setPrinter(PRINTER);
});

describe("PrinterManager", () => {
  it("prints and reuses the connection", async () => {
    await manager.print(ticket("A"));
    await manager.print(ticket("B"));
    expect(sim.printed).toHaveLength(2);
    expect(count("connect")).toBe(1);
    expect(manager.getState().status).toBe("connected");
  });

  it("serializes concurrent jobs without mixing their commands", async () => {
    await Promise.all(
      ["1", "2", "3", "4", "5"].map((n) => manager.print(ticket(n))),
    );
    expect(sim.printed).toHaveLength(5);
    sim.printed.forEach((job, index) => {
      expect(job.filter((cmd) => cmd.startsWith("addText("))).toEqual([
        `addText(${index + 1}\n)`,
      ]);
    });
  });

  it("reconnects and replays the job when the connection dropped", async () => {
    await manager.print(ticket("A"));
    sim.dropOnSend = 1;
    const result = await manager.print(ticket("B"));
    expect(result.attempts).toBe(2);
    expect(sim.printed).toHaveLength(2);
    expect(sim.printed[1]).toContain("addText(B\n)");
    expect(manager.getState().stats.retries).toBe(1);
  });

  it("retries a job sent while the printer was still busy", async () => {
    sim.printDurationMs = 80;
    manager.configure({ retryDelayMs: 50 });
    await manager.print(ticket("A"));
    await manager.print(ticket("B"));
    expect(sim.printed).toHaveLength(2);
    expect(sim.hungCalls).toBe(0);
  });

  it("does not need retries when the settle estimate covers the print time", async () => {
    sim.printDurationMs = 80;
    manager.configure({ settleFactor: 1 });
    await manager.print(ticket("A"));
    const result = await manager.print(ticket("B"));
    expect(result.attempts).toBe(1);
  });

  it("does not retry invalid jobs", async () => {
    await expect(
      manager.print([{ type: "image", base64: "%%%", width: 10, height: 10 }]),
    ).rejects.toMatchObject({ code: "ERR_INVALID_ARGUMENT" });
    expect(count("connect")).toBe(1);
    expect(sim.printed).toHaveLength(0);
  });

  it("fails after maxAttempts when the printer is unreachable", async () => {
    sim.reachableIps.clear();
    manager.configure({ rediscover: false });
    await expect(manager.print(ticket("A"))).rejects.toMatchObject({
      retryable: true,
    });
    expect(manager.getState().stats.jobsFailed).toBe(1);
    expect(manager.getState().status).toBe("disconnected");
  });

  it("finds the printer again by MAC when its IP changed", async () => {
    sim.reachableIps = new Set(["10.0.0.42"]);
    sim.discovery = [{ ...PRINTER, target: "TCP:10.0.0.42", ip: "10.0.0.42" }];
    await manager.print(ticket("A"));
    expect(sim.printed).toHaveLength(1);
    expect(manager.getState().printer?.ip).toBe("10.0.0.42");
    expect(sim.target).toBe("TCP:10.0.0.42");
  });

  it("connects by IP when discovery returned a MAC-based target", async () => {
    manager.setPrinter({ ...PRINTER, target: "TCPS:00:11:22:33:44:55" });
    await manager.print(ticket("A"));
    expect(sim.target).toBe("TCPS:10.0.0.5");
  });

  it("closes the connection when idle so other terminals can print", async () => {
    manager.configure({ idleDisconnectMs: 30 });
    await manager.print(ticket("A"));
    expect(sim.connected).toBe(true);
    await wait(80);
    expect(sim.connected).toBe(false);
    expect(manager.getState().status).toBe("disconnected");
  });

  it("switching printers does not leak the previous connection", async () => {
    sim.reachableIps.add("10.0.0.6");
    await manager.print(ticket("A"));
    manager.setPrinter({ target: "TCP:10.0.0.6", name: "TM-T20III" });
    await manager.print(ticket("B"));
    expect(sim.leakedConnections).toBe(0);
    expect(sim.printed).toHaveLength(2);
  });

  it("opens the cash drawer without re-sending the previous receipt", async () => {
    await manager.print(ticket("A"));
    await manager.openCashDrawer();
    expect(sim.printed[1]).toEqual(["pulse"]);
  });

  it("reports progress to subscribers", async () => {
    const statuses: string[] = [];
    manager.subscribe((state) => statuses.push(state.status));
    await manager.print(ticket("A"));
    expect(statuses).toEqual(
      expect.arrayContaining(["connecting", "printing", "connected"]),
    );
  });

  it("rejects when no printer is selected", async () => {
    manager.setPrinter(null);
    await expect(manager.print(ticket("A"))).rejects.toMatchObject({
      code: "ERR_NO_PRINTER",
    });
  });
});
