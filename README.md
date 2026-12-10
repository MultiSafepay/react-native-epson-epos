# EPSON ePOS SDK for React Native

_An unofficial React Native library for printing on an EPSON TM printer with the <strong>Epson ePOS SDK for iOS</strong> and <strong>Epson ePOS SDK for Android</strong>_

This library supports the following Epson native drivers:

- Android: <strong>2.35.0</strong>
- iOS: <strong>2.35.0</strong>

# Installation

## Android

Add the following permissions to `android/app/src/main/AndroidManifest.xml`

### TCP

When using an application software that runs on Android 4.3.1 or lower, add permissions for the storage shown below.

```xml
<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE"/>
<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE"/>
```

### Wi-Fi

```xml
<uses-permission android:name="android.permission.INTERNET"/>
```

### Bluetooth

For API Level 28 or lower, specify "BLUETOOTH," "BLUETOOTH_ADMIN" and "ACCESS_COARSE_LOCATION."

```xml
<uses-permission android:name="android.permission.BLUETOOTH"/>
<uses-permission android:name="android.permission.BLUETOOTH_ADMIN"/>
<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION"/>
```

For API Level 29 to 30, specify "BLUETOOTH," "BLUETOOTH_ADMIN" and "ACCESS_FINE_LOCATION."

```xml
<uses-permission android:name="android.permission.BLUETOOTH"/>
<uses-permission android:name="android.permission.BLUETOOTH_ADMIN"/>
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION"/>
```

For API Level 31 or higher, specify "BLUETOOTH_SCAN" and "BLUETOOTH_CONNECT."
If the application does not acquire the physical location information, specify neverForLocation for android:usesPermissionFlags.
When acquiring physical location information, specify "ACCESS_FINE_LOCATION."

```xml
<uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation"/>
<uses-permission android:name="android.permission.BLUETOOTH_CONNECT"/>
```

## iOS

You need to add the following strings to your Info.plist to prevent app crashes or avoid rejections by Apple. Please, look at the example below.

```
"NSBluetoothAlwaysUsageDescription": "Allow $(PRODUCT_NAME) to access bluetooth. Required to print the receipt",
"NSLocalNetworkUsageDescription": "Allow $(PRODUCT_NAME) to access local network. Required to print the receipt",
"NSLocationWhenInUseUsageDescription": "Allow $(PRODUCT_NAME) to access local network. Required to print the receipt",
"NSBluetoothPeripheralUsageDescription": "Allow $(PRODUCT_NAME) to access bluetooth. Required to print the receipt",
"UISupportedExternalAccessoryProtocols": ["com.epson.escpos"],
```

# Usage

## Reliable printing (recommended)

`printerManager` handles the connection for you: it queues jobs, reuses the
connection, reconnects and retries when the printer drops, waits for the previous
ticket to finish printing, and finds the printer again by MAC address if its IP
changes.

```ts
import { printerManager, EpsonPrinterError } from "react-native-epson-epos";

// 1. Find printers (LAN is fastest for Ethernet printers)
const printers = await printerManager.discover("LAN");

// 2. Select one; pass ip/mac/name as returned by discovery. This is cheap: nothing
//    is sent until the first job. Persist it and set it again on app start.
printerManager.setPrinter(printers[0]);

// 3. Print. Concurrent calls are queued; each resolves when the printer accepted it.
try {
  await printerManager.print([
    { type: "align", align: "center" },
    { type: "textSize", width: 2, height: 2 },
    { type: "text", text: "Table 12\n" },
    { type: "textSize", width: 1, height: 1 },
    { type: "image", base64, width: 576, height: 200 },
    { type: "feed", lines: 2 },
    { type: "cut" },
  ]);
  await printerManager.openCashDrawer();
} catch (error) {
  // error.code: ERR_CONNECT_FAILED, ERR_TIMEOUT, ERR_IN_USE, ERR_INVALID_ARGUMENT, ...
  if (error instanceof EpsonPrinterError) console.warn(error.code, error.message);
}

// Optional: observe the status for your UI
const unsubscribe = printerManager.subscribe((state) => {
  console.log(state.status, state.stats, state.lastError?.code);
});
```

Options (`printerManager.configure({...})`):

| Option | Default | Description |
|---|---|---|
| `connectTimeoutMs` | `5000` | Timeout of each connect attempt |
| `maxAttempts` | `3` | Attempts per job (reconnects in between) |
| `retryDelayMs` | `300` | Base exponential backoff between attempts |
| `idleDisconnectMs` | `30000` | Closes the connection after this idle time so other terminals can use a shared printer. `0` keeps it open (fastest when a printer is used by a single terminal) |
| `retrySend` | `true` | Replay a job when sending it failed |
| `rediscover` | `true` | Look the printer up by MAC when it stops answering (IP changed) |
| `discoveryTimeoutMs` | `4000` | Discovery duration |
| `settleFactor` | `1` | Scales the wait for the previous ticket to finish printing (`0` disables) |
| `printSpeedMmPerSec` | `125` (100 for TM-P; impact printers wait 6x) | Print speed measured on your printer (see `docs/OTA_ROLLOUT.md`, scenario 4b); a higher value shortens that wait |
| `maxBatchJobs` | `5` | Tickets for the same printer queued while the previous one prints are sent together, up to this many. `1` disables it. A retried batch prints all its tickets again |
| `maxBatchPrintMs` | `6000` | Maximum estimated print time of one batched send |
| `logger` | – | `(level, message, data) => void` |

## Low-level API

The previous API (`setupPrinter`, `connect`, `clearBuffer`, `addText`, `sendData`,
`disconnect`, ...) is still available with the same signatures. Calls are serialized
with `printerManager`, connection state is tracked in JS, and inputs are validated.

# Reliability and known native issues

- [docs/OTA_ROLLOUT.md](docs/OTA_ROLLOUT.md): how this release reaches existing apps
  through EAS Update, and the test plan.
- [docs/NATIVE_ISSUES.md](docs/NATIVE_ISSUES.md): native problems that still need a
  binary release, and how the JS layer works around them meanwhile.

# Development

```sh
npm install
npm test        # unit tests, run against simulated iOS and Android native behaviour
npm run lint
cd example && npm install && npx expo run:android   # or run:ios
```
