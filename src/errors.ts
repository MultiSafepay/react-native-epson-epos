/**
 * Error normalization for the native Epson module.
 *
 * The native layers report errors inconsistently:
 * - Android rejects with the Epson code in the message (e.g. "ERR_TIMEOUT"),
 *   or with a library code such as "CMD_SEND_DATA".
 * - iOS rejects with a library code (e.g. "ERROR_COMMAND_CONNECT") and drops
 *   the underlying Epson result code.
 *
 * `toPrinterError` turns any of them into an `EpsonPrinterError` with a stable
 * `code` and a `retryable` flag so the JS layer can decide how to recover.
 */

export type EpsonErrorCode =
  // Epson SDK result codes
  | "ERR_PARAM"
  | "ERR_CONNECT"
  | "ERR_TIMEOUT"
  | "ERR_MEMORY"
  | "ERR_ILLEGAL"
  | "ERR_PROCESSING"
  | "ERR_NOT_FOUND"
  | "ERR_IN_USE"
  | "ERR_TYPE_INVALID"
  | "ERR_DISCONNECT"
  | "ERR_ALREADY_OPENED"
  | "ERR_ALREADY_USED"
  | "ERR_BOX_COUNT_OVER"
  | "ERR_BOX_CLIENT_OVER"
  | "ERR_UNSUPPORTED"
  | "ERR_RECOVERY_FAILURE"
  | "ERR_FAILURE"
  // Library codes
  | "ERR_CONNECT_FAILED"
  | "ERR_SEND_FAILED"
  | "ERR_COMMAND_FAILED"
  | "ERR_INVALID_IMAGE"
  | "ERR_NO_PRINTER"
  | "ERR_INVALID_ARGUMENT"
  | "ERR_NATIVE_TIMEOUT"
  | "ERR_DISCOVERY"
  | "ERR_UNKNOWN";

export class EpsonPrinterError extends Error {
  readonly code: EpsonErrorCode;
  readonly operation: string;
  readonly retryable: boolean;
  readonly nativeCode?: string;
  readonly cause?: unknown;

  constructor(
    code: EpsonErrorCode,
    message: string,
    options: {
      operation?: string;
      nativeCode?: string;
      cause?: unknown;
      retryable?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "EpsonPrinterError";
    this.code = code;
    this.operation = options.operation ?? "unknown";
    this.nativeCode = options.nativeCode;
    this.cause = options.cause;
    this.retryable = options.retryable ?? isRetryableCode(code);
  }
}

const KNOWN_CODES: EpsonErrorCode[] = (
  [
    "ERR_PARAM",
    "ERR_CONNECT",
    "ERR_TIMEOUT",
    "ERR_MEMORY",
    "ERR_ILLEGAL",
    "ERR_PROCESSING",
    "ERR_NOT_FOUND",
    "ERR_IN_USE",
    "ERR_TYPE_INVALID",
    "ERR_DISCONNECT",
    "ERR_ALREADY_OPENED",
    "ERR_ALREADY_USED",
    "ERR_BOX_COUNT_OVER",
    "ERR_BOX_CLIENT_OVER",
    "ERR_UNSUPPORTED",
    "ERR_RECOVERY_FAILURE",
    "ERR_FAILURE",
    "ERR_CONNECT_FAILED",
    "ERR_SEND_FAILED",
    "ERR_COMMAND_FAILED",
    "ERR_INVALID_IMAGE",
    "ERR_NO_PRINTER",
    "ERR_INVALID_ARGUMENT",
    "ERR_NATIVE_TIMEOUT",
    "ERR_DISCOVERY",
  ] as EpsonErrorCode[]
)
  // Longest first, so ERR_CONNECT never shadows ERR_CONNECT_FAILED.
  .sort((a, b) => b.length - a.length);

const CODE_PATTERNS = KNOWN_CODES.map(
  (code) => [new RegExp(`\\b${code}\\b`), code] as const,
);

/** Library (native wrapper) codes, as emitted by iOS (`ERROR_*`) and Android. */
const NATIVE_CODE_MAP: [RegExp, EpsonErrorCode][] = [
  [
    /ERROR_COMMAND_CONNECT|CMD_CONNECT|did fail (to )?connect/i,
    "ERR_CONNECT_FAILED",
  ],
  [
    /ERROR_COMMAND_SEND_DATA|CMD_SEND_DATA|did fail to send/i,
    "ERR_SEND_FAILED",
  ],
  [/ERROR_COMMAND_ADD_PULSE|CMD_ADD_PULSE/i, "ERR_SEND_FAILED"],
  [/ERROR_PRINTER_NOT_FOUND|NOT_FOUND\b|no printer/i, "ERR_NO_PRINTER"],
  [/ERROR_MISSING_TARGET|MISSING_TARGET/i, "ERR_NO_PRINTER"],
  [/ERROR_IMAGE_NOT_VALID|decode image/i, "ERR_INVALID_IMAGE"],
  [/ERROR_START_DISCOVERY|discovery/i, "ERR_DISCOVERY"],
  [/ERROR_COMMAND_DISCONNECT|ERROR_DISCONNECT_PRINTER/i, "ERR_DISCONNECT"],
  [/ERROR_COMMAND_|CMD_/i, "ERR_COMMAND_FAILED"],
];

/** Errors after which reconnecting and trying again is likely to succeed. */
const RETRYABLE: ReadonlySet<EpsonErrorCode> = new Set<EpsonErrorCode>([
  "ERR_CONNECT",
  "ERR_TIMEOUT",
  "ERR_ILLEGAL",
  "ERR_PROCESSING",
  "ERR_NOT_FOUND",
  "ERR_IN_USE",
  "ERR_DISCONNECT",
  "ERR_FAILURE",
  "ERR_CONNECT_FAILED",
  "ERR_SEND_FAILED",
  "ERR_NATIVE_TIMEOUT",
  "ERR_UNKNOWN",
]);

export function isRetryableCode(code: EpsonErrorCode): boolean {
  return RETRYABLE.has(code);
}

/** Errors that mean the native connection can no longer be trusted. */
const CONNECTION_LOST: ReadonlySet<EpsonErrorCode> = new Set<EpsonErrorCode>([
  "ERR_CONNECT",
  "ERR_TIMEOUT",
  "ERR_ILLEGAL",
  "ERR_DISCONNECT",
  "ERR_FAILURE",
  "ERR_SEND_FAILED",
  "ERR_CONNECT_FAILED",
  "ERR_NATIVE_TIMEOUT",
  "ERR_UNKNOWN",
  "ERR_PROCESSING",
]);

export function isConnectionError(error: EpsonPrinterError): boolean {
  return CONNECTION_LOST.has(error.code);
}

function describe(value: unknown): { message: string; nativeCode?: string } {
  if (value instanceof Error) {
    const nativeCode = (value as { code?: unknown }).code;
    return {
      message: value.message ?? String(value),
      nativeCode: typeof nativeCode === "string" ? nativeCode : undefined,
    };
  }
  if (typeof value === "string") {
    return { message: value };
  }
  if (value && typeof value === "object") {
    const { message, code } = value as { message?: unknown; code?: unknown };
    return {
      message: typeof message === "string" ? message : "Unknown error",
      nativeCode: typeof code === "string" ? code : undefined,
    };
  }
  return { message: "Unknown error" };
}

export function toPrinterError(
  error: unknown,
  operation: string,
): EpsonPrinterError {
  if (error instanceof EpsonPrinterError) {
    return error;
  }
  const { message, nativeCode } = describe(error);
  const haystack = `${nativeCode ?? ""} ${message}`;

  let code: EpsonErrorCode | undefined = CODE_PATTERNS.find(([pattern]) =>
    pattern.test(haystack),
  )?.[1];
  if (!code) {
    code = NATIVE_CODE_MAP.find(([pattern]) => pattern.test(haystack))?.[1];
  }

  return new EpsonPrinterError(
    code ?? "ERR_UNKNOWN",
    `${operation} failed: ${code ?? message}`,
    { operation, nativeCode, cause: error },
  );
}
