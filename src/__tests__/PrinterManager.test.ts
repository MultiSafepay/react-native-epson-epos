import {
  optimizeCommands,
  PrintCommand,
  PrinterManager,
} from "../PrinterManager";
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
    manager.configure({ maxBatchJobs: 1 });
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

  it("sends tickets queued meanwhile in one send, in order", async () => {
    const results = await Promise.all(
      ["1", "2", "3"].map((n) => manager.print(ticket(n))),
    );
    expect(sim.printed).toHaveLength(1);
    expect(sim.printed[0].filter((cmd) => cmd.startsWith("addText("))).toEqual([
      "addText(1\n)",
      "addText(2\n)",
      "addText(3\n)",
    ]);
    expect(sim.printed[0].filter((cmd) => cmd === "addCut()")).toHaveLength(3);
    results.forEach((result) => expect(result.batchSize).toBe(3));
    expect(manager.getState().stats.jobsSucceeded).toBe(3);
  });

  it("resets the text style between batched tickets", async () => {
    await Promise.all([
      manager.print([
        { type: "textSize", width: 2, height: 2 },
        { type: "text", text: "big\n" },
      ]),
      manager.print([{ type: "text", text: "normal\n" }]),
    ]);
    const job = sim.printed[0];
    const reset = job.indexOf("addTextSize(1,1)");
    expect(reset).toBeGreaterThan(job.indexOf("addText(big\n)"));
    expect(reset).toBeLessThan(job.indexOf("addText(normal\n)"));
    expect(job).not.toContain("addTextAlign(0)");
  });

  it("starts a batched ticket on a new line", async () => {
    await Promise.all([
      manager.print([{ type: "text", text: "ORDER 12" }]),
      manager.print([{ type: "text", text: "ORDER 13\n" }, { type: "cut" }]),
    ]);
    const texts = sim.printed[0].filter((cmd) => cmd.startsWith("addText("));
    expect(texts).toEqual([
      "addText(ORDER 12)",
      "addText(\n)",
      "addText(ORDER 13\n)",
    ]);
  });

  it("adds no line break when the ticket already ended its line", async () => {
    await Promise.all([
      manager.print([
        { type: "text", text: "A\n" },
        { type: "align", align: "left" },
      ]),
      manager.print([{ type: "text", text: "B\n" }]),
    ]);
    expect(sim.printed[0]).not.toContain("addText(\n)");
  });

  it("never moves a ticket ahead of other queued work", async () => {
    await Promise.all([
      manager.print(ticket("A")),
      manager.print(ticket("B")),
      manager.openCashDrawer(),
      manager.print(ticket("C")),
    ]);
    expect(sim.printed).toHaveLength(3);
    expect(sim.printed[0]).toEqual(
      expect.arrayContaining(["addText(A\n)", "addText(B\n)"]),
    );
    expect(sim.printed[1]).toEqual(["pulse"]);
    expect(sim.printed[2]).toContain("addText(C\n)");
  });

  it("does not batch tickets for different printers", async () => {
    sim.reachableIps.add("10.0.0.6");
    const first = manager.print(ticket("A"));
    manager.setPrinter({ target: "TCP:10.0.0.6", name: "TM-m30III" });
    const second = manager.print(ticket("B"));
    await Promise.all([first, second]);
    expect(sim.printedTo).toEqual(["TCP:10.0.0.5", "TCP:10.0.0.6"]);
  });

  it("limits a batch by its estimated print time", async () => {
    manager.configure({ maxBatchPrintMs: 1500 });
    await Promise.all(
      ["1", "2", "3", "4"].map((n) => manager.print(ticket(n))),
    );
    // Each ticket is estimated at 0.86 s.
    expect(sim.printed).toHaveLength(4);
  });

  it("limits a batch by the wait after it, including the settle factor", async () => {
    // Each ticket is estimated at 0.86 s, i.e. 1.29 s with the factor.
    manager.configure({ settleFactor: 1.5, maxBatchPrintMs: 2000 });
    await Promise.all(["1", "2"].map((n) => manager.print(ticket(n))));
    expect(sim.printed).toHaveLength(2);
  });

  it("keeps the default batch limits when given invalid values", async () => {
    manager.configure({
      maxBatchJobs: undefined as unknown as number,
      maxBatchPrintMs: Number.NaN,
    });
    expect(manager.getOptions().maxBatchJobs).toBe(5);
    expect(manager.getOptions().maxBatchPrintMs).toBe(6000);
    await Promise.all(
      Array.from({ length: 7 }, (_, n) => manager.print(ticket(`${n}`))),
    );
    expect(sim.printed.length).toBeGreaterThanOrEqual(2);
  });

  it("replays the whole batch when its send failed", async () => {
    await manager.print(ticket("A"));
    sim.dropOnSend = 1;
    const results = await Promise.all(
      ["B", "C"].map((n) => manager.print(ticket(n))),
    );
    expect(results.map((result) => result.attempts)).toEqual([2, 2]);
    expect(sim.printed).toHaveLength(2);
    expect(sim.printed[1]).toEqual(
      expect.arrayContaining(["addText(B\n)", "addText(C\n)"]),
    );
  });

  it("skips clearing a buffer that is already empty", async () => {
    await manager.print(ticket("A"));
    await manager.print(ticket("B"));
    // Only the clear after each send, which keeps the drawer from reprinting.
    expect(count("clearBuffer")).toBe(2);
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
    // Rejected before it is queued: no connection needed.
    expect(count("connect")).toBe(0);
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

  it("sends tickets queued before a rediscovery to the new address", async () => {
    manager.configure({ maxBatchJobs: 1 });
    sim.reachableIps = new Set(["10.0.0.42"]);
    sim.discovery = [{ ...PRINTER, target: "TCP:10.0.0.42", ip: "10.0.0.42" }];
    await Promise.all(["A", "B", "C"].map((n) => manager.print(ticket(n))));
    expect(sim.printedTo).toEqual([
      "TCP:10.0.0.42",
      "TCP:10.0.0.42",
      "TCP:10.0.0.42",
    ]);
    expect(manager.getState().stats.rediscoveries).toBe(1);
  });

  it("does not redirect another printer that now has the old address", async () => {
    sim.reachableIps = new Set(["10.0.0.42"]);
    sim.discovery = [{ ...PRINTER, target: "TCP:10.0.0.42", ip: "10.0.0.42" }];
    await manager.print(ticket("A"));
    // DHCP gives the old address to a different printer.
    sim.reachableIps.add("10.0.0.5");
    manager.setPrinter({ target: "TCP:10.0.0.5", mac: "AA:BB:CC:DD:EE:FF" });
    await manager.print(ticket("B"));
    expect(sim.printedTo).toEqual(["TCP:10.0.0.42", "TCP:10.0.0.5"]);
  });

  it("follows a printer that moves back to an earlier address", async () => {
    sim.reachableIps = new Set(["10.0.0.42"]);
    sim.discovery = [{ ...PRINTER, target: "TCP:10.0.0.42", ip: "10.0.0.42" }];
    await manager.print(ticket("A"));
    sim.reachableIps = new Set(["10.0.0.5"]);
    sim.discovery = [{ ...PRINTER }];
    sim.dropOnSend = 1; // the open connection to .42 drops
    // Skip the rediscovery cooldown.
    (manager as unknown as { lastRediscoveryAt: number }).lastRediscoveryAt = 0;
    await manager.print(ticket("B"));
    manager.setPrinter(PRINTER);
    await manager.print(ticket("C"));
    expect(sim.printedTo).toEqual([
      "TCP:10.0.0.42",
      "TCP:10.0.0.5",
      "TCP:10.0.0.5",
    ]);
  });

  it("uses an old address the app selects again after a move", async () => {
    sim.reachableIps = new Set(["10.0.0.42"]);
    sim.discovery = [{ ...PRINTER, target: "TCP:10.0.0.42", ip: "10.0.0.42" }];
    await manager.print(ticket("A"));
    // DHCP gives the printer its old address back; the app selects it.
    sim.reachableIps = new Set(["10.0.0.5"]);
    manager.setPrinter(PRINTER);
    const result = await manager.print(ticket("B"));
    expect(sim.printedTo).toEqual(["TCP:10.0.0.42", "TCP:10.0.0.5"]);
    expect(result.attempts).toBe(1);
  });

  it("sets the printer up again after a failed setup", async () => {
    const { printerIsSetup } = jest.requireActual("../index");
    await manager.print(ticket("A"));
    sim.reachableIps.add("10.0.0.6");
    sim.failSetup = 100;
    manager.setPrinter({ target: "TCP:10.0.0.6" });
    await expect(manager.print(ticket("B"))).rejects.toBeDefined();
    // Apps re-run setupPrinter when this is false.
    expect(printerIsSetup()).toBe(false);
    sim.failSetup = 0;
    manager.setPrinter(PRINTER);
    await manager.print(ticket("C"));
    expect(sim.printedTo).toEqual(["TCP:10.0.0.5", "TCP:10.0.0.5"]);
  });

  it("connects by IP when discovery returned a MAC-based TCP target", async () => {
    manager.setPrinter({ ...PRINTER, target: "TCP:00:11:22:33:44:55" });
    await manager.print(ticket("A"));
    expect(sim.target).toBe("TCP:10.0.0.5");
  });

  it("keeps the MAC-based target for encrypted (TCPS) printers", async () => {
    const target = "TCPS:00:11:22:33:44:55[local_printer]";
    manager.setPrinter({ ...PRINTER, target });
    await manager.print(ticket("A"));
    expect(sim.target).toBe(target);
    expect(sim.printed).toHaveLength(1);
  });

  it("never switches a TCPS printer to an IP target after connect failures", async () => {
    // e.g. the printer is rebooting, then comes back on the same IP.
    const target = "TCPS:00:11:22:33:44:55[local_printer]";
    sim.discovery = [{ ...PRINTER, target, ip: "10.0.0.5" }];
    manager.setPrinter({ ...PRINTER, target });
    sim.reachableIps = new Set();
    await expect(manager.print(ticket("A"))).rejects.toBeDefined();
    sim.reachableIps = new Set(["10.0.0.5"]);
    await manager.print(ticket("B"));
    expect(sim.target).toBe(target);
    expect(manager.getState().target).toBe(target);
    expect(manager.getState().stats.rediscoveries).toBe(0);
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

describe("saturation (demo app burst test)", () => {
  /** Mirrors the example's burst panel: N jobs, `window` always queued. */
  async function burst(total: number, window: number) {
    let next = 1;
    const failures: number[] = [];
    const worker = async () => {
      while (next <= total) {
        const n = next++;
        await manager.print(ticket(`#${n}`)).catch(() => failures.push(n));
      }
    };
    await Promise.all(Array.from({ length: window }, worker));
    return failures;
  }

  const printedNumbers = () =>
    sim.printed.flatMap((job) =>
      job
        .map((cmd) => /^addText\(#(\d+)\n\)$/.exec(cmd)?.[1])
        .filter((n): n is string => n !== undefined)
        .map(Number),
    );

  beforeEach(() => {
    sim.printDurationMs = 3;
    manager.configure({ settleFactor: 0.02 });
  });

  it("prints 100 queued tickets once each, in order", async () => {
    const failures = await burst(100, 10);
    expect(failures).toEqual([]);
    expect(printedNumbers()).toEqual(
      Array.from({ length: 100 }, (_, i) => i + 1),
    );
    expect(manager.getState().stats.retries).toBe(0);
  });

  it("recovers from connection drops mid-burst without losing tickets", async () => {
    const run = burst(60, 10);
    await wait(40);
    sim.dropOnSend = 2;
    const failures = await run;
    expect(failures).toEqual([]);
    const numbers = printedNumbers();
    // A replayed batch prints its tickets again: count each one at least once.
    expect(new Set(numbers).size).toBe(60);
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(manager.getState().stats.retries).toBeGreaterThanOrEqual(2);
  });
});

describe("optimizeCommands", () => {
  it("merges texts and feeds and drops repeated styles", () => {
    expect(
      optimizeCommands([
        { type: "align", align: "center" },
        { type: "text", text: "a" },
        { type: "text", text: "b\n" },
        { type: "align", align: "center" },
        { type: "textSize", width: 1, height: 1 },
        { type: "text", text: "c\n" },
        { type: "textSize", width: 1, height: 1 },
        { type: "feed", lines: 1 },
        { type: "feed", lines: 2 },
        { type: "align", align: "left" },
        { type: "cut" },
      ]),
    ).toEqual([
      { type: "align", align: "center" },
      { type: "text", text: "ab\n" },
      { type: "textSize", width: 1, height: 1 },
      { type: "text", text: "c\n" },
      { type: "feed", lines: 3 },
      { type: "align", align: "left" },
      { type: "cut" },
    ]);
  });

  it("validates commands it would drop", () => {
    expect(() =>
      optimizeCommands([
        { type: "textSize", width: 1, height: 1 },
        { type: "textSize", width: 1, height: 99 },
      ]),
    ).toThrow();
    expect(() =>
      optimizeCommands([
        { type: "align", align: "middle" } as unknown as PrintCommand,
      ]),
    ).toThrow();
  });

  it("splits merged text at the native length limit", () => {
    const half = "x".repeat(40 * 1024);
    const out = optimizeCommands([
      { type: "text", text: half },
      { type: "text", text: half },
    ]);
    expect(out).toHaveLength(2);
  });

  it("needs fewer native calls for a typical receipt", async () => {
    const receipt: PrintCommand[] = [
      { type: "align", align: "center" },
      { type: "textSize", width: 2, height: 2 },
      { type: "text", text: "Restaurant\n" },
      { type: "textSize", width: 1, height: 1 },
      { type: "text", text: "Street 1\n" },
      { type: "text", text: "Amsterdam\n" },
      { type: "align", align: "left" },
    ];
    for (let i = 0; i < 20; i += 1) {
      receipt.push({ type: "text", text: `1x Item ${i}` });
      receipt.push({ type: "text", text: "    " });
      receipt.push({ type: "text", text: "1.00\n" });
    }
    receipt.push({ type: "feed", lines: 1 }, { type: "feed", lines: 2 });
    receipt.push({ type: "cut" });
    await manager.print(receipt);
    const adds = sim.calls.filter((call) => call.startsWith("add"));
    expect(adds.length).toBeLessThan(receipt.length / 5);
  });
});
