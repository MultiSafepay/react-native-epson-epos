/** Regression tests for issues found in code review. */
import { Platform } from "react-native";

import { PrinterManager } from "../PrinterManager";
import * as Epson from "../index";
import { __resetSessionForTests } from "../session";
import { validateImage, validateTarget } from "../validation";
import { resetSim, sim } from "./fakeNative";

jest.mock(
  "../ReactNativeEpsonEposModule",
  () => require("./fakeNative").fakeNativeModule,
);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  resetSim();
  __resetSessionForTests();
});

it("prints a queued job on the printer selected when it was queued", async () => {
  sim.reachableIps.add("10.0.0.6");
  const manager = new PrinterManager({ idleDisconnectMs: 0, settleFactor: 0 });
  manager.setPrinter({ target: "TCP:10.0.0.5" });
  const kitchen = manager.print([{ type: "text", text: "kitchen\n" }]);
  manager.setPrinter({ target: "TCP:10.0.0.6" });
  const receipt = manager.print([{ type: "text", text: "receipt\n" }]);
  await Promise.all([kitchen, receipt]);
  expect(sim.printedTo).toEqual(["TCP:10.0.0.5", "TCP:10.0.0.6"]);
});

it("does not idle-disconnect while a low-level ticket is being built", async () => {
  const manager = new PrinterManager({ idleDisconnectMs: 30, settleFactor: 0 });
  manager.setPrinter({ target: "TCP:10.0.0.5" });
  await manager.print([{ type: "text", text: "A\n" }]);
  await Epson.addText("B\n");
  await wait(100); // longer than idleDisconnectMs
  await Epson.sendData();
  expect(sim.printed[1]).toContain("addText(B\n)");
  await wait(100);
  expect(sim.connected).toBe(false); // closed once the ticket was sent
});

it("never prints an empty ticket after the native layer wiped the buffer", async () => {
  await Epson.setupPrinter({ target: "TCP:10.0.0.5" });
  await Epson.connect();
  sim.failSendKeepConnection = 1; // e.g. ERR_PROCESSING: native disconnect failed
  await Epson.addText("A\n");
  await expect(Epson.sendData()).rejects.toBeDefined();

  await Epson.clearBuffer();
  await Epson.addText("B\n");
  await Epson.connect().catch(() => {});
  await Epson.sendData().catch(() => {});
  // Either "B" is printed, or the call fails; never an empty ticket.
  sim.printed.forEach((job) => expect(job).toContain("addText(B\n)"));
  if (Platform.OS === "android") {
    expect(sim.printed).toHaveLength(1);
  }
});

it("re-selecting the same printer still resets the command buffer", async () => {
  await Epson.setupPrinter({ target: "TCP:10.0.0.5" });
  await Epson.addText("partial");
  await Epson.setupPrinter({ target: "TCP:10.0.0.5" });
  await Epson.addText("full");
  await Epson.sendData();
  expect(sim.printed[0]).toEqual(["addText(full)"]);
});

it("accepts BLE targets, tall images and large raw payloads", () => {
  expect(validateTarget("t", "BLE:00:01:90:AA:BB:CC")).toBe(
    "BLE:00:01:90:AA:BB:CC",
  );
  expect(validateImage("QUJDRA==", 576, 12000).height).toBe(12000);
});

it("legacy connect before setupPrinter keeps the native error", async () => {
  const error = await Epson.connect().catch((e) => e);
  if (Platform.OS === "ios") {
    expect(error.code).toBe("ERROR_PRINTER_NOT_FOUND");
  } else {
    expect(error.message).toContain("NOT_FOUND");
  }
});

describe("resolveTarget", () => {
  const { resolveTarget } = jest.requireActual("../session");

  it.each([
    ["TCP:00:01:90:AA:BB:CC", "TCP:192.168.1.50"],
    ["TCP:a4-d7-3c-a2-5d-5d", "TCP:192.168.1.50"],
  ])("connects to %s by IP", (target, expected) => {
    expect(resolveTarget({ target, ip: "192.168.1.50" })).toBe(expected);
  });

  it.each([
    [{ target: "TCP:192.168.1.7", ip: "192.168.1.50" }, "TCP:192.168.1.7"],
    [
      { target: "TCPS:A4:D7:3C:A2:5D:5D[local_printer]", ip: "192.168.1.50" },
      "TCPS:A4:D7:3C:A2:5D:5D[local_printer]",
    ],
    [
      { target: "TCPS:A4:D7:3C:A2:5D:5D", ip: "192.168.1.50" },
      "TCPS:A4:D7:3C:A2:5D:5D",
    ],
    [
      { target: "BT:00:01:90:AA:BB:CC", ip: "192.168.1.50" },
      "BT:00:01:90:AA:BB:CC",
    ],
  ])("keeps %o", (printer, expected) => {
    expect(resolveTarget(printer)).toBe(expected);
  });
});
