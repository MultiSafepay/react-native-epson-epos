import { Platform } from "react-native";

import type {
  PrinterLanguage,
  PrinterSeriesName,
} from "./ReactNativeEpsonEpos.types";

/**
 * Native values of the Epson printer series constants, per platform.
 *
 * IMPORTANT: these values are NOT the same on iOS and Android, and they are
 * NOT a simple 0..N sequence. Previous versions of this library passed the
 * index of a TypeScript enum to the native `setupPrinter`, which configured
 * most printers with the wrong model (e.g. a TM-T20 was set up as a TM-T70,
 * a TM-T88 as a TM-T90KP and a TM-m50 as a TM-T88VII).
 *
 * Verified against the Epson ePOS SDK 2.35.0 shipped with this package:
 * - iOS: `enum Epos2PrinterSeries` in `ios/PrinterSDK/.../ePOS2.h`
 * - Android: `com.epson.epos2.printer.Printer.TM_*` in `android/libs/ePOS2.jar`
 */
const IOS_SERIES: Record<PrinterSeriesName, number> = {
  SERIES_TM_M10: 0,
  SERIES_TM_M30: 1,
  SERIES_TM_P20: 2,
  SERIES_TM_P60: 3,
  SERIES_TM_P60II: 4,
  SERIES_TM_P80: 5,
  SERIES_TM_T20: 6,
  SERIES_TM_T60: 7,
  SERIES_TM_T70: 8,
  SERIES_TM_T81: 9,
  SERIES_TM_T82: 10,
  SERIES_TM_T83: 11,
  SERIES_TM_T88: 12,
  SERIES_TM_T90: 13,
  SERIES_TM_T90KP: 14,
  SERIES_TM_U220: 15,
  SERIES_TM_U330: 16,
  SERIES_TM_L90: 17,
  SERIES_TM_H6000: 18,
  SERIES_TM_T83III: 19,
  SERIES_TM_T100: 20,
  SERIES_TM_M30II: 21,
  SERIES_TS_100: 22,
  SERIES_TM_M50: 23,
  SERIES_TM_T88VII: 24,
  SERIES_TM_L90LFC: 25,
  SERIES_TM_L100: 26,
  SERIES_TM_P20II: 27,
  SERIES_TM_P80II: 28,
  SERIES_TM_M30III: 29,
  SERIES_TM_M50II: 30,
  SERIES_TM_M55: 31,
  SERIES_TM_U220II: 32,
};

const ANDROID_SERIES: Record<PrinterSeriesName, number> = {
  SERIES_TM_M10: 0,
  SERIES_TM_M30: 1,
  SERIES_TM_P20: 2,
  SERIES_TM_P60: 3,
  SERIES_TM_P60II: 4,
  SERIES_TM_P80: 5,
  SERIES_TM_T20: 6,
  SERIES_TM_T60: 7,
  SERIES_TM_T70: 8,
  SERIES_TM_T81: 9,
  SERIES_TM_T82: 10,
  SERIES_TM_T83: 11,
  SERIES_TM_T88: 12,
  SERIES_TM_T90: 13,
  SERIES_TM_T90KP: 14,
  SERIES_TM_U220: 15,
  SERIES_TM_U330: 16,
  SERIES_TM_L90: 17,
  SERIES_TM_H6000: 18,
  SERIES_TM_T83III: 19,
  SERIES_TM_T100: 20,
  SERIES_TM_M30II: 22,
  SERIES_TS_100: 23,
  SERIES_TM_M50: 24,
  SERIES_TM_T88VII: 25,
  SERIES_TM_L90LFC: 26,
  SERIES_TM_L100: 28,
  SERIES_TM_P20II: 30,
  SERIES_TM_P80II: 31,
  SERIES_TM_M30III: 32,
  SERIES_TM_M50II: 33,
  SERIES_TM_M55: 34,
  SERIES_TM_U220II: 35,
};

/** Language constants are identical on both platforms (0..7). */
export const PRINTER_LANGUAGE: Record<PrinterLanguage, number> = {
  LANG_EN: 0,
  LANG_JA: 1,
  LANG_ZH_CN: 2,
  LANG_ZH_TW: 3,
  LANG_KO: 4,
  LANG_TH: 5,
  LANG_VI: 6,
  LANG_MULTI: 7,
};

export const PRINTER_SERIES_NAMES = Object.keys(
  IOS_SERIES,
) as PrinterSeriesName[];

export const DEFAULT_SERIES: PrinterSeriesName = "SERIES_TM_T20";
export const DEFAULT_LANGUAGE: PrinterLanguage = "LANG_EN";

export function isPrinterSeriesName(
  value: unknown,
): value is PrinterSeriesName {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(IOS_SERIES, value)
  );
}

/**
 * Returns the value the native Epson SDK expects for the given series on the
 * current platform.
 */
export function getNativeSeriesValue(
  seriesName: PrinterSeriesName,
  platform: string = Platform.OS,
): number {
  const table = platform === "android" ? ANDROID_SERIES : IOS_SERIES;
  const value = table[seriesName];
  return typeof value === "number" ? value : table[DEFAULT_SERIES];
}
