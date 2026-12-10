/**
 * Simulates the native module of this package (v0.13.x), including its bugs,
 * on top of a simulated Epson printer. Behaviour mirrors ios/EpsonManager.swift
 * and android/.../EpsonManager.kt:
 *
 * - connect on an open connection fails with ERR_ILLEGAL (iOS: generic error).
 * - Android disconnect without a connection never returns (infinite loop).
 * - iOS disconnect while printing fails; Android waits until printing ends.
 * - iOS sets its connected flag to true after a successful disconnect.
 * - sendData while the previous job prints fails with ERR_PROCESSING, then
 *   natively clears the buffer and tries to disconnect.
 * - setupPrinter drops the old Printer without disconnecting it (leak).
 * - Android setupPrinter drops the old Printer before creating the new one,
 *   so a failed setup leaves no printer at all.
 */
import { Platform } from "react-native";

type Printed = string[];

export const sim = {
  /** IPs that answer to connect. */
  reachableIps: new Set<string>(["10.0.0.5"]),
  /** MAC -> IP, used by the SDK to resolve MAC-based targets. */
  macToIp: new Map<string, string>([["00:11:22:33:44:55", "10.0.0.5"]]),
  connected: false,
  nativeFlag: false,
  printerObjects: 0,
  leakedConnections: 0,
  target: null as string | null,
  series: null as number | null,
  timeout: 0,
  buffer: [] as string[],
  printed: [] as Printed[],
  /** Target each printed job was sent to. */
  printedTo: [] as string[],
  /** Make the next N sends fail while the connection stays open natively. */
  failSendKeepConnection: 0,
  printingUntil: 0,
  printDurationMs: 0,
  /** Make the next N sends fail with a dropped connection. */
  dropOnSend: 0,
  discovery: [] as Record<string, string>[],
  calls: [] as string[],
  hungCalls: 0,
  /** Make the next N setupPrinter calls fail. */
  failSetup: 0,
};

export function resetSim() {
  sim.reachableIps = new Set(["10.0.0.5"]);
  sim.macToIp = new Map([["00:11:22:33:44:55", "10.0.0.5"]]);
  sim.connected = false;
  sim.nativeFlag = false;
  sim.printerObjects = 0;
  sim.leakedConnections = 0;
  sim.target = null;
  sim.series = null;
  sim.timeout = 0;
  sim.buffer = [];
  sim.printed = [];
  sim.printedTo = [];
  sim.failSendKeepConnection = 0;
  sim.printingUntil = 0;
  sim.printDurationMs = 0;
  sim.dropOnSend = 0;
  sim.discovery = [];
  sim.calls = [];
  sim.hungCalls = 0;
  sim.failSetup = 0;
}

const isIos = () => Platform.OS === "ios";

/** Shapes errors the way each native layer rejects them. */
function nativeError(
  fn: string,
  epsonCode: string,
  iosCode: string,
  iosMessage: string,
) {
  if (isIos()) {
    const error = new Error(iosMessage) as Error & { code: string };
    error.code = iosCode;
    return error;
  }
  const error = new Error(
    `Call to function 'ReactNativeEpsonEpos.${fn}' has been rejected.\n→ Caused by: ${epsonCode}`,
  ) as Error & { code: string };
  error.code = "ERR_CODED";
  return error;
}

const busy = () => Date.now() < sim.printingUntil;
/**
 * Resolves a target like the Epson SDK: "TCP:<ip>", "TCP:<mac>" and
 * "TCPS:<mac>[name]" reach the printer; "TCPS:<ip>" never connects (the TLS
 * identity is the MAC-based name; verified on a TM-m30III).
 */
const ipOf = (target: string | null) => {
  const match = /^(TCPS?):(.+)$/i.exec(target ?? "");
  if (!match) return "";
  const address = match[2].replace(/\[[^\]]*\]$/, "");
  const isIp = /^[0-9.]+$/.test(address);
  if (match[1].toUpperCase() === "TCPS" && isIp) return "";
  return isIp ? address : (sim.macToIp.get(address.toUpperCase()) ?? "");
};

async function doSend(fn: string, extra?: string) {
  if (extra) sim.buffer.push(extra);
  const fail = (code: string) => {
    // Native error path: clearCommandBuffer() + disconnect()
    sim.buffer = [];
    if (!busy()) {
      sim.connected = false;
    }
    return nativeError(
      fn,
      code,
      "ERROR_COMMAND_SEND_DATA",
      "did fail to send data",
    );
  };
  if (!sim.connected) throw fail("ERR_ILLEGAL");
  if (busy()) throw fail("ERR_PROCESSING");
  if (sim.failSendKeepConnection > 0) {
    sim.failSendKeepConnection -= 1;
    sim.buffer = [];
    throw nativeError(
      fn,
      "ERR_PROCESSING",
      "ERROR_COMMAND_SEND_DATA",
      "did fail to send data",
    );
  }
  if (sim.dropOnSend > 0) {
    sim.dropOnSend -= 1;
    throw fail("ERR_CONNECT");
  }
  sim.printed.push([...sim.buffer]);
  sim.printedTo.push(sim.target ?? "");
  sim.printingUntil = Date.now() + sim.printDurationMs;
  return true;
}

const add =
  (fn: string) =>
  async (...args: unknown[]) => {
    sim.calls.push(fn);
    if (sim.printerObjects === 0) {
      throw nativeError(
        fn,
        "NOT_FOUND",
        "ERROR_PRINTER_NOT_FOUND",
        "no printer",
      );
    }
    sim.buffer.push(`${fn}(${args.join(",")})`);
    return true;
  };

export const fakeNativeModule = {
  getConstants: () => ({}),
  setTimeout: (ms: number) => {
    sim.timeout = ms;
  },
  printerIsSetup: () => sim.printerObjects > 0,
  printerIsConnected: () => sim.nativeFlag,
  setupPrinter: async (target: string, series: number) => {
    sim.calls.push("setupPrinter");
    if (sim.connected) sim.leakedConnections += 1;
    if (sim.failSetup > 0) {
      sim.failSetup -= 1;
      sim.connected = false;
      sim.printerObjects = 0;
      throw nativeError(
        "setupPrinter",
        "ERR_MEMORY",
        "ERROR_PRINTER_NOT_FOUND",
        "did fail to set up the printer",
      );
    }
    sim.connected = false;
    sim.nativeFlag = false;
    sim.printerObjects += 1;
    sim.target = target;
    sim.series = series;
    sim.buffer = [];
    return true;
  },
  connect: async () => {
    sim.calls.push("connect");
    if (sim.printerObjects === 0) {
      throw nativeError(
        "connect",
        "NOT_FOUND",
        "ERROR_PRINTER_NOT_FOUND",
        "did fail connect: no printer",
      );
    }
    // iOS clears the command buffer on any connect failure.
    const failConnect = (code: string) => {
      if (isIos()) sim.buffer = [];
      return nativeError(
        "connect",
        code,
        "ERROR_COMMAND_CONNECT",
        "did fail to connect",
      );
    };
    if (sim.connected) throw failConnect("ERR_ILLEGAL");
    if (!sim.reachableIps.has(ipOf(sim.target)))
      throw failConnect("ERR_TIMEOUT");
    sim.connected = true;
    sim.nativeFlag = true;
  },
  disconnect: async (): Promise<void> => {
    sim.calls.push("disconnect");
    if (!isIos()) {
      if (!sim.connected) {
        // Android: `while (!disconnected)` never exits on ERR_ILLEGAL.
        sim.hungCalls += 1;
        return new Promise<void>(() => {});
      }
      while (busy()) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      sim.connected = false;
      sim.nativeFlag = false;
      return;
    }
    sim.buffer = [];
    if (!sim.connected || busy()) {
      sim.nativeFlag = false;
      throw nativeError(
        "disconnect",
        "ERR_PROCESSING",
        "ERROR_COMMAND_DISCONNECT",
        "did fail to disconnect",
      );
    }
    sim.connected = false;
    sim.nativeFlag = true; // iOS bug
  },
  clearBuffer: async () => {
    sim.calls.push("clearBuffer");
    sim.buffer = [];
    return true;
  },
  addText: add("addText"),
  addTextAlign: add("addTextAlign"),
  addTextSize: add("addTextSize"),
  addFeedLine: add("addFeedLine"),
  addImage: add("addImage"),
  addCut: add("addCut"),
  beginTransaction: async () => true,
  endTransaction: async () => true,
  sendData: async () => {
    sim.calls.push("sendData");
    return doSend("sendData");
  },
  sendRawData: async (bytes: number[]) => {
    sim.calls.push("sendRawData");
    return doSend("sendRawData", `raw(${bytes.join(",")})`);
  },
  openCashDrawer: async () => {
    sim.calls.push("openCashDrawer");
    return doSend("openCashDrawer", "pulse");
  },
  discoverPrinters: async () => {
    sim.calls.push("discoverPrinters");
    return sim.discovery.map((printer) => ({ ...printer }));
  },
  pairingBluetoothPrinter: async () => "BLUETOOTH_SUCCESS",
  setValueAsync: async () => {},
  addListener: () => ({ remove: () => {} }),
};
