/**
 * The low-level API keeps its signatures but works around the native bugs, so
 * apps that already use it get the fixes through an OTA update.
 */
import { Platform } from "react-native";

import * as Epson from "../index";
import { __resetSessionForTests } from "../session";
import { resetSim, sim } from "./fakeNative";

jest.mock(
  "../ReactNativeEpsonEposModule",
  () => require("./fakeNative").fakeNativeModule,
);

const TARGET = "TCP:10.0.0.5";

beforeEach(() => {
  resetSim();
  __resetSessionForTests();
});

const count = (name: string) =>
  sim.calls.filter((call) => call === name).length;

async function printTicket(text: string) {
  await Epson.clearBuffer();
  await Epson.addText(text);
  await Epson.addCut();
  await Epson.sendData();
}

describe("low-level API", () => {
  it("connect is idempotent", async () => {
    await Epson.setupPrinter({ target: TARGET });
    await Epson.connect();
    await Epson.connect();
    expect(count("connect")).toBe(1);
    expect(Epson.printerIsConnected()).toBe(true);
  });

  it("reports disconnected after disconnect (native iOS flag says connected)", async () => {
    await Epson.setupPrinter({ target: TARGET });
    await Epson.connect();
    await Epson.disconnect();
    expect(Epson.printerIsConnected()).toBe(false);
    if (Platform.OS === "ios") {
      expect(sim.nativeFlag).toBe(true); // the native bug is still there
    }
  });

  it("never calls the native Android disconnect without a connection", async () => {
    await Epson.setupPrinter({ target: TARGET });
    await Epson.disconnect();
    await Epson.disconnect();
    expect(sim.hungCalls).toBe(0);
  });

  it("re-selecting the same printer keeps the connection", async () => {
    await Epson.setupPrinter({ target: TARGET });
    await Epson.connect();
    await Epson.setupPrinter({ target: TARGET });
    expect(count("setupPrinter")).toBe(1);
    expect(Epson.printerIsConnected()).toBe(true);
  });

  it("switching printers closes the previous connection instead of leaking it", async () => {
    sim.reachableIps.add("10.0.0.6");
    await Epson.setupPrinter({ target: TARGET });
    await Epson.connect();
    await Epson.setupPrinter({ target: "TCP:10.0.0.6" });
    expect(sim.leakedConnections).toBe(0);
    expect(Epson.printerIsConnected()).toBe(false);
  });

  it("sendData connects automatically", async () => {
    await Epson.setupPrinter({ target: TARGET });
    await printTicket("hello");
    expect(sim.printed).toHaveLength(1);
    expect(sim.printed[0]).toContain("addText(hello)");
  });

  it("recovers after a dropped connection on the next job", async () => {
    await Epson.setupPrinter({ target: TARGET });
    await Epson.connect();
    sim.dropOnSend = 1;
    await expect(printTicket("lost")).rejects.toBeDefined();
    expect(Epson.printerIsConnected()).toBe(false);
    await printTicket("second");
    expect(sim.printed).toHaveLength(1);
    expect(sim.printed[0]).toContain("addText(second)");
  });

  it("treats 'already connected' as connected", async () => {
    await Epson.setupPrinter({ target: TARGET });
    sim.connected = true; // e.g. a native disconnect that did not complete
    await Epson.connect();
    expect(Epson.printerIsConnected()).toBe(true);
    await printTicket("ok");
    expect(sim.printed).toHaveLength(1);
  });

  it("waits for the previous job before sending the next one", async () => {
    sim.printDurationMs = 150;
    await Epson.setupPrinter({ target: TARGET });
    await printTicket("one");
    await printTicket("two"); // would fail with ERR_PROCESSING without waiting
    expect(sim.printed).toHaveLength(2);
  });

  it("disconnect waits for printing to finish", async () => {
    sim.printDurationMs = 150;
    await Epson.setupPrinter({ target: TARGET });
    await printTicket("one");
    await Epson.disconnect();
    expect(sim.connected).toBe(false);
  });

  it("keeps native errors for existing error handling", async () => {
    await Epson.setupPrinter({ target: "TCP:10.0.0.99" });
    const error = await Epson.connect().catch((e) => e);
    if (Platform.OS === "ios") {
      expect(error.message).toBe("did fail to connect");
      expect(error.code).toBe("ERROR_COMMAND_CONNECT");
    } else {
      expect(error.message).toContain("ERR_TIMEOUT");
    }
  });

  it("dedupes discovery results and prefers TCPS", async () => {
    sim.discovery = [
      {
        name: "TM-m30III",
        target: "TCP:10.0.0.5",
        ip: "10.0.0.5",
        mac: "00:11:22:33:44:55",
      },
      {
        name: "TM-m30III",
        target: "TCPS:10.0.0.5",
        ip: "10.0.0.5",
        mac: "00:11:22:33:44:55",
      },
      { name: "TM-P20", target: "BT:00:01:90:AA", mac: "" },
      { name: "TM-P20", target: "BT:00:01:90:BB", mac: "" },
    ];
    const printers = await Epson.discoverPrinters("ALL");
    expect(printers.map((p) => p.target)).toEqual([
      "TCPS:10.0.0.5",
      "BT:00:01:90:AA",
      "BT:00:01:90:BB",
    ]);
  });
});
