# Native issues (not fixed in this release)

This release ships **JavaScript-only** fixes so they can be delivered to existing apps
with an OTA update. The native code (`android/`, `ios/`) is unchanged on purpose.

These are the native problems found while investigating slow connections and dropped
connections. Each entry says how the JS layer works around it today and what the native
fix should be in a future binary release.

Line numbers refer to v0.13.0 (Epson ePOS SDK 2.35.0).

## How native calls are executed

All Expo `AsyncFunction`s of **every Expo module in the app** run on one shared serial
queue (`expo.modules.AsyncFunctionQueue`: a `HandlerThread` on Android and a serial
`DispatchQueue` on iOS; see `expo-modules-core`). Each blocking Epson call (a connect
that waits for its timeout, a disconnect that waits for printing to finish) therefore
blocks every other Expo module in the app, and one call that never returns blocks all
of them for good.

## Priority 1: affects reliability directly

### N1. Android `disconnect()` can loop forever
`android/.../EpsonManager.kt:459-476`. The loop only exits on success. On any
`Epos2Exception` other than `ERR_PROCESSING` (for example `ERR_ILLEGAL` when there is no
connection), it retries at once with no delay and never stops. This blocks the shared
Expo queue (see above) and uses a full CPU core. Epson's own sample breaks out of the
loop on any other error.

- **JS workaround:** native `disconnect` is never called on Android unless JS knows a
  connection is open, and every native call has a JS timeout
  (`ERR_NATIVE_TIMEOUT`).
- **Native fix:** break out on errors other than `ERR_PROCESSING`, cap total wait time,
  and run printer work on a dedicated queue/dispatcher (see N9).

### N2. Print completion is never reported (`onPtrReceive` is only logged)
`EpsonManager.kt:507`, `EpsonManager.swift:533`. `sendData` returns once the job is
queued. The print result (paper out, cover open, offline, success) arrives later in
`onPtrReceive`, and the native code drops it. Because of this:
- JS cannot tell whether a job actually printed.
- The next `sendData` sent while the printer is still printing fails with `ERR_PROCESSING`,
  and the native error path then clears the buffer and disconnects (N4).
- **JS workaround:** the library estimates how long each job takes to print (paper
  length divided by a conservative print speed, see `src/printTime.ts`) and waits
  that long before the next send or disconnect. `printerManager` sends tickets queued
  meanwhile together, so a burst waits once per batch instead of once per ticket. If
  `ERR_PROCESSING` still happens, the job is retried with backoff.
- **Native fix:** keep the `sendData` promise open until `onPtrReceive` fires, and
  resolve or reject it with the `code` and `PrinterStatusInfo` (add a timeout).
  Optionally emit a JS event with the status.

### N3. Wrong connection state (`printerIsConnected`)
- iOS `disconnect` sets `isConnected = true` when it succeeds (`EpsonManager.swift:436`).
- On both platforms, `sendData`, `sendRawData` and `openCashDrawer` disconnect when they
  fail but never set `isConnected = false` (`EpsonManager.kt:386,399`,
  `EpsonManager.swift:393,455,476`).
- Nothing listens for connection events (`setConnectionEventListener` /
  `Epos2ConnectionDelegate`), so a dropped link is never noticed.

Apps that trust `printerIsConnected()` skip `connect()`, the send fails, and the app
stays stuck until the printer is set up again.
- **JS workaround:** connection state is tracked in JS and `printerIsConnected()`
  returns that value.
- **Native fix:** set the flag correctly on every path, register the connection
  listener/delegate (`EVENT_RECONNECTING`, `EVENT_RECONNECT`, `EVENT_DISCONNECT`), and
  forward those events to JS.

### N4. A failed send tears down the connection
`EpsonManager.kt:384-388,397-400`, `EpsonManager.swift:390-395,452-457,473-478`. Any
send error, including a transient `ERR_PROCESSING`, clears the buffer and calls
`disconnect()`. While the printer is still printing, that `disconnect()` fails too, so
the connection is left half-open. The next `connect()` then fails with `ERR_ILLEGAL`.
This matches the reported "loses the connection after a few prints, then reconnects
slowly".
- **JS workaround:** `ERR_ILLEGAL` from `connect` is treated as "already connected".
  On iOS, where the Epson code is lost, a fast connect failure triggers a cleanup and
  one retry. Jobs are rebuilt and replayed.
- **Native fix:** do not disconnect on `ERR_PROCESSING`. Return the Epson error code on
  iOS as well.

### N5. `setupPrinter` leaks the previous connection
`EpsonManager.kt:261-279`, `EpsonManager.swift:191-206`. The old `Printer` is
dropped without calling `disconnect()`, so its socket stays open until the object is
garbage-collected. The printer can stay busy (`ERR_IN_USE`, slow connects) for this
terminal and for other terminals.
- **JS workaround:** re-selecting the same printer is a no-op, and switching printers
  disconnects first (probing the connection when its state is unknown).
- **Native fix:** call `disconnect()` (with the `ERR_PROCESSING` wait) before releasing
  the old object. Also disconnect in the module's `OnDestroy`, because a JS reload
  (for example, applying an OTA update) re-creates the module and leaks the
  connection the same way.

### N6. Discovery keeps running after `discoverPrinters` resolves
`EpsonManager.kt:227-258`, `EpsonManager.swift:145-186`. The promise resolves after
`timeout` ms, but `Discovery.stop()` only runs at the start of the *next* discovery.
Scanning (UDP broadcast and, with `ALL`, Bluetooth) continues in the background
indefinitely. Bluetooth scanning shares the radio with 2.4 GHz Wi-Fi and is known to
slow down network traffic on Android tablets.
- **JS workaround:** none possible. The example app and `printerManager.discover()`
  default to `LAN` to avoid Bluetooth scanning. Apps should not discover before every
  print.
- **Native fix:** call `Discovery.stop()` when the timeout fires.

### N7. Android: `scope.cancel()` cancels nothing, and results are not thread-safe
`EpsonManager.kt:227-258`. `results` is a plain `ArrayList` that the discovery
callback thread writes to while the caller reads it. iOS has the same race on
`printerList` (`EpsonManager.swift:173-183,528`).
- **Native fix:** stop discovery (N6), then copy the results under a lock.

## Priority 2: crashes and robustness (security hardening)

| # | Issue | Location | JS mitigation |
|---|---|---|---|
| N8 | iOS crashes (Swift trap) when a raw byte is outside 0..255 | `ReactNativeEpsonEposModule.swift:160` | `sendRawData` validates bytes |
| N8b | Android silently truncates raw bytes outside 0..255 | `ReactNativeEpsonEposModule.kt:202` | same |
| N9 | Blocking Epson calls run on the shared Expo queue (see top) | all `AsyncFunction`s | every native call has a JS timeout |
| N10 | iOS force-unwraps the port type and crashes on an unknown value | `ReactNativeEpsonEposModule.swift:58` | port type validated |
| N11 | Android `addImage` rejects and then still calls `addImage` with a `null` bitmap (double settle / NPE) | `ReactNativeEpsonEposModule.kt:129-133` | base64 and size validated; data URIs stripped |
| N12 | Image size is unbounded (very large bitmaps can exhaust memory) | `addImage` on both platforms | width capped at 4096 dots, height at 65535 |
| N13 | iOS `usbAddress` crashes (`NSRange`) for targets shorter than 4 characters | `EpsonManager.swift:538-548` | none (input comes from discovery); validate natively |
| N14 | iOS `connect`/`disconnect`/`send*` drop the Epson result code, so JS cannot tell timeouts from "already connected" | `EpsonManager.swift` | timing heuristic (N4) |
| N15 | iOS maps `SERIES_TS_100` to `EPOS2_TM_L100`; iOS `getConstants()` returns Swift enum values that do not convert to numbers | `EpsonManager.swift:50` | JS uses its own verified series tables |
| N16 | Android `connect` sleeps 500 ms on `ERR_PROCESSING` and then rejects anyway | `EpsonManager.kt:435-438` | none needed |
| N17 | Android reads `BuildConfig.DEBUG`, which AGP 9 (Expo SDK 58+) no longer generates for libraries: the build fails with `Unresolved reference 'BuildConfig'` | `EpsonManager.kt:514` | app-side config plugin `example/plugins/withEpsonAndroidBuildConfig.js`; natively, set `buildFeatures { buildConfig true }` in `android/build.gradle` or drop the check |

## Fixed in JS (no native change needed)

- **Wrong printer model sent to the SDK.** `setupPrinter` sent the *index* of a
  TypeScript enum instead of the Epson constant, so most printers were configured as a
  different model (a TM-T20 as a TM-T70, a TM-T88 as a TM-T90KP, a TM-m50 as a
  TM-T88VII on iOS). The values also differ between iOS and Android. `src/constants.ts`
  now has per-platform tables checked against the shipped SDK binaries.
- `getPrinterSeriesByName` picked the first partial match instead of the longest one
  (a TM-m30III was detected as a TM-m30, a TM-L100 as a TS-100).
- On Android API 29-30, `pairingBluetoothPrinter` requested `BLUETOOTH_CONNECT`, a
  permission that only exists from API 31. The request was denied every time, so
  Bluetooth pairing always failed on those versions.
- Discovery de-duplication merged every printer with an empty MAC address (Bluetooth
  and USB) into a single entry.

## Suggested native release (v1.0)

1. Run printer work on a dedicated queue (`.runOnQueue` on iOS, a dedicated
   coroutine dispatcher on Android) so a stuck printer never blocks other modules (N9).
2. Fix the disconnect loop (N1), the connection flags and events (N3), and don't
   disconnect on `ERR_PROCESSING` (N4).
3. Resolve `sendData` from `onPtrReceive` and report printer status (N2).
4. Disconnect before re-setup and on module destroy (N5); stop discovery on timeout (N6, N7).
5. Return Epson error codes consistently on iOS (N14), and validate inputs natively (N8-N13).
6. Build on Expo SDK 58+ without an app config plugin (N17).

Once these ship, the JS heuristics (settle wait, iOS fast-failure retry) can be switched
off for apps on the new binary.
