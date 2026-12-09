import {
  PrinterLanguage,
  PrinterSeriesName,
} from "./ReactNativeEpsonEpos.types";
import {
  DEFAULT_LANGUAGE,
  DEFAULT_SERIES,
  PRINTER_LANGUAGE,
  PRINTER_SERIES_NAMES,
} from "./constants";

/**
 * @param language the language code
 * @returns the native language value of the printer, defaults to LANG_EN
 */
export function getPrinterLanguage(language: PrinterLanguage): number {
  const selection = PRINTER_LANGUAGE[language];
  if (typeof selection === "number") {
    return selection;
  }
  console.warn("An invalid parameter of language was passed.");
  return PRINTER_LANGUAGE[DEFAULT_LANGUAGE];
}

const normalizeModel = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Infers the printer series from the name reported by discovery
 * (e.g. "TM-m30III" -> "SERIES_TM_M30III").
 *
 * The most specific (longest) model wins, so "TM-m30III" is not mistaken for
 * a TM-m30 and "TM-L100" is not mistaken for a TS-100.
 */
export function getPrinterSeriesByName(
  printerName: PrinterSeriesName | string | undefined | null,
): PrinterSeriesName {
  if (typeof printerName !== "string" || printerName.length === 0) {
    return DEFAULT_SERIES;
  }
  const name = normalizeModel(printerName);
  let best: PrinterSeriesName | undefined;
  let bestLength = 0;
  for (const series of PRINTER_SERIES_NAMES) {
    const model = normalizeModel(series.replace(/^SERIES_/, ""));
    if (model.length > bestLength && name.includes(model)) {
      best = series;
      bestLength = model.length;
    }
  }
  return best ?? DEFAULT_SERIES;
}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms));
