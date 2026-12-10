/**
 * Estimates how long the printer needs to print a job.
 *
 * The native layer does not report when a job has finished printing
 * (`onPtrReceive` is only logged, see docs/NATIVE_ISSUES.md N2), and a send
 * while the printer is still printing fails with ERR_PROCESSING and tears down
 * the connection. So the library waits this estimate before the next send.
 *
 * The estimate is the length of paper the job uses divided by the print
 * speed, plus fixed costs per job and per cut. By default it uses 125 mm/s,
 * which reproduces the estimate of the previous release exactly (1 ms per dot
 * row, 30 ms per line, 500 ms per cut). Rated speeds are not used to go
 * faster: printers run below their rated speed on dense images, and a send
 * that arrives too early costs a retry and a reconnect. Apps that measured
 * their printer (docs/OTA_ROLLOUT.md, scenario 4b) can set
 * `printSpeedMmPerSec` to go faster.
 */
import type { PrinterSeriesName } from "./ReactNativeEpsonEpos.types";

/** 203 dpi thermal head. */
const DOTS_PER_MM = 8;
/** Default line spacing (30 dots = 3.75 mm) for 1x text. */
const LINE_DOTS = 30;
/** Height a text line gains per extra height magnification step. */
const CHAR_DOTS = 24;
/** Fixed cost per job: transfer, processing, and starting the motor. */
const OVERHEAD_MS = 300;
/** Paper fed to bring the last line to the cutter (CUT_FEED). */
const CUT_FEED_MM = 20;
/** Time of the cutter itself (with the feed at 125 mm/s: 500 ms per cut). */
const CUT_MS = 340;
/** Longest wait after one send. */
export const MAX_ESTIMATE_MS = 15000;

/** Speed of the previous estimate (1 ms per dot row); the default. */
const DEFAULT_MM_PER_SEC = 125;

/**
 * Series that print slower than the default, from Epson's spec sheets (rated
 * speed of the slowest model of the series). Their estimate is longer than
 * in the previous release.
 */
const SLOW_SERIES_MM_PER_SEC: Partial<Record<PrinterSeriesName, number>> = {
  SERIES_TM_P20: 100,
  SERIES_TM_P20II: 100,
  SERIES_TM_P60: 100,
  SERIES_TM_P60II: 100,
  SERIES_TM_P80: 100,
  SERIES_TM_P80II: 100,
};

/**
 * Impact (dot matrix) printers: about 4.7 lines/s. As in the previous
 * release, everything (paper, cuts and fixed costs) takes 6x as long.
 */
const IMPACT_SERIES = new Set<string>([
  "SERIES_TM_U220",
  "SERIES_TM_U220II",
  "SERIES_TM_U330",
]);
const IMPACT_SLOWDOWN = 6;

/** What a job puts on paper, accumulated while it is built. */
export interface PaperStats {
  /** Dot rows of paper used by text, feeds and images. */
  dots: number;
  cuts: number;
  /** Raw bytes sent with sendRawData. */
  bytes: number;
  /** Current text height magnification (addTextSize). */
  textHeight: number;
}

export const emptyPaperStats = (): PaperStats => ({
  dots: 0,
  cuts: 0,
  bytes: 0,
  textHeight: 1,
});

/** Number of printed lines in a text: one per newline, at least one. */
const lineCount = (text: string) => Math.max(1, text.split("\n").length - 1);

export function addTextToStats(stats: PaperStats, text: string) {
  stats.dots +=
    lineCount(text) * (LINE_DOTS + CHAR_DOTS * (stats.textHeight - 1));
}

export function addFeedToStats(stats: PaperStats, lines: number) {
  stats.dots += lines * LINE_DOTS;
}

export function addImageToStats(stats: PaperStats, height: number) {
  stats.dots += height;
}

export interface PrintTimeOptions {
  seriesName?: string | null;
  /** Measured speed (mm/s) that replaces the default. */
  mmPerSec?: number | null;
  /** Scales the result; 0 disables the wait. */
  factor?: number;
}

export function printSpeedMmPerSec(options: PrintTimeOptions): number {
  if (options.mmPerSec && options.mmPerSec > 0) {
    return options.mmPerSec;
  }
  if (options.seriesName && IMPACT_SERIES.has(options.seriesName)) {
    return DEFAULT_MM_PER_SEC / IMPACT_SLOWDOWN;
  }
  return (
    (options.seriesName &&
      SLOW_SERIES_MM_PER_SEC[options.seriesName as PrinterSeriesName]) ||
    DEFAULT_MM_PER_SEC
  );
}

export function estimatePrintMs(
  stats: PaperStats,
  options: PrintTimeOptions = {},
): number {
  const factor = options.factor ?? 1;
  if (factor === 0) return 0;
  const speed = printSpeedMmPerSec(options);
  const slowdown =
    options.seriesName && IMPACT_SERIES.has(options.seriesName)
      ? IMPACT_SLOWDOWN
      : 1;
  const paperMm = stats.dots / DOTS_PER_MM + stats.cuts * CUT_FEED_MM;
  const fixedMs = OVERHEAD_MS + stats.cuts * CUT_MS + stats.bytes / 10;
  const ms = fixedMs * slowdown + (paperMm / speed) * 1000;
  return Math.min(MAX_ESTIMATE_MS, Math.round(ms * factor));
}

export type PaperCommand =
  | { type: "text"; text: string }
  | { type: "align"; align: string }
  | { type: "textSize"; width: number; height: number }
  | { type: "feed"; lines: number }
  | { type: "image"; base64: string; width: number; height: number }
  | { type: "cut" };

/** Paper used by a list of print commands, without building them natively. */
export function statsForCommands(
  commands: readonly PaperCommand[],
): PaperStats {
  const stats = emptyPaperStats();
  for (const command of commands) {
    switch (command.type) {
      case "text":
        addTextToStats(stats, command.text);
        break;
      case "textSize":
        stats.textHeight = command.height;
        break;
      case "feed":
        addFeedToStats(stats, command.lines);
        break;
      case "image":
        addImageToStats(stats, command.height);
        break;
      case "cut":
        stats.cuts += 1;
        break;
    }
  }
  return stats;
}
