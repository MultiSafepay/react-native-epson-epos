/**
 * JS-side owner of the single native Epson printer session.
 *
 * The native module keeps exactly one `Printer` object and has several
 * reliability bugs that can be worked around from JS (see docs/NATIVE_ISSUES.md):
 *
 * - Its `printerIsConnected` flag is wrong (iOS sets it to `true` after a
 *   successful disconnect; both platforms leave it `true` after a failed send),
 *   so connection state is tracked here instead.
 * - `connect()` on an already connected printer fails with ERR_ILLEGAL, which
 *   apps then "recover" from with slow teardown/re-setup cycles.
 * - `setupPrinter()` drops the previous Printer object without disconnecting
 *   it, leaking a connection that keeps the printer busy.
 * - On Android, `disconnect()` loops forever on any error other than
 *   ERR_PROCESSING, so it must only be called when a connection exists.
 * - A failed send silently disconnects natively.
 * - Sending a new job while the previous one is still printing fails with
 *   ERR_PROCESSING, and the native error path then drops the connection.
 *
 * Every native call goes through `lock`, so concurrent callers can never
 * interleave commands in the shared native command buffer.
 */
import { Platform } from "react-native";

import type { PrinterPortType } from "./ReactNativeEpsonEpos.types";
import NativeModule from "./ReactNativeEpsonEposModule";
import { EpsonPrinterError, isRetryableCode, toPrinterError } from "./errors";
import {
  PaperStats,
  addFeedToStats,
  addImageToStats,
  addTextToStats,
  emptyPaperStats,
  estimatePrintMs as estimatePaperMs,
} from "./printTime";
import { sleep } from "./utils";
import {
  validateBytes,
  validateFeedLine,
  validateImage,
  validatePortType,
  validateTarget,
  validateText,
  validateTextSize,
} from "./validation";

export interface DiscoveredPrinter {
  name?: string;
  target: string;
  ip?: string;
  mac?: string;
  bt?: string;
  usb?: string;
  usbSerialNumber?: string;
}

export interface SessionSnapshot {
  target: string | null;
  configured: boolean;
  connected: boolean;
  /** Epoch ms until which the printer is estimated to be busy printing. */
  busyUntil: number;
}

type Listener = (snapshot: SessionSnapshot) => void;

/** Serializes async work; errors in one task never block the next. */
export class AsyncLock {
  private tail: Promise<unknown> = Promise.resolve();
  private depth = 0;
  private count = 0;

  get pending(): number {
    return this.depth;
  }

  /** Queue position the next `run` call gets (0, 1, 2, ...). */
  get issued(): number {
    return this.count;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    this.count += 1;
    this.depth += 1;
    const result = this.tail.then(task, task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result.finally(() => {
      this.depth -= 1;
    });
  }
}

export const lock = new AsyncLock();

/** Upper bound for any single native call, so a hung call cannot hang JS forever. */
const NATIVE_GRACE_MS = 5000;
const DEFAULT_CALL_TIMEOUT_MS = 15000;
const DISCONNECT_DEADLINE_MS = 10000;
/** A connect failure faster than this was rejected immediately (not a timeout). */
const FAST_FAILURE_MS = 1500;

const state = {
  target: null as string | null,
  series: null as number | null,
  seriesName: null as string | null,
  lang: null as number | null,
  configured: false,
  /**
   * The last native setup failed: the next one must run in full. (Android
   * drops its Printer object before creating the new one, so none is left.)
   */
  mustSetup: false,
  connected: false,
  /** A send failed: the native connection may still be open (see send()). */
  uncertain: false,
  /** Commands were added since the buffer was last cleared or sent. */
  bufferDirty: false,
  /** The native layer wiped a non-empty buffer (iOS connect/disconnect). */
  bufferLost: false,
  /** The native buffer is known to be empty (false when unsure). */
  bufferEmpty: false,
  /** Epoch ms of the last native call, used by the idle disconnect. */
  lastActivityAt: 0,
  busyUntil: 0,
  nativeTimeoutMs: null as number | null,
  /** Timeout used for connect/discovery by the low-level API (setTimeout). */
  userTimeoutMs: 5000,
  buffer: emptyPaperStats(),
  /** Multiplier applied to the print duration estimate (0 disables it). */
  settleFactor: 1,
  /** Measured print speed that replaces the per-series table. */
  printSpeedMmPerSec: null as number | null,
};

const listeners = new Set<Listener>();

export function getSnapshot(): SessionSnapshot {
  return {
    target: state.target,
    configured: state.configured && !state.mustSetup,
    connected: state.connected,
    busyUntil: state.busyUntil,
  };
}

/** Epoch ms of the last native call (any API). */
export function getLastActivityAt(): number {
  return state.lastActivityAt;
}

/** True while a job is being built with the low-level API. */
export function hasPendingBuffer(): boolean {
  return state.bufferDirty;
}

function resetBuffer() {
  state.buffer = emptyPaperStats();
  state.bufferDirty = false;
}

/** The iOS native layer clears the command buffer on connect failure and disconnect. */
function nativeWipedBuffer() {
  if (state.bufferDirty) {
    state.bufferLost = true;
  }
  resetBuffer();
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setConnected(connected: boolean) {
  if (connected) state.uncertain = false;
  if (state.connected === connected) return;
  state.connected = connected;
  const snapshot = getSnapshot();
  listeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // A listener error must never break printing.
    }
  });
}

async function callNative<T>(
  operation: string,
  fn: () => Promise<T> | T,
  timeoutMs: number = DEFAULT_CALL_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = globalThis.setTimeout(
      () =>
        reject(
          new EpsonPrinterError(
            "ERR_NATIVE_TIMEOUT",
            `${operation} did not complete within ${timeoutMs}ms`,
            { operation },
          ),
        ),
      timeoutMs,
    );
  });
  state.lastActivityAt = Date.now();
  try {
    return await Promise.race([Promise.resolve().then(fn), guard]);
  } catch (error) {
    throw toPrinterError(error, operation);
  } finally {
    globalThis.clearTimeout(timer);
    state.lastActivityAt = Date.now();
  }
}

function setNativeTimeout(ms: number) {
  if (state.nativeTimeoutMs === ms) return;
  NativeModule.setTimeout(ms);
  state.nativeTimeoutMs = ms;
}

export function setUserTimeout(ms: number) {
  state.userTimeoutMs = ms;
  setNativeTimeout(ms);
}
export function getUserTimeout(): number {
  return state.userTimeoutMs;
}

export function getSettleFactor(): number {
  return state.settleFactor;
}

export function setSettleFactor(factor: number) {
  state.settleFactor = Number.isFinite(factor) && factor >= 0 ? factor : 1;
}

export function setPrintSpeed(mmPerSec: number | null | undefined) {
  state.printSpeedMmPerSec =
    typeof mmPerSec === "number" && Number.isFinite(mmPerSec) && mmPerSec > 0
      ? mmPerSec
      : null;
}

/**
 * Estimated print time of a job on the given printer, without the settle
 * factor (see printTime.ts).
 */
export function estimateJobMs(
  stats: PaperStats,
  printer: { seriesName?: string | null },
): number {
  return estimatePaperMs(stats, {
    seriesName: printer.seriesName,
    mmPerSec: state.printSpeedMmPerSec,
  });
}

function estimatePrintMs(stats: PaperStats): number {
  return estimatePaperMs(stats, {
    seriesName: state.seriesName,
    mmPerSec: state.printSpeedMmPerSec,
    factor: state.settleFactor,
  });
}

/** Waits until the previous job is estimated to have finished printing. */
export async function waitUntilIdle() {
  const wait = state.busyUntil - Date.now();
  if (wait > 0) {
    await sleep(wait);
  }
}

// ---------------------------------------------------------------------------
// Unlocked operations. Callers MUST hold `lock`.
// ---------------------------------------------------------------------------

export async function setupUnlocked(
  target: string,
  series: number,
  lang: number,
  seriesName?: string,
): Promise<void> {
  const validTarget = validateTarget("setupPrinter", target);
  const sameConfig =
    state.configured &&
    !state.mustSetup &&
    state.target === validTarget &&
    state.series === series &&
    state.lang === lang;

  // Re-creating the native Printer for the same printer only hurts: it drops
  // a live connection, and on Android leaks the old socket when the previous
  // native disconnect did not complete. Keep the existing object instead.
  if (sameConfig) {
    // Native setup always cleared the command buffer; apps rely on it as a reset.
    await clearBufferIfNeededUnlocked();
    return;
  }

  if (state.configured && !state.connected && state.uncertain) {
    // After a failed send the old connection may still be open natively.
    if (Platform.OS === "ios") {
      // Safe on iOS even when not connected.
      await disconnectUnlocked().catch(() => {});
    } else {
      // Probe it (ERR_ILLEGAL = still connected) so it can be closed safely below.
      await connectUnlocked({ timeoutMs: 1000 }).catch(() => {});
    }
  }
  if (state.connected) {
    // The native setup does not disconnect the previous printer, which would
    // leak the socket and keep the printer busy (ERR_IN_USE / slow connects).
    await disconnectUnlocked().catch(() => {});
  }

  // If this fails, the next setup (even for the same printer) must not be
  // skipped. `configured` stays as it is, so the cleanup of a connection that
  // may still be open keeps working.
  state.mustSetup = true;
  await callNative("setupPrinter", () =>
    NativeModule.setupPrinter(validTarget, series, lang),
  );
  state.mustSetup = false;
  state.target = validTarget;
  state.series = series;
  state.seriesName = seriesName ?? null;
  state.lang = lang;
  state.configured = true;
  resetBuffer();
  state.bufferLost = false;
  state.bufferEmpty = true;
  setConnected(false);
}

export interface ConnectOptions {
  timeoutMs?: number;
  /**
   * iOS only: after a fast failure, disconnect (clearing the command buffer)
   * and retry once. Must be false when the buffer already holds a job.
   */
  allowCleanupRetry?: boolean;
}

export async function connectUnlocked(
  options: ConnectOptions = {},
): Promise<void> {
  if (!state.configured) {
    // Let the native layer reject, so the error matches previous versions.
    await callNative("connect", () => NativeModule.connect());
    throw new EpsonPrinterError(
      "ERR_NO_PRINTER",
      "connect failed: call setupPrinter first",
      { operation: "connect", retryable: false },
    );
  }
  if (state.connected) {
    return;
  }
  const timeoutMs = options.timeoutMs ?? state.userTimeoutMs;
  setNativeTimeout(timeoutMs);

  const attempt = () =>
    callNative(
      "connect",
      () => NativeModule.connect(),
      timeoutMs + NATIVE_GRACE_MS,
    );

  const startedAt = Date.now();
  try {
    await attempt();
    setConnected(true);
  } catch (error) {
    const printerError = toPrinterError(error, "connect");

    // ERR_ILLEGAL from connect means "already connected" (e.g. after a failed
    // send whose native disconnect did not complete because it was printing).
    if (printerError.code === "ERR_ILLEGAL") {
      setConnected(true);
      return;
    }

    // iOS drops the Epson code, so "already connected" looks like any other
    // failure. A fast failure is not a timeout: reset and try once more.
    if (Platform.OS === "ios") {
      nativeWipedBuffer();
    }
    const fastFailure = Date.now() - startedAt < FAST_FAILURE_MS;
    // The cleanup disconnect wipes the buffer: never use it while a job is built.
    const canCleanup =
      options.allowCleanupRetry && !state.bufferDirty && !state.bufferLost;
    if (Platform.OS === "ios" && canCleanup && fastFailure) {
      await callNative("disconnect", () => NativeModule.disconnect()).catch(
        () => {},
      );
      await attempt();
      setConnected(true);
      return;
    }
    setConnected(false);
    throw printerError;
  }
}

export async function disconnectUnlocked(): Promise<void> {
  if (!state.configured) {
    return;
  }
  if (!state.connected) {
    // Android's native disconnect spins forever when there is no connection.
    // On iOS it is harmless and closes a connection JS may not know about
    // (e.g. one left open by a failed send), so do it best-effort there.
    if (Platform.OS === "ios") {
      await callNative("disconnect", () => NativeModule.disconnect()).then(
        () => {
          state.uncertain = false;
        },
        () => {},
      );
      nativeWipedBuffer();
    }
    return;
  }

  // Disconnecting mid-print fails with ERR_PROCESSING; wait for the job first.
  await waitUntilIdle();

  const deadline = Date.now() + DISCONNECT_DEADLINE_MS;
  let delay = 250;
  try {
    for (;;) {
      try {
        await callNative(
          "disconnect",
          () => NativeModule.disconnect(),
          DISCONNECT_DEADLINE_MS + NATIVE_GRACE_MS,
        );
        state.uncertain = false;
        return;
      } catch (error) {
        const printerError = toPrinterError(error, "disconnect");
        if (
          printerError.code === "ERR_NATIVE_TIMEOUT" ||
          Date.now() + delay > deadline
        ) {
          // The socket may still be open: close it before re-creating the printer.
          state.uncertain = true;
          throw printerError;
        }
        // iOS reports ERR_PROCESSING as a generic failure: back off and retry.
        await sleep(delay);
        delay = Math.min(delay * 2, 2000);
      }
    }
  } finally {
    if (Platform.OS === "ios") {
      nativeWipedBuffer();
    }
    setConnected(false);
  }
}

export async function clearBufferUnlocked(): Promise<void> {
  state.bufferEmpty = false;
  await callNative("clearBuffer", () => NativeModule.clearBuffer());
  resetBuffer();
  state.bufferLost = false;
  state.bufferEmpty = true;
}

/** Skips the native call when the buffer is known to be empty already. */
export async function clearBufferIfNeededUnlocked(): Promise<void> {
  if (state.bufferEmpty && !state.bufferDirty && !state.bufferLost) {
    return;
  }
  await clearBufferUnlocked();
}

/** Marks the native buffer as (possibly) holding commands. */
function markDirty() {
  state.bufferDirty = true;
  state.bufferEmpty = false;
}

export async function addTextUnlocked(text: string) {
  const value = validateText(text);
  markDirty();
  await callNative("addText", () => NativeModule.addText(value));
  addTextToStats(state.buffer, value);
}

export async function addTextAlignUnlocked(align: "left" | "right" | "center") {
  if (align !== "left" && align !== "right" && align !== "center") {
    throw new EpsonPrinterError(
      "ERR_INVALID_ARGUMENT",
      "addTextAlign: invalid align",
      {
        operation: "addTextAlign",
        retryable: false,
      },
    );
  }
  // Native mapping: 0 = left, 1 = center, 2 = right
  const value = align === "left" ? 0 : align === "right" ? 2 : 1;
  markDirty();
  await callNative("addTextAlign", () => NativeModule.addTextAlign(value));
}

export async function addTextSizeUnlocked(width: number, height: number) {
  const [w, h] = validateTextSize(width, height);
  markDirty();
  await callNative("addTextSize", () => NativeModule.addTextSize(w, h));
  state.buffer.textHeight = h;
}

export async function addFeedLineUnlocked(line: number) {
  const value = validateFeedLine(line);
  markDirty();
  await callNative("addFeedLine", () => NativeModule.addFeedLine(value));
  addFeedToStats(state.buffer, value);
}

export async function addImageUnlocked(
  base64: string,
  width: number,
  height: number,
) {
  const image = validateImage(base64, width, height);
  markDirty();
  await callNative("addImage", () =>
    NativeModule.addImage(image.base64, image.width, image.height),
  );
  addImageToStats(state.buffer, image.height);
}

export async function addCutUnlocked() {
  markDirty();
  await callNative("addCut", () => NativeModule.addCut());
  state.buffer.cuts += 1;
}

export async function beginTransactionUnlocked() {
  await callNative("beginTransaction", () => NativeModule.beginTransaction());
}

export async function endTransactionUnlocked() {
  await callNative("endTransaction", () => NativeModule.endTransaction());
}

async function send(
  operation: string,
  fn: () => Promise<unknown>,
  stats: PaperStats,
): Promise<void> {
  if (!state.connected) {
    // A buffer is already queued natively: do not let the iOS cleanup wipe it.
    await connectUnlocked({ allowCleanupRetry: false });
  }
  if (state.bufferLost) {
    // Sending now would print an incomplete (or empty) ticket and report success.
    throw new EpsonPrinterError(
      "ERR_SEND_FAILED",
      `${operation} failed: the printer buffer was cleared by a failed connection; build the ticket again`,
      { operation, retryable: true },
    );
  }
  await waitUntilIdle();
  // Native send keeps the buffer, and raw data / drawer pulses append to it.
  state.bufferEmpty = false;
  try {
    await callNative(operation, fn, DEFAULT_CALL_TIMEOUT_MS + NATIVE_GRACE_MS);
  } catch (error) {
    // Natively, a failed send clears the buffer and tries to disconnect; that
    // disconnect itself fails while the printer is busy, so the connection
    // may still be open.
    resetBuffer();
    setConnected(false);
    state.uncertain = true;
    throw toPrinterError(error, operation);
  }
  // The native buffer is kept after a send; it is "built" content no more.
  state.bufferDirty = false;
  state.busyUntil = Date.now() + estimatePrintMs(stats);
}

export async function sendDataUnlocked(): Promise<void> {
  const stats = state.buffer;
  await send("sendData", () => NativeModule.sendData(), stats);
}

export async function sendRawDataUnlocked(data: number[]): Promise<void> {
  const bytes = validateBytes("sendRawData", data);
  // Native sendRawData appends to the current buffer and sends everything.
  const stats = { ...state.buffer, bytes: state.buffer.bytes + bytes.length };
  await send("sendRawData", () => NativeModule.sendRawData(bytes), stats);
}

export async function openCashDrawerUnlocked(): Promise<void> {
  // Native openCashDrawer appends a pulse to the current buffer and sends it.
  await send("openCashDrawer", () => NativeModule.openCashDrawer(), {
    ...state.buffer,
  });
}

const isMacAddress = (value: string) =>
  /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(value);

/**
 * Discovery results contain duplicates (one TCP and one TCPS entry per
 * printer). Keep one entry per device, preferring the encrypted TCPS target.
 */
export function dedupePrinters(
  printers: Partial<DiscoveredPrinter>[],
): DiscoveredPrinter[] {
  const byKey = new Map<string, DiscoveredPrinter>();
  for (const printer of printers ?? []) {
    if (!printer || typeof printer.target !== "string") continue;
    const key =
      printer.mac && isMacAddress(printer.mac)
        ? printer.mac.toUpperCase()
        : printer.target;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...printer, target: printer.target });
    } else if (
      printer.target.startsWith("TCPS:") &&
      !existing.target.startsWith("TCPS:")
    ) {
      existing.target = printer.target;
    }
  }
  return Array.from(byKey.values());
}

export async function discoverUnlocked(
  portType: PrinterPortType,
  durationMs: number = state.userTimeoutMs,
): Promise<DiscoveredPrinter[]> {
  const type = validatePortType(portType);
  setNativeTimeout(durationMs);
  const printers = await callNative(
    "discoverPrinters",
    () =>
      NativeModule.discoverPrinters(type) as Promise<
        Partial<DiscoveredPrinter>[]
      >,
    durationMs + NATIVE_GRACE_MS + 5000,
  );
  return dedupePrinters(Array.isArray(printers) ? printers : []);
}

/**
 * Builds the fastest equivalent target. A MAC-based TCP target makes the SDK
 * search the network on every connect; when the IP is known, use it.
 */
export function resolveTarget(printer: {
  target: string;
  ip?: string;
}): string {
  // Only plain TCP: an encrypted (TCPS) connection must use the discovered
  // MAC target, e.g. "TCPS:A4:D7:3C:A2:5D:5D[local_printer]". The Epson SDK
  // fails to connect to "TCPS:<ip>" (verified on a TM-m30III).
  const match = /^TCP:(.+)$/i.exec(printer.target);
  if (
    match &&
    isMacAddress(match[1]) &&
    printer.ip &&
    /^[0-9.]+$/.test(printer.ip)
  ) {
    return `TCP:${printer.ip}`;
  }
  return printer.target;
}

export { isRetryableCode };

/** Test-only: resets module state. */
export function __resetSessionForTests() {
  state.target = null;
  state.series = null;
  state.seriesName = null;
  state.lang = null;
  state.configured = false;
  state.mustSetup = false;
  state.connected = false;
  state.uncertain = false;
  state.bufferDirty = false;
  state.bufferLost = false;
  state.bufferEmpty = false;
  state.lastActivityAt = 0;
  state.busyUntil = 0;
  state.nativeTimeoutMs = null;
  state.userTimeoutMs = 5000;
  state.buffer = emptyPaperStats();
  state.settleFactor = 1;
  state.printSpeedMmPerSec = null;
  listeners.clear();
}
