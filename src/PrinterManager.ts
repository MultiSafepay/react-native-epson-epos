/**
 * High-level, self-healing printing API.
 *
 * Usage:
 *   printerManager.setPrinter(discoveredPrinter);
 *   await printerManager.print([
 *     { type: "align", align: "center" },
 *     { type: "text", text: "Hello\n" },
 *     { type: "cut" },
 *   ]);
 *
 * What it does for you:
 * - Serializes all jobs (and low-level calls) so commands never interleave.
 * - Reuses the connection across jobs and closes it after `idleDisconnectMs`
 *   so other terminals can use a shared printer.
 * - Reconnects and replays a job when the connection dropped, with backoff.
 * - Waits for the previous job to finish printing before sending the next,
 *   and sends tickets queued meanwhile for the same printer in one go.
 * - Merges consecutive text and feed commands, and drops repeated style
 *   commands, so a ticket needs fewer native calls.
 * - Connects by IP instead of MAC when possible, and re-discovers the printer
 *   by MAC when its IP changed (DHCP).
 */
import type {
  PrinterLanguage,
  PrinterPortType,
  PrinterSeriesName,
} from "./ReactNativeEpsonEpos.types";
import {
  DEFAULT_LANGUAGE,
  getNativeSeriesValue,
  isPrinterSeriesName,
} from "./constants";
import { EpsonPrinterError, isConnectionError, toPrinterError } from "./errors";
import { MAX_ESTIMATE_MS, statsForCommands } from "./printTime";
import {
  addCutUnlocked,
  addFeedLineUnlocked,
  addImageUnlocked,
  addTextAlignUnlocked,
  addTextSizeUnlocked,
  addTextUnlocked,
  clearBufferIfNeededUnlocked,
  clearBufferUnlocked,
  connectUnlocked,
  DiscoveredPrinter,
  disconnectUnlocked,
  discoverUnlocked,
  estimateJobMs,
  getLastActivityAt,
  getSettleFactor,
  getSnapshot,
  hasPendingBuffer,
  lock,
  openCashDrawerUnlocked,
  resolveTarget,
  sendDataUnlocked,
  sendRawDataUnlocked,
  setPrintSpeed,
  setSettleFactor,
  setupUnlocked,
  subscribe as subscribeSession,
  waitUntilIdle,
} from "./session";
import { getPrinterLanguage, getPrinterSeriesByName, sleep } from "./utils";
import {
  LIMITS,
  validateFeedLine,
  validateImage,
  validateTarget,
  validateText,
  validateTextSize,
} from "./validation";

export type PrintCommand =
  | { type: "text"; text: string }
  | { type: "align"; align: "left" | "center" | "right" }
  | { type: "textSize"; width: number; height: number }
  | { type: "feed"; lines: number }
  | { type: "image"; base64: string; width: number; height: number }
  | { type: "cut" };

export interface PrinterConfig {
  /** Target from discovery, e.g. "TCP:192.168.1.20" or "TCPS:00:11:22:33:44:55". */
  target: string;
  ip?: string;
  /** Used to find the printer again if its IP address changes. */
  mac?: string;
  /** Model name from discovery, used to infer the series (e.g. "TM-m30III"). */
  name?: string;
  seriesName?: PrinterSeriesName;
  language?: PrinterLanguage;
}

export type PrinterStatus =
  | "unconfigured"
  | "disconnected"
  | "connecting"
  | "connected"
  | "printing"
  | "recovering"
  | "disconnecting";

export interface PrinterStats {
  jobsSucceeded: number;
  jobsFailed: number;
  retries: number;
  connects: number;
  rediscoveries: number;
  lastJobMs: number | null;
  lastConnectMs: number | null;
}

export interface PrinterManagerState {
  status: PrinterStatus;
  printer: PrinterConfig | null;
  /** Target actually used to connect (may differ from printer.target). */
  target: string | null;
  connected: boolean;
  pendingJobs: number;
  lastError: EpsonPrinterError | null;
  stats: PrinterStats;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface PrinterManagerOptions {
  /** Connect timeout per attempt. Default 5000 ms. */
  connectTimeoutMs: number;
  /** Attempts per job, including the first one. Default 3. */
  maxAttempts: number;
  /** Base delay of the exponential backoff between attempts. Default 300 ms. */
  retryDelayMs: number;
  /**
   * Close the connection after this long without jobs, so other terminals
   * can print to a shared printer. 0 keeps the connection open. Default 30000.
   */
  idleDisconnectMs: number;
  /**
   * Replay a job when sending it failed. A send error almost always means
   * nothing was printed, but in rare cases a partial ticket may be repeated.
   * Default true.
   */
  retrySend: boolean;
  /** Re-discover a LAN printer by MAC when it stopped answering. Default true. */
  rediscover: boolean;
  discoveryTimeoutMs: number;
  /**
   * Scales the wait between consecutive jobs while the previous one prints.
   * 0 disables it. Default 1.
   */
  settleFactor: number;
  /**
   * Print speed (mm/s) measured on your printer, used for the wait between
   * tickets instead of the rated speed of its series. Default: from the series.
   */
  printSpeedMmPerSec?: number;
  /**
   * Tickets for the same printer that are queued while the previous one
   * prints are sent together, up to this many per send. 1 disables it.
   * If such a send fails and is retried, all its tickets are sent again.
   * Default 5.
   */
  maxBatchJobs: number;
  /** Estimated print time a batched send may not exceed. Default 6000 ms. */
  maxBatchPrintMs: number;
  logger?: (
    level: LogLevel,
    message: string,
    data?: Record<string, unknown>,
  ) => void;
}

export interface JobResult {
  attempts: number;
  durationMs: number;
  /** Number of tickets sent together with this one (1 = sent alone). */
  batchSize: number;
}

const DEFAULT_OPTIONS: PrinterManagerOptions = {
  connectTimeoutMs: 5000,
  maxAttempts: 3,
  retryDelayMs: 300,
  idleDisconnectMs: 30000,
  retrySend: true,
  rediscover: true,
  discoveryTimeoutMs: 4000,
  settleFactor: 1,
  maxBatchJobs: 5,
  maxBatchPrintMs: 6000,
};

const REDISCOVERY_COOLDOWN_MS = 60000;

/** The printer a job was queued for (captured when the job is enqueued). */
interface Selection {
  printer: PrinterConfig;
  target: string;
  /** Order in which selections were made (see `moved`). */
  seq: number;
}

/** Where a printer moved to, and when (selection order) that was found. */
interface Move {
  target: string;
  seq: number;
}

interface Job {
  name: string;
  /** Builds the job in the native buffer. Safe to repeat. */
  build: () => Promise<void>;
  /** Sends the buffer. */
  send: () => Promise<void>;
  /** Tickets in this job (more than one when batched). Default 1. */
  size?: () => number;
}

/** A print() call waiting in the queue. */
interface PrintRequest {
  /** Position in the shared lock queue (see AsyncLock.issued). */
  ticket: number;
  selection: Selection | null;
  commands: PrintCommand[];
  taken: boolean;
  resolve: (result: JobResult) => void;
  reject: (error: unknown) => void;
}

function invalidArgument(message: string) {
  return new EpsonPrinterError("ERR_INVALID_ARGUMENT", message, {
    operation: "print",
    retryable: false,
  });
}

function validateCommands(commands: unknown): PrintCommand[] {
  if (!Array.isArray(commands) || commands.length === 0) {
    throw invalidArgument("print: commands must be a non-empty array");
  }
  const types = ["text", "align", "textSize", "feed", "image", "cut"];
  commands.forEach((command, index) => {
    if (!command || !types.includes((command as PrintCommand).type)) {
      throw invalidArgument(`print: commands[${index}] has an unknown type`);
    }
  });
  return commands as PrintCommand[];
}

/**
 * Rewrites a ticket with fewer native calls and the same output:
 * consecutive texts and feeds are merged, and align/textSize commands that
 * repeat the current value are dropped. Also validates every value, so a
 * dropped command can never hide an invalid one and an invalid ticket is
 * rejected before it is queued.
 */
export function optimizeCommands(commands: PrintCommand[]): PrintCommand[] {
  const out: PrintCommand[] = [];
  let align: string | null = null;
  let size: string | null = null;
  for (const command of commands) {
    const last = out[out.length - 1];
    switch (command.type) {
      case "text": {
        const text = validateText(command.text);
        if (
          last?.type === "text" &&
          last.text.length + text.length <= LIMITS.textMaxLength
        ) {
          out[out.length - 1] = { type: "text", text: last.text + text };
        } else {
          out.push({ type: "text", text });
        }
        break;
      }
      case "align": {
        if (!["left", "center", "right"].includes(command.align)) {
          throw invalidArgument("print: invalid align");
        }
        if (command.align !== align) {
          out.push({ type: "align", align: command.align });
          align = command.align;
        }
        break;
      }
      case "textSize": {
        const [width, height] = validateTextSize(command.width, command.height);
        const key = `${width}x${height}`;
        if (key !== size) {
          out.push({ type: "textSize", width, height });
          size = key;
        }
        break;
      }
      case "feed": {
        const lines = validateFeedLine(command.lines);
        if (last?.type === "feed" && last.lines + lines <= LIMITS.feedLineMax) {
          out[out.length - 1] = { type: "feed", lines: last.lines + lines };
        } else {
          out.push({ type: "feed", lines });
        }
        break;
      }
      case "image": {
        // Checked here so an invalid ticket fails alone, not with its batch.
        const image = validateImage(
          command.base64,
          command.width,
          command.height,
        );
        out.push({ type: "image", ...image });
        break;
      }
      default:
        out.push(command);
    }
  }
  return out;
}

/**
 * Commands that separate a batched ticket from the next one, so the next one
 * prints as if it had been sent alone: end a line the ticket left open, and
 * put the style it changed back to the defaults.
 */
function separatorAfter(commands: PrintCommand[]): PrintCommand[] {
  const reset: PrintCommand[] = [];
  const lastContent = [...commands]
    .reverse()
    .find((command) => command.type !== "align" && command.type !== "textSize");
  if (lastContent?.type === "text" && !lastContent.text.endsWith("\n")) {
    reset.push({ type: "text", text: "\n" });
  }
  if (commands.some((command) => command.type === "align")) {
    reset.push({ type: "align", align: "left" });
  }
  if (commands.some((command) => command.type === "textSize")) {
    reset.push({ type: "textSize", width: 1, height: 1 });
  }
  return reset;
}

async function applyCommand(command: PrintCommand) {
  switch (command.type) {
    case "text":
      return addTextUnlocked(command.text);
    case "align":
      return addTextAlignUnlocked(command.align);
    case "textSize":
      return addTextSizeUnlocked(command.width, command.height);
    case "feed":
      return addFeedLineUnlocked(command.lines);
    case "image":
      return addImageUnlocked(command.base64, command.width, command.height);
    case "cut":
      return addCutUnlocked();
  }
}

function positiveOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? value
    : fallback;
}

function seriesOf(printer: PrinterConfig): PrinterSeriesName {
  return isPrinterSeriesName(printer.seriesName)
    ? printer.seriesName
    : getPrinterSeriesByName(printer.name);
}

/** Identifies the native printer setup a selection needs. */
function nativeConfigKey(selection: Selection | null): string | null {
  if (!selection) return null;
  const { printer, target } = selection;
  return `${target}|${seriesOf(printer)}|${printer.language ?? DEFAULT_LANGUAGE}`;
}

export class PrinterManager {
  private options: PrinterManagerOptions = { ...DEFAULT_OPTIONS };
  private printer: PrinterConfig | null = null;
  private target: string | null = null;
  private status: PrinterStatus = "unconfigured";
  private lastError: EpsonPrinterError | null = null;
  private stats: PrinterStats = {
    jobsSucceeded: 0,
    jobsFailed: 0,
    retries: 0,
    connects: 0,
    rediscoveries: 0,
    lastJobMs: null,
    lastConnectMs: null,
  };
  private idleTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private lastRediscoveryAt = 0;
  private listeners = new Set<(state: PrinterManagerState) => void>();
  private busy = false;
  /** print() calls not yet sent, in queue order. */
  private pendingPrints: PrintRequest[] = [];
  /**
   * Printers found at a new address: "<MAC>|<old target>" -> new target.
   * Jobs queued before the move still hold the old target.
   */
  private moved = new Map<string, Move>();
  private selectionSeq = 0;

  constructor(options: Partial<PrinterManagerOptions> = {}) {
    this.configure(options);
    subscribeSession(() => {
      // Keep status in sync with low-level API usage outside of jobs.
      if (!this.busy) this.refreshIdleStatus();
    });
  }

  configure(options: Partial<PrinterManagerOptions>) {
    const merged = { ...this.options, ...options };
    // A missing or invalid limit must not turn batching into "unlimited".
    merged.maxBatchJobs = positiveOr(
      Math.floor(merged.maxBatchJobs),
      DEFAULT_OPTIONS.maxBatchJobs,
    );
    merged.maxBatchPrintMs = positiveOr(
      merged.maxBatchPrintMs,
      DEFAULT_OPTIONS.maxBatchPrintMs,
    );
    this.options = merged;
    setSettleFactor(this.options.settleFactor);
    setPrintSpeed(this.options.printSpeedMmPerSec);
  }

  getOptions(): Readonly<PrinterManagerOptions> {
    return this.options;
  }

  getState(): PrinterManagerState {
    return {
      status: this.status,
      printer: this.printer,
      target: this.target,
      connected: getSnapshot().connected,
      pendingJobs: lock.pending,
      lastError: this.lastError,
      stats: { ...this.stats },
    };
  }

  subscribe(listener: (state: PrinterManagerState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Selects the printer to use. Nothing is sent to the printer until the
   * next job (or `connect()`), so this is cheap to call.
   */
  setPrinter(printer: PrinterConfig | null) {
    if (!printer) {
      this.printer = null;
      this.target = null;
      this.cancelIdleTimer();
      this.enqueue(() => disconnectUnlocked()).catch(() => {});
      this.setStatus("unconfigured");
      return;
    }
    validateTarget("setPrinter", printer.target);
    this.printer = { ...printer };
    this.target = resolveTarget(printer);
    this.refreshIdleStatus();
  }

  getPrinter(): PrinterConfig | null {
    return this.printer;
  }

  /** Opens the connection ahead of time to make the first print faster. */
  connect(): Promise<void> {
    const selection = this.selection();
    return this.enqueue(async () => {
      this.cancelIdleTimer();
      try {
        await this.ensureConnected(selection);
        this.lastError = null;
      } catch (error) {
        this.lastError = toPrinterError(error, "connect");
        throw this.lastError;
      } finally {
        this.refreshIdleStatus();
        this.scheduleIdleDisconnect();
      }
    });
  }

  disconnect(): Promise<void> {
    this.cancelIdleTimer();
    return this.enqueue(async () => {
      this.setStatus("disconnecting");
      try {
        await disconnectUnlocked();
      } finally {
        this.refreshIdleStatus();
      }
    });
  }

  /** Prints a receipt. Resolves once the printer accepted the job. */
  print(commands: PrintCommand[]): Promise<JobResult> {
    let optimized: PrintCommand[];
    try {
      optimized = optimizeCommands(validateCommands(commands));
    } catch (error) {
      return Promise.reject(error);
    }
    const request: PrintRequest = {
      ticket: lock.issued,
      // Bind the job to the printer selected now, not when it reaches the queue.
      selection: this.selection(),
      commands: optimized,
      taken: false,
      resolve: () => {},
      reject: () => {},
    };
    const result = new Promise<JobResult>((resolve, reject) => {
      request.resolve = resolve;
      request.reject = reject;
    });
    this.pendingPrints.push(request);
    // Errors reach the caller through `result`.
    this.enqueue(() => this.printBatch(request)).catch(() => {});
    return result;
  }

  openCashDrawer(): Promise<JobResult> {
    return this.runJob({
      name: "openCashDrawer",
      build: clearBufferUnlocked,
      send: openCashDrawerUnlocked,
    });
  }

  sendRawData(data: number[]): Promise<JobResult> {
    return this.runJob({
      name: "sendRawData",
      build: clearBufferUnlocked,
      send: () => sendRawDataUnlocked(data),
    });
  }

  /** Discovers printers (LAN by default). Results are de-duplicated. */
  discover(portType: PrinterPortType = "LAN"): Promise<DiscoveredPrinter[]> {
    return this.enqueue(() =>
      discoverUnlocked(portType, this.options.discoveryTimeoutMs),
    );
  }

  // -------------------------------------------------------------------------

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const promise = lock.run(task);
    this.emit();
    return promise.finally(() => this.emit());
  }

  private selection(): Selection | null {
    return this.printer && this.target
      ? {
          printer: this.printer,
          target: this.target,
          seq: (this.selectionSeq += 1),
        }
      : null;
  }

  private runJob(job: Job): Promise<JobResult> {
    // Bind the job to the printer selected now, not when it reaches the queue.
    const selection = this.selection();
    return this.enqueue(() => this.executeJob(job, selection));
  }

  /**
   * Runs a print() request, together with the print() requests queued right
   * behind it for the same printer. Caller must hold the lock.
   */
  private async printBatch(leader: PrintRequest): Promise<void> {
    if (leader.taken) {
      // Already sent as part of an earlier batch.
      return;
    }
    this.take(leader);
    const batch = [leader];
    let collected = false;
    try {
      const result = await this.executeJob(
        {
          name: "print",
          build: async () => {
            if (!collected) {
              collected = true;
              // Wait for the previous ticket first, so every ticket queued
              // meanwhile can join this send instead of waiting its own turn.
              await waitUntilIdle();
              batch.push(...this.collectBatch(leader));
            }
            await clearBufferIfNeededUnlocked();
            for (let index = 0; index < batch.length; index += 1) {
              if (index > 0) {
                for (const command of separatorAfter(
                  batch[index - 1].commands,
                )) {
                  await applyCommand(command);
                }
              }
              for (const command of batch[index].commands) {
                await applyCommand(command);
              }
            }
          },
          send: sendDataUnlocked,
          size: () => batch.length,
        },
        leader.selection,
      );
      batch.forEach((request) => request.resolve(result));
    } catch (error) {
      batch.forEach((request) => request.reject(error));
    }
  }

  private take(request: PrintRequest) {
    request.taken = true;
    const index = this.pendingPrints.indexOf(request);
    if (index >= 0) this.pendingPrints.splice(index, 1);
  }

  /**
   * The print() requests directly behind `leader` in the lock queue (no other
   * task in between, so the order of everything else is kept) for the same
   * printer, within the batch limits.
   */
  private collectBatch(leader: PrintRequest): PrintRequest[] {
    const maxJobs = Math.max(1, Math.floor(this.options.maxBatchJobs));
    const key = nativeConfigKey(leader.selection);
    if (maxJobs <= 1 || !key || !leader.selection) return [];
    const printer = { seriesName: seriesOf(leader.selection.printer) };
    // Compare what will actually be waited after the send: scaled by the
    // settle factor (never below the unscaled time) and capped at 15 s.
    const scale = Math.max(1, getSettleFactor());
    const budgetMs = Math.min(this.options.maxBatchPrintMs, MAX_ESTIMATE_MS);
    const estimate = (request: PrintRequest) =>
      estimateJobMs(statsForCommands(request.commands), printer) * scale;

    const batch: PrintRequest[] = [];
    let ticket = leader.ticket;
    let printMs = estimate(leader);
    for (const candidate of this.pendingPrints) {
      if (batch.length + 1 >= maxJobs) break;
      if (candidate.ticket !== ticket + 1) break;
      if (candidate.selection) this.followMove(candidate.selection);
      if (nativeConfigKey(candidate.selection) !== key) break;
      const candidateMs = estimate(candidate);
      if (printMs + candidateMs > budgetMs) break;
      batch.push(candidate);
      ticket = candidate.ticket;
      printMs += candidateMs;
    }
    batch.forEach((request) => this.take(request));
    if (batch.length > 0) {
      this.log("debug", "sending queued tickets together", {
        tickets: batch.length + 1,
        estimatedPrintMs: printMs,
      });
    }
    return batch;
  }

  /** Runs a job with reconnects and retries. Caller must hold the lock. */
  private async executeJob(
    job: Job,
    selection: Selection | null,
  ): Promise<JobResult> {
    this.busy = true;
    this.cancelIdleTimer();
    const startedAt = Date.now();
    let maxAttempts = Math.max(1, Math.floor(this.options.maxAttempts));
    let connectFailures = 0;
    let attempt = 0;

    try {
      for (;;) {
        attempt += 1;
        let phase: "connect" | "build" | "send" = "connect";
        try {
          await this.ensureConnected(selection, attempt > 1);
          phase = "build";
          this.setStatus("printing");
          await job.build();
          phase = "send";
          await job.send();
          await clearBufferUnlocked().catch(() => {});

          const durationMs = Date.now() - startedAt;
          const batchSize = job.size?.() ?? 1;
          this.stats.jobsSucceeded += batchSize;
          this.stats.lastJobMs = durationMs;
          this.lastError = null;
          this.log("info", `${job.name} succeeded`, {
            attempts: attempt,
            durationMs,
            batchSize,
          });
          return { attempts: attempt, durationMs, batchSize };
        } catch (rawError) {
          const error = toPrinterError(rawError, job.name);
          this.lastError = error;
          this.log(
            "warn",
            `${job.name} attempt ${attempt} failed in ${phase}`,
            {
              code: error.code,
              message: error.message,
            },
          );

          if (phase === "connect") {
            connectFailures += 1;
            if (
              connectFailures >= 2 &&
              selection &&
              (await this.rediscover(selection))
            ) {
              // The printer moved to a new IP: give it one more try.
              maxAttempts = Math.max(maxAttempts, attempt + 1);
            }
          }

          const canRetry =
            attempt < maxAttempts &&
            error.retryable &&
            error.code !== "ERR_NATIVE_TIMEOUT" &&
            (phase !== "send" || this.options.retrySend);
          if (!canRetry) {
            throw error;
          }

          if (getSnapshot().connected && isConnectionError(error)) {
            // Start the next attempt from a clean connection.
            await disconnectUnlocked().catch(() => {});
          }
          this.stats.retries += 1;
          this.setStatus("recovering");
          await sleep(this.backoff(attempt));
        }
      }
    } catch (error) {
      this.stats.jobsFailed += job.size?.() ?? 1;
      this.log("error", `${job.name} failed`, {
        code: (error as EpsonPrinterError).code,
        attempts: attempt,
      });
      throw error;
    } finally {
      this.busy = false;
      this.refreshIdleStatus();
      this.scheduleIdleDisconnect();
    }
  }

  private async ensureConnected(selection: Selection | null, isRetry = false) {
    if (!selection) {
      throw new EpsonPrinterError(
        "ERR_NO_PRINTER",
        "No printer selected: call printerManager.setPrinter() first",
        { operation: "connect", retryable: false },
      );
    }
    this.followMove(selection);
    const { printer, target } = selection;
    const seriesName = seriesOf(printer);
    await setupUnlocked(
      target,
      getNativeSeriesValue(seriesName),
      getPrinterLanguage(printer.language ?? DEFAULT_LANGUAGE),
      seriesName,
    );
    if (getSnapshot().connected) {
      return;
    }
    this.setStatus(isRetry ? "recovering" : "connecting");
    const startedAt = Date.now();
    await connectUnlocked({
      timeoutMs: this.options.connectTimeoutMs,
      allowCleanupRetry: true,
    });
    this.stats.connects += 1;
    this.stats.lastConnectMs = Date.now() - startedAt;
    this.log("debug", "connected", {
      target,
      ms: this.stats.lastConnectMs,
    });
  }

  /** Looks the printer up by MAC; returns true when its target changed. */
  private async rediscover(selection: Selection): Promise<boolean> {
    const { printer } = selection;
    // Only IP-based TCP targets can go stale. TCPS targets are MAC-based and
    // must stay that way: the Epson SDK cannot connect to "TCPS:<ip>".
    const usesIp = /^TCP:[0-9.]+$/i.test(selection.target);
    if (
      !this.options.rediscover ||
      !printer.mac ||
      !usesIp ||
      Date.now() - this.lastRediscoveryAt < REDISCOVERY_COOLDOWN_MS
    ) {
      return false;
    }
    this.lastRediscoveryAt = Date.now();
    this.stats.rediscoveries += 1;
    this.log("info", "re-discovering printer by MAC", { mac: printer.mac });

    const found = await discoverUnlocked(
      "LAN",
      this.options.discoveryTimeoutMs,
    ).catch(() => [] as DiscoveredPrinter[]);
    const mac = printer.mac.toUpperCase();
    const match = found.find(
      (candidate) => candidate.mac?.toUpperCase() === mac,
    );
    if (!match?.ip) {
      return false;
    }
    const target = `TCP:${match.ip}`;
    if (target === selection.target) {
      return false;
    }
    this.log("info", "printer found at a new address", { target });
    this.recordMove(mac, selection.target, target);
    const updated = { ...printer, ip: match.ip, target };
    // Only update the selection if the user did not pick another printer meanwhile.
    if (this.printer === printer) {
      this.printer = updated;
      this.target = target;
    }
    selection.printer = updated;
    selection.target = target;
    this.emit();
    return true;
  }

  /** Remembers that the printer with this MAC moved from one target to another. */
  private recordMove(mac: string, from: string, to: string) {
    // Only selections made until now can still point at the old address.
    const seq = this.selectionSeq + 1;
    // Moving back to an earlier address must not leave a loop behind.
    this.moved.delete(`${mac}|${to}`);
    for (const [key, move] of this.moved) {
      if (key.startsWith(`${mac}|`) && move.target === from) {
        this.moved.set(key, { target: to, seq: move.seq });
      }
    }
    this.moved.set(`${mac}|${from}`, { target: to, seq });
  }

  /**
   * Points a selection made before its printer moved to the new address. A
   * selection made after the move is used as given: the app chose it.
   */
  private followMove(selection: Selection) {
    const mac = selection.printer.mac?.toUpperCase();
    const move = mac && this.moved.get(`${mac}|${selection.target}`);
    if (!move || selection.seq >= move.seq) return;
    const target = move.target;
    if (target === selection.target) return;
    selection.printer = {
      ...selection.printer,
      ip: target.replace(/^TCP:/i, ""),
      target,
    };
    selection.target = target;
  }

  private backoff(attempt: number) {
    const base = this.options.retryDelayMs * 2 ** (attempt - 1);
    return Math.min(base, 4000) + Math.floor(Math.random() * 100);
  }

  private scheduleIdleDisconnect(after?: number) {
    this.cancelIdleTimer();
    const delay = this.options.idleDisconnectMs;
    if (!delay || delay <= 0 || !getSnapshot().connected) return;
    this.idleTimer = globalThis.setTimeout(() => {
      this.idleTimer = null;
      this.enqueue(async () => {
        if (!getSnapshot().connected) return;
        const idleFor = Date.now() - getLastActivityAt();
        // Low-level API activity (or a ticket being built) keeps it open.
        if (hasPendingBuffer() || idleFor < delay) {
          this.scheduleIdleDisconnect(
            Math.max(delay - idleFor, Math.min(delay, 1000)),
          );
          return;
        }
        this.log("debug", "idle: closing connection");
        this.setStatus("disconnecting");
        try {
          await disconnectUnlocked();
        } finally {
          this.refreshIdleStatus();
        }
      }).catch((error) =>
        this.log("warn", "idle disconnect failed", {
          code: (error as EpsonPrinterError).code,
        }),
      );
    }, after ?? delay);
  }

  private cancelIdleTimer() {
    if (this.idleTimer) {
      globalThis.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private refreshIdleStatus() {
    if (!this.printer) {
      this.setStatus("unconfigured");
    } else {
      this.setStatus(getSnapshot().connected ? "connected" : "disconnected");
    }
  }

  private setStatus(status: PrinterStatus) {
    if (this.status !== status) {
      this.status = status;
    }
    this.emit();
  }

  private emit() {
    const state = this.getState();
    this.listeners.forEach((listener) => {
      try {
        listener(state);
      } catch {
        // Listener errors must never break printing.
      }
    });
  }

  private log(
    level: LogLevel,
    message: string,
    data?: Record<string, unknown>,
  ) {
    try {
      this.options.logger?.(level, message, data);
    } catch {
      // ignore logger failures
    }
  }
}

/** Shared instance: the native module drives a single printer at a time. */
export const printerManager = new PrinterManager();
