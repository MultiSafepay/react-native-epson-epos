/**
 * Input validation for everything that crosses the JS -> native boundary.
 *
 * The native code trusts its inputs. Some malformed values crash the app
 * (e.g. iOS traps on `UInt8(256)` in `sendRawData` and force-unwraps the
 * discovery port type) or allocate unbounded memory (huge image sizes).
 * Validating here closes those paths without a native release.
 */
import type { PrinterPortType } from "./ReactNativeEpsonEpos.types";
import { EpsonPrinterError } from "./errors";

export const LIMITS = {
  /** Max bytes accepted by sendRawData in one call (raster logos can be large). */
  rawDataMaxBytes: 1024 * 1024,
  /** Max characters per addText call. */
  textMaxLength: 64 * 1024,
  /** Max base64 payload for one image (~7.5 MB decoded). */
  imageMaxBase64Length: 10 * 1024 * 1024,
  /** Max image width, in printer dots (paper is at most ~832 dots wide). */
  imageMaxWidth: 4096,
  /** Max image height, in printer dots (Epson limit; long receipts as one image). */
  imageMaxHeight: 65535,
  /** Epson accepts 0..255 feed lines. */
  feedLineMax: 255,
  /** Epson text size multiplier range. */
  textSizeMin: 1,
  textSizeMax: 8,
  /** Epson timeout range for connect/discovery, in ms. */
  timeoutMinMs: 1000,
  timeoutMaxMs: 300000,
  targetMaxLength: 256,
} as const;

const PORT_TYPES: readonly PrinterPortType[] = [
  "ALL",
  "LAN",
  "BLUETOOTH",
  "USB",
];
const TARGET_PATTERN = /^(TCP|TCPS|BT|BLE|USB):[^\s]+$/i;

function invalid(operation: string, message: string): EpsonPrinterError {
  return new EpsonPrinterError(
    "ERR_INVALID_ARGUMENT",
    `${operation}: ${message}`,
    {
      operation,
      retryable: false,
    },
  );
}

function assertInteger(
  operation: string,
  name: string,
  value: unknown,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalid(operation, `${name} must be a finite number`);
  }
  const int = Math.floor(value);
  if (int < min || int > max) {
    throw invalid(operation, `${name} must be between ${min} and ${max}`);
  }
  return int;
}

export function validateTarget(operation: string, target: unknown): string {
  if (typeof target !== "string") {
    throw invalid(operation, "target must be a string");
  }
  const trimmed = target.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > LIMITS.targetMaxLength ||
    !TARGET_PATTERN.test(trimmed)
  ) {
    throw invalid(
      operation,
      "target must look like TCP:<ip>, TCPS:<ip>, BT:<address>, BLE:<address> or USB:<path>",
    );
  }
  return trimmed;
}

export function validatePortType(portType: unknown): PrinterPortType {
  if (!PORT_TYPES.includes(portType as PrinterPortType)) {
    throw invalid(
      "discoverPrinters",
      `portType must be one of ${PORT_TYPES.join(", ")}`,
    );
  }
  return portType as PrinterPortType;
}

export function validateTimeout(timeout: unknown): number {
  return assertInteger(
    "setTimeout",
    "timeout",
    timeout,
    LIMITS.timeoutMinMs,
    LIMITS.timeoutMaxMs,
  );
}

export function validateBytes(operation: string, data: unknown): number[] {
  if (!Array.isArray(data) || data.length === 0) {
    throw invalid(operation, "data must be a non-empty array of bytes");
  }
  if (data.length > LIMITS.rawDataMaxBytes) {
    throw invalid(
      operation,
      `data must not exceed ${LIMITS.rawDataMaxBytes} bytes`,
    );
  }
  for (let i = 0; i < data.length; i++) {
    const byte = data[i];
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) {
      throw invalid(
        operation,
        `data[${i}] must be an integer between 0 and 255`,
      );
    }
  }
  return data as number[];
}

export function validateText(text: unknown): string {
  if (typeof text !== "string") {
    throw invalid("addText", "text must be a string");
  }
  if (text.length > LIMITS.textMaxLength) {
    throw invalid(
      "addText",
      `text must not exceed ${LIMITS.textMaxLength} characters`,
    );
  }
  return text;
}

export function validateFeedLine(line: unknown): number {
  return assertInteger("addFeedLine", "line", line, 0, LIMITS.feedLineMax);
}

export function validateTextSize(
  width: unknown,
  height: unknown,
): [number, number] {
  return [
    assertInteger(
      "addTextSize",
      "width",
      width,
      LIMITS.textSizeMin,
      LIMITS.textSizeMax,
    ),
    assertInteger(
      "addTextSize",
      "height",
      height,
      LIMITS.textSizeMin,
      LIMITS.textSizeMax,
    ),
  ];
}

const DATA_URI_PREFIX = /^data:image\/[a-z0-9.+-]+;base64,/i;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export function validateImage(
  base64: unknown,
  width: unknown,
  height: unknown,
): { base64: string; width: number; height: number } {
  if (typeof base64 !== "string") {
    throw invalid("addImage", "base64 must be a string");
  }
  // Native decoders reject data URIs and whitespace; strip them here.
  const payload = base64.replace(DATA_URI_PREFIX, "").replace(/\s+/g, "");
  if (payload.length === 0 || payload.length > LIMITS.imageMaxBase64Length) {
    throw invalid("addImage", "base64 is empty or too large");
  }
  if (payload.length % 4 !== 0 || !BASE64_PATTERN.test(payload)) {
    throw invalid("addImage", "base64 is not valid");
  }
  return {
    base64: payload,
    width: assertInteger("addImage", "width", width, 1, LIMITS.imageMaxWidth),
    height: assertInteger(
      "addImage",
      "height",
      height,
      1,
      LIMITS.imageMaxHeight,
    ),
  };
}
