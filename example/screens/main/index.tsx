import { useNavigation } from "@react-navigation/native";
import * as Updates from "expo-updates";
import { FC, useCallback, useEffect, useMemo, useState } from "react";
import * as React from "react";
import {
  Alert,
  Button,
  FlatList,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import * as EpsonSDK from "react-native-epson-epos";
import { SafeAreaView } from "react-native-safe-area-context";

import PrinterItem from "./components/printerItem";
import { Image } from "./image";

const { printerManager } = EpsonSDK;

const IDLE_DISCONNECT_MS = 30000;

interface LogLine {
  id: number;
  time: string;
  level: EpsonSDK.LogLevel;
  message: string;
}

let logId = 0;

const testPage = (withLogo: boolean): EpsonSDK.PrintCommand[] => [
  { type: "align", align: "center" },
  ...(withLogo
    ? [
        {
          type: "image" as const,
          base64: Image.base64,
          width: Image.width,
          height: Image.height,
        },
      ]
    : []),
  { type: "textSize", width: 2, height: 2 },
  { type: "text", text: "Epson ePOS SDK\n" },
  { type: "textSize", width: 1, height: 1 },
  { type: "text", text: `Test page ${new Date().toLocaleTimeString()}\n` },
  { type: "feed", lines: 2 },
  { type: "cut" },
];

/** Parses "27, 112, 0x00" or "[27 112 0]" into bytes. */
function parseBytes(value: string): number[] {
  return value
    .replace(/[[\]]/g, " ")
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map((token) => Number(token));
}

const STATUS_COLORS: Record<EpsonSDK.PrinterStatus, string> = {
  unconfigured: "#9E9E9E",
  disconnected: "#F44336",
  connecting: "#FF9800",
  connected: "#4CAF50",
  printing: "#9C27B0",
  recovering: "#FF5722",
  disconnecting: "#607D8B",
};

const MainScreen: FC = () => {
  const navigation = useNavigation();
  const [printers, setPrinters] = useState<EpsonSDK.Printer[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [state, setState] = useState(printerManager.getState());
  const [rawData, setRawData] = useState("27, 64");
  const [keepConnected, setKeepConnected] = useState(false);
  const [withLogo, setWithLogo] = useState(false);
  const [logs, setLogs] = useState<LogLine[]>([]);

  const log = useCallback(
    (level: EpsonSDK.LogLevel, message: string, data?: object) => {
      const line: LogLine = {
        id: ++logId,
        time: new Date().toLocaleTimeString(),
        level,
        message: data ? `${message} ${JSON.stringify(data)}` : message,
      };
      setLogs((previous) => [line, ...previous].slice(0, 100));
    },
    []
  );

  useEffect(() => {
    navigation.setOptions({ title: "Epson ePOS SDK" });
    printerManager.configure({ logger: log });
    return printerManager.subscribe(setState);
  }, [navigation, log]);

  useEffect(() => {
    printerManager.configure({
      idleDisconnectMs: keepConnected ? 0 : IDLE_DISCONNECT_MS,
    });
  }, [keepConnected]);

  const run = useCallback(
    async (label: string, task: () => Promise<unknown>) => {
      const startedAt = Date.now();
      try {
        const result = await task();
        log(
          "info",
          `✅ ${label} (${Date.now() - startedAt}ms)`,
          result as object
        );
      } catch (error) {
        const e = error as EpsonSDK.EpsonPrinterError;
        log("error", `❌ ${label}: ${e.code ?? ""} ${e.message}`);
        Alert.alert(label, `${e.code ?? "Error"}\n${e.message}`);
      }
    },
    [log]
  );

  const discover = useCallback(
    async (portType: EpsonSDK.PrinterPortType) => {
      setDiscovering(true);
      setPrinters([]);
      await run(`Discover ${portType}`, async () => {
        const found = await printerManager.discover(portType);
        setPrinters(found);
        return { found: found.length };
      });
      setDiscovering(false);
    },
    [run]
  );

  const selectPrinter = useCallback(
    (printer: EpsonSDK.Printer) => {
      if (!printer.target) return;
      const selected = state.printer?.target === printer.target;
      printerManager.setPrinter(
        selected
          ? null
          : {
              target: printer.target,
              ip: printer.ip,
              mac: printer.mac,
              name: printer.name,
            }
      );
    },
    [state.printer]
  );

  const printTestPage = () =>
    run("Print test page", () => printerManager.print(testPage(withLogo)));

  /** Fires 5 jobs at once: they must all print, in order, without errors. */
  const printBurst = () =>
    run("Burst x5", async () => {
      const results = await Promise.all(
        [1, 2, 3, 4, 5].map((n) =>
          printerManager.print([
            { type: "text", text: `Burst ticket ${n}/5\n` },
            { type: "feed", lines: 1 },
            { type: "cut" },
          ])
        )
      );
      return { attempts: results.map((r) => r.attempts) };
    });

  /** Same ticket through the low-level API that existing apps use. */
  const printLegacy = () =>
    run("Legacy API print", async () => {
      const printer = state.printer;
      if (!printer) throw new Error("Select a printer first");
      await EpsonSDK.setupPrinter({
        target: state.target ?? printer.target,
        seriesName: EpsonSDK.getPrinterSeriesByName(printer.name ?? ""),
        language: "LANG_EN",
      });
      await EpsonSDK.connect();
      await EpsonSDK.clearBuffer();
      await EpsonSDK.addTextAlign("center");
      await EpsonSDK.addText("Legacy low-level API\n");
      await EpsonSDK.addFeedLine(1);
      await EpsonSDK.addCut();
      await EpsonSDK.sendData();
    });

  const sendRaw = () =>
    run("Send raw data", () => printerManager.sendRawData(parseBytes(rawData)));

  const hasPrinter = !!state.printer;
  const busy = state.pendingJobs > 0;

  const header = useMemo(
    () => (
      <View style={styles.discoverRow}>
        {(["LAN", "BLUETOOTH", "USB"] as const).map((portType) => (
          <Button
            key={portType}
            disabled={discovering}
            title={discovering ? "…" : portType}
            onPress={() => discover(portType)}
          />
        ))}
      </View>
    ),
    [discover, discovering]
  );

  return (
    <SafeAreaView edges={["bottom", "left", "right"]} style={styles.container}>
      <FlatList
        style={styles.list}
        data={printers}
        keyExtractor={(printer, index) => `${index}-${printer.target}`}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <Text style={styles.empty}>
            {discovering ? "Discovering…" : "Tap LAN to discover printers"}
          </Text>
        }
        renderItem={({ item }) => (
          <PrinterItem
            printer={item}
            selected={state.printer?.target === item.target}
            onPress={() => selectPrinter(item)}
          />
        )}
      />

      <ScrollView
        style={styles.panel}
        contentContainerStyle={styles.panelContent}
      >
        <View style={styles.statusRow}>
          <View
            style={[
              styles.pill,
              { backgroundColor: STATUS_COLORS[state.status] },
            ]}
          >
            <Text style={styles.pillText}>{state.status}</Text>
          </View>
          <Text style={styles.small} numberOfLines={1}>
            {state.target ?? "no printer"} · queue {state.pendingJobs}
          </Text>
        </View>
        <Text style={styles.small}>
          ok {state.stats.jobsSucceeded} · failed {state.stats.jobsFailed} ·
          retries {state.stats.retries} · connects {state.stats.connects} · last
          connect {state.stats.lastConnectMs ?? "-"}ms · last job{" "}
          {state.stats.lastJobMs ?? "-"}ms
        </Text>
        {state.lastError && (
          <Text style={styles.error}>
            {state.lastError.code}: {state.lastError.message}
          </Text>
        )}

        <View style={styles.row}>
          <Button
            disabled={!hasPrinter}
            title="Connect"
            onPress={() => run("Connect", () => printerManager.connect())}
          />
          <Button
            disabled={!hasPrinter}
            title="Disconnect"
            onPress={() => run("Disconnect", () => printerManager.disconnect())}
          />
        </View>
        <View style={styles.row}>
          <Button
            disabled={!hasPrinter}
            title="Print test page"
            onPress={printTestPage}
          />
          <Button
            disabled={!hasPrinter}
            title="Burst x5"
            onPress={printBurst}
          />
        </View>
        <View style={styles.row}>
          <Button
            disabled={!hasPrinter}
            title="Open drawer"
            onPress={() =>
              run("Open cash drawer", () => printerManager.openCashDrawer())
            }
          />
          <Button
            disabled={!hasPrinter || busy}
            title="Legacy API print"
            onPress={printLegacy}
          />
        </View>
        <View style={styles.row}>
          <TextInput
            style={styles.input}
            value={rawData}
            onChangeText={setRawData}
            placeholder="Raw bytes, e.g. 27, 64"
            autoCapitalize="none"
          />
          <Button
            disabled={!hasPrinter || !rawData}
            title="Send raw"
            onPress={sendRaw}
          />
        </View>
        <View style={styles.row}>
          <Text>Keep connection open</Text>
          <Switch value={keepConnected} onValueChange={setKeepConnected} />
          <Text>Logo</Text>
          <Switch value={withLogo} onValueChange={setWithLogo} />
        </View>

        <OtaPanel />

        {logs.map((line) => (
          <Text
            key={line.id}
            style={[styles.log, line.level === "error" && styles.logError]}
          >
            {line.time} {line.message}
          </Text>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
};

/** Shows which JS bundle is running, to verify OTA updates. */
const OtaPanel: FC = () => {
  const [message, setMessage] = useState<string | null>(null);

  const checkForUpdate = async () => {
    try {
      setMessage("Checking…");
      const result = await Updates.checkForUpdateAsync();
      if (!result.isAvailable) {
        setMessage("Already up to date");
        return;
      }
      setMessage("Downloading…");
      await Updates.fetchUpdateAsync();
      await Updates.reloadAsync();
    } catch (error) {
      setMessage((error as Error).message);
    }
  };

  return (
    <View style={styles.ota}>
      <Text style={styles.small}>
        Bundle:{" "}
        {Updates.isEmbeddedLaunch
          ? "embedded"
          : Updates.updateId
            ? `OTA ${Updates.updateId}`
            : "development server"}
        {"\n"}Channel: {Updates.channel || "-"} · Runtime:{" "}
        {Updates.runtimeVersion ?? "-"}
        {Updates.createdAt
          ? `\nPublished: ${Updates.createdAt.toLocaleString()}`
          : ""}
      </Text>
      {Updates.isEnabled ? (
        <Button title="Check for OTA update" onPress={checkForUpdate} />
      ) : (
        <Text style={styles.small}>
          OTA updates are disabled in development builds.
        </Text>
      )}
      {message && <Text style={styles.small}>{message}</Text>}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fff" },
  list: { flexGrow: 0, maxHeight: "30%" },
  discoverRow: {
    flexDirection: "row",
    justifyContent: "space-evenly",
    padding: 8,
    backgroundColor: "orange",
  },
  empty: { padding: 12, color: "#666", textAlign: "center" },
  panel: { flex: 1, borderTopWidth: 1, borderColor: "#eee" },
  panelContent: { padding: 10, gap: 8 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  pill: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 12 },
  pillText: { color: "white", fontWeight: "600" },
  small: { fontSize: 12, color: "#333", flexShrink: 1 },
  error: { fontSize: 12, color: "#c62828" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderColor: "#999",
    borderRadius: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  ota: { padding: 8, backgroundColor: "#f5f5f5", borderRadius: 6, gap: 6 },
  log: { fontFamily: "Courier", fontSize: 11, color: "#333" },
  logError: { color: "#c62828" },
});

export default MainScreen;
