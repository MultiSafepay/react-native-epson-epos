import type { EventSubscription } from "expo-modules-core";
import { Platform, PermissionsAndroid, Permission } from "react-native";

import {
  ChangeEventPayload,
  PrinterLanguage,
  PrinterSeriesName,
  PrinterPortType,
  ReactNativeEpsonEposViewProps,
} from "./ReactNativeEpsonEpos.types";
import ReactNativeEpsonEposModule from "./ReactNativeEpsonEposModule";
import ReactNativeEpsonEposView from "./ReactNativeEpsonEposView";
import {
  DEFAULT_LANGUAGE,
  DEFAULT_SERIES,
  getNativeSeriesValue,
  isPrinterSeriesName,
} from "./constants";
import { EpsonPrinterError } from "./errors";
import * as session from "./session";
import { getPrinterLanguage, getPrinterSeriesByName } from "./utils";
import { LIMITS } from "./validation";

export type { PrinterPortType, PrinterLanguage, PrinterSeriesName };
export { getPrinterSeriesByName, getPrinterLanguage };

// High-level, self-healing API (recommended).
export { PrinterManager, printerManager } from "./PrinterManager";
export type {
  JobResult,
  LogLevel,
  PrintCommand,
  PrinterConfig,
  PrinterManagerOptions,
  PrinterManagerState,
  PrinterStats,
  PrinterStatus,
} from "./PrinterManager";
export type { DiscoveredPrinter } from "./session";
export { EpsonPrinterError } from "./errors";
export type { EpsonErrorCode } from "./errors";
export { LIMITS } from "./validation";

/**
 * Runs a low-level call under the shared lock. Native failures are rethrown
 * as the original native error so existing error handling keeps working;
 * errors raised by this library (validation, timeouts) are EpsonPrinterError.
 */
function run<T>(task: () => Promise<T>): Promise<T> {
  return session.lock.run(task).catch((error: unknown) => {
    if (error instanceof EpsonPrinterError && error.cause instanceof Error) {
      throw error.cause;
    }
    throw error;
  });
}

export interface Printer {
  name?: string;
  target?: string;
  ip?: string;
  mac?: string;
  bt?: string;
  usb?: string;
  usbSerialNumber?: string;
}

// ---------------------------------------------------------------------------
// Low-level API
//
// Same signatures as previous versions. Every call is serialized with the
// high-level API, connection state is tracked in JS (the native flag is
// unreliable), and inputs are validated before they reach native code.
// ---------------------------------------------------------------------------

/**
 * Sets the timeout (ms) used for discovery and for connecting.
 * Values are clamped to the range accepted by the Epson SDK (1000..300000).
 */
export function setTimeout(timeout: number) {
  const value = Number.isFinite(timeout)
    ? Math.min(
        LIMITS.timeoutMaxMs,
        Math.max(LIMITS.timeoutMinMs, Math.floor(timeout)),
      )
    : 5000;
  if (value !== timeout && __DEV__) {
    console.warn(
      `[react-native-epson-epos] setTimeout(${timeout}) clamped to ${value}ms`,
    );
  }
  session.setUserTimeout(value);
}

export async function discoverPrinters(
  portType: PrinterPortType,
): Promise<Printer[]> {
  return run(() => session.discoverUnlocked(portType));
}

/** Whether the printer is connected, as tracked by this library. */
export function printerIsConnected(): boolean {
  return session.getSnapshot().connected;
}

export function printerIsSetup(): boolean {
  return session.getSnapshot().configured;
}

/**
 * Sends raw data (ESC/POS or printer command bytes) to the printer.
 * Connects first if needed.
 * @param data Array of integers between 0 and 255
 * @returns Promise<boolean> Resolves true if sent successfully
 */
export async function sendRawData(data: number[]): Promise<boolean> {
  await run(() => session.sendRawDataUnlocked(data));
  return true;
}

export async function openCashDrawer(): Promise<boolean> {
  await run(() => session.openCashDrawerUnlocked());
  return true;
}

/**
 * Opens the cash drawer using raw ESC/POS commands.
 * Sends initialization, dual pin pulse commands, and reset sequence.
 * @returns Promise<boolean> Resolves true if sent successfully
 */
export async function openCashDrawerRaw(): Promise<boolean> {
  const cashDrawerCommands = [
    // Initialize printer
    0x1b,
    0x40, // ESC @ - Initialize printer

    // Open cash drawer
    // Note: Different cash drawers might use different pins
    0x1b,
    0x70,
    0x00,
    0x19,
    0xfa, // ESC p 0 25 250 - Send pulse to pin 2
    0x1b,
    0x70,
    0x01,
    0x19,
    0xfa, // ESC p 1 25 250 - Send pulse to pin 5

    // Clear buffer and reset settings
    0x1b,
    0x40, // ESC @ - Reset printer
  ];

  return sendRawData(cashDrawerCommands);
}

interface SetupPrinterProps {
  target: string;
  seriesName?: PrinterSeriesName;
  language?: PrinterLanguage;
}

/**
 * Selects the printer used by the low-level API. Calling it again with the
 * same printer keeps the existing connection.
 */
export async function setupPrinter({
  target,
  seriesName,
  language,
}: SetupPrinterProps): Promise<boolean> {
  const series = isPrinterSeriesName(seriesName) ? seriesName : DEFAULT_SERIES;
  const lang = getPrinterLanguage(language ?? DEFAULT_LANGUAGE);
  await run(() =>
    session.setupUnlocked(target, getNativeSeriesValue(series), lang, series),
  );
  return true;
}

type BluetoothStatus =
  | "BLUETOOTH_SUCCESS"
  | "BLUETOOTH_ERROR_PARAM"
  | "BLUETOOTH_ERROR_CANCEL"
  | "BLUETOOTH_ERROR_FAILURE"
  | "BLUETOOTH_ERROR_UNSUPPORTED"
  | "BLUETOOTH_ERROR_ILLEGAL_DEVICE"
  | "BLUETOOTH_ERROR_ALREADY_CONNECT"
  | "BLUETOOTH_ERROR_UNKNOWN";

const getBluetoothMessage = (status: BluetoothStatus): string => {
  switch (status) {
    case "BLUETOOTH_ERROR_ALREADY_CONNECT":
      return "The function was executed successfully";
    case "BLUETOOTH_ERROR_CANCEL":
      return "Pairing connection was canceled.";
    case "BLUETOOTH_ERROR_FAILURE":
      return "An unknown error occurred.";
    case "BLUETOOTH_ERROR_ILLEGAL_DEVICE":
      return "An invalid device was selected.";
    case "BLUETOOTH_ERROR_PARAM":
      return "An invalid parameter was passed.";
    case "BLUETOOTH_ERROR_UNKNOWN":
      return "An unexpected error ocurred.";
    case "BLUETOOTH_SUCCESS":
      return "The function was executed successfully.";
    case "BLUETOOTH_ERROR_UNSUPPORTED":
    default:
      return "The function was executed on an unsupported OS.";
  }
};

interface BluetoothPrinterResponse {
  status: BluetoothStatus;
  reason: string;
}

interface PermissionsSettings {
  permission: Permission;
  title: string;
  message: string;
}

export async function pairingBluetoothPrinter(): Promise<BluetoothPrinterResponse> {
  if (Platform.OS === "ios") {
    const status: BluetoothStatus =
      await ReactNativeEpsonEposModule.pairingBluetoothPrinter();
    return { status, reason: getBluetoothMessage(status) };
  }

  // BLUETOOTH and BLUETOOTH_ADMIN are install-time permissions: only runtime
  // permissions can (and need to) be requested.
  // API Level 28 or lower: ACCESS_COARSE_LOCATION
  // API Level 29 or 30: ACCESS_FINE_LOCATION
  // API Level 31 or higher: BLUETOOTH_SCAN and BLUETOOTH_CONNECT
  const apiLevel = Number(Platform.Version);
  const title = "Bluetooth Permission";
  const message = "The app requires access to your Bluetooth for printing.";
  const permissionsSettings: PermissionsSettings[] = [];

  if (apiLevel <= 28) {
    permissionsSettings.push({
      permission: PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
      title,
      message,
    });
  } else if (apiLevel <= 30) {
    permissionsSettings.push({
      permission: PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      title,
      message,
    });
  } else {
    permissionsSettings.push(
      {
        permission: PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        title: "Bluetooth Scan Permission",
        message: "The app requires access to your Bluetooth for scanning.",
      },
      {
        permission: PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        title: "Bluetooth Connect Permission",
        message:
          "The app requires access to your Bluetooth for connecting to printers.",
      },
    );
  }

  for (const permissionSettings of permissionsSettings) {
    const status = await PermissionsAndroid.request(
      permissionSettings.permission,
      {
        title: permissionSettings.title,
        message: permissionSettings.message,
        buttonNegative: "Cancel",
        buttonPositive: "OK",
      },
    );
    if (status !== PermissionsAndroid.RESULTS.GRANTED) {
      throw new Error(
        `Bluetooth permission denied: please check your settings`,
      );
    }
  }

  // On Android, we always returns success if we have bluetooth permissions
  const status: BluetoothStatus = "BLUETOOTH_SUCCESS";
  return { status, reason: getBluetoothMessage(status) };
}

export async function setValueAsync(value: string) {
  return await ReactNativeEpsonEposModule.setValueAsync(value);
}

const emitter = ReactNativeEpsonEposModule;

export function addChangeListener(
  listener: (event: ChangeEventPayload) => void,
): EventSubscription {
  return emitter.addListener("onChange", listener);
}

export {
  ReactNativeEpsonEposView,
  ReactNativeEpsonEposViewProps,
  ChangeEventPayload,
};

// Low level APIs
export function addCut(): Promise<void> {
  return run(() => session.addCutUnlocked());
}

export function addFeedLine(line: number): Promise<void> {
  return run(() => session.addFeedLineUnlocked(line));
}

interface AddImageProps {
  base64: string;
  width: number;
  height: number;
}
export function addImage({
  base64,
  width,
  height,
}: AddImageProps): Promise<void> {
  return run(() => session.addImageUnlocked(base64, width, height));
}

export function addText(text: string): Promise<void> {
  return run(() => session.addTextUnlocked(text));
}

export function addTextAlign(
  textAlign: "left" | "right" | "center",
): Promise<void> {
  return run(() => session.addTextAlignUnlocked(textAlign));
}

export function addTextSize(width: number, height: number): Promise<void> {
  return run(() => session.addTextSizeUnlocked(width, height));
}

export function clearBuffer(): Promise<void> {
  return run(() => session.clearBufferUnlocked());
}

export function beginTransaction(): Promise<void> {
  return run(() => session.beginTransactionUnlocked());
}

export function endTransaction(): Promise<void> {
  return run(() => session.endTransactionUnlocked());
}

/** Sends the command buffer. Connects first if needed. */
export function sendData(): Promise<void> {
  return run(() => session.sendDataUnlocked());
}

/** Connects to the printer. Resolves immediately when already connected. */
export function connect(): Promise<void> {
  return run(() => session.connectUnlocked({ allowCleanupRetry: true }));
}

/** Disconnects, waiting for the current job to finish printing. */
export function disconnect(): Promise<void> {
  return run(() => session.disconnectUnlocked());
}
