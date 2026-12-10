import { FC, useCallback, useEffect, useState } from "react";
import * as React from "react";
import {
  Alert,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import * as EpsonSDK from "react-native-epson-epos";

import ActivityLog, { LogLine } from "./components/activity-log";
import BurstPanel from "./components/burst-panel";
import OtaCard from "./components/ota-card";
import PrinterList from "./components/printer-list";
import { Image } from "./image";
import {
  Button,
  Card,
  formatDuration,
  Stat,
  StatusBadge,
  ToggleRow,
} from "../../components/ui";
import { colors, radius } from "../../theme";

const { printerManager } = EpsonSDK;

const IDLE_DISCONNECT_MS = 30000;
/** Two columns from this width (iPad portrait and up). */
const WIDE_LAYOUT_MIN_WIDTH = 768;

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

const MainScreen: FC = () => {
  const { width } = useWindowDimensions();
  const wide = width >= WIDE_LAYOUT_MIN_WIDTH;

  const [printers, setPrinters] = useState<EpsonSDK.Printer[]>([]);
  const [portType, setPortType] = useState<EpsonSDK.PrinterPortType>("LAN");
  const [discovering, setDiscovering] = useState(false);
  const [searched, setSearched] = useState(false);
  const [state, setState] = useState(printerManager.getState());
  const [rawData, setRawData] = useState("27, 64");
  const [keepConnected, setKeepConnected] = useState(true);
  const [withLogo, setWithLogo] = useState(true);
  const [activeAction, setActiveAction] = useState<string | null>(null);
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
    printerManager.configure({ logger: log });
    return printerManager.subscribe(setState);
  }, [log]);

  useEffect(() => {
    printerManager.configure({
      idleDisconnectMs: keepConnected ? 0 : IDLE_DISCONNECT_MS,
    });
  }, [keepConnected]);

  const run = useCallback(
    async (label: string, task: () => Promise<unknown>) => {
      const startedAt = Date.now();
      setActiveAction(label);
      try {
        const result = await task();
        log(
          "info",
          `${label} succeeded in ${Date.now() - startedAt} ms`,
          result as object
        );
      } catch (error) {
        const e = error as EpsonSDK.EpsonPrinterError;
        log("error", `${label} failed: ${e.code ?? ""} ${e.message}`);
        Alert.alert(`${label} failed`, `${e.code ?? "Error"}\n${e.message}`);
      } finally {
        setActiveAction(null);
      }
    },
    [log]
  );

  const discover = useCallback(async () => {
    setDiscovering(true);
    setPrinters([]);
    await run(`Search ${portType}`, async () => {
      const found = await printerManager.discover(portType);
      setPrinters(found);
      return { found: found.length };
    });
    setSearched(true);
    setDiscovering(false);
  }, [run, portType]);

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

  /** Points the low-level API (used by existing apps) at the selected printer. */
  const setupLegacy = useCallback(async () => {
    const printer = state.printer;
    if (!printer) throw new Error("Select a printer first");
    await EpsonSDK.setupPrinter({
      target: state.target ?? printer.target,
      seriesName: EpsonSDK.getPrinterSeriesByName(printer.name ?? ""),
      language: "LANG_EN",
    });
  }, [state.printer, state.target]);

  const actions = {
    testPage: () =>
      run("Test page", () => printerManager.print(testPage(withLogo))),
    connect: () => run("Connect", () => printerManager.connect()),
    disconnect: () => run("Disconnect", () => printerManager.disconnect()),
    drawer: () => run("Open drawer", () => printerManager.openCashDrawer()),
    raw: () =>
      run("Send raw", () => printerManager.sendRawData(parseBytes(rawData))),
    /** Same kind of ticket through the low-level API that existing apps use. */
    legacy: () =>
      run("Legacy print", async () => {
        await setupLegacy();
        await EpsonSDK.connect();
        await EpsonSDK.clearBuffer();
        await EpsonSDK.addTextAlign("center");
        await EpsonSDK.addText("Legacy low-level API\n");
        await EpsonSDK.addFeedLine(1);
        await EpsonSDK.addCut();
        await EpsonSDK.sendData();
      }),
  };

  const hasPrinter = !!state.printer;
  const busy = state.pendingJobs > 0;
  const { stats } = state;

  const printerCard = (
    <PrinterList
      printers={printers}
      portType={portType}
      onPortTypeChange={(value) => {
        setPortType(value);
        setPrinters([]);
        setSearched(false);
      }}
      discovering={discovering}
      searched={searched}
      selectedTarget={state.printer?.target}
      onSearch={discover}
      onSelect={selectPrinter}
    />
  );

  const settingsCard = (
    <Card title="Settings">
      <ToggleRow
        label="Keep connection open"
        description={
          keepConnected
            ? "Fastest printing. Best when only this device uses the printer."
            : `Disconnects after ${IDLE_DISCONNECT_MS / 1000} s idle, so other devices can print.`
        }
        value={keepConnected}
        onValueChange={setKeepConnected}
      />
      <View style={{ height: 1, backgroundColor: colors.separator }} />
      <ToggleRow
        label="Print logo"
        description="Adds an image to test pages and burst tickets."
        value={withLogo}
        onValueChange={setWithLogo}
      />
    </Card>
  );

  const statusCard = (
    <Card
      title={
        state.printer?.name || (hasPrinter ? "Printer" : "No printer selected")
      }
      subtitle={
        state.target ?? "Search for a printer and select it to start printing."
      }
      right={hasPrinter ? <StatusBadge status={state.status} /> : undefined}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Stat label="Printed" value={stats.jobsSucceeded} />
        <Stat
          label="Failed"
          value={stats.jobsFailed}
          tone={stats.jobsFailed ? colors.danger : undefined}
        />
        <Stat label="Retries" value={stats.retries} />
        <Stat label="Queue" value={state.pendingJobs} />
        <Stat label="Connect time" value={formatDuration(stats.lastConnectMs)} />
        <Stat label="Last job" value={formatDuration(stats.lastJobMs)} />
      </View>
      {state.lastError && (
        <View
          style={{
            backgroundColor: colors.dangerSoft,
            borderRadius: radius.control,
            borderCurve: "continuous",
            padding: 12,
          }}
        >
          <Text selectable style={{ fontSize: 13, color: colors.danger }}>
            {state.lastError.code}: {state.lastError.message}
          </Text>
        </View>
      )}
    </Card>
  );

  const actionsCard = (
    <Card title="Print">
      <Button
        title="Print test page"
        variant="primary"
        disabled={!hasPrinter}
        loading={activeAction === "Test page"}
        onPress={actions.testPage}
      />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {state.connected ? (
          <Button
            title="Disconnect"
            style={{ flexGrow: 1 }}
            loading={activeAction === "Disconnect"}
            onPress={actions.disconnect}
          />
        ) : (
          <Button
            title="Connect"
            style={{ flexGrow: 1 }}
            disabled={!hasPrinter}
            loading={activeAction === "Connect"}
            onPress={actions.connect}
          />
        )}
        <Button
          title="Legacy API print"
          style={{ flexGrow: 1 }}
          disabled={!hasPrinter || busy}
          loading={activeAction === "Legacy print"}
          onPress={actions.legacy}
        />
        <Button
          title="Open drawer"
          style={{ flexGrow: 1 }}
          disabled={!hasPrinter}
          loading={activeAction === "Open drawer"}
          onPress={actions.drawer}
        />
      </View>
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>
          Raw ESC/POS bytes
        </Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <TextInput
            accessibilityLabel="Raw ESC/POS bytes"
            value={rawData}
            onChangeText={setRawData}
            placeholder="e.g. 27, 64"
            placeholderTextColor={colors.tertiaryLabel}
            autoCapitalize="none"
            autoCorrect={false}
            style={{
              flex: 1,
              minHeight: 44,
              paddingHorizontal: 12,
              borderRadius: radius.control,
              borderCurve: "continuous",
              backgroundColor: colors.background,
              color: colors.label,
              fontSize: 15,
            }}
          />
          <Button
            title="Send"
            disabled={!hasPrinter || !rawData}
            loading={activeAction === "Send raw"}
            onPress={actions.raw}
          />
        </View>
      </View>
    </Card>
  );

  const burstCard = (
    <BurstPanel
      hasPrinter={hasPrinter}
      withLogo={withLogo}
      setupLegacy={setupLegacy}
      log={log}
    />
  );

  const logCard = <ActivityLog lines={logs} onClear={() => setLogs([])} />;

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{
        padding: 16,
        gap: 16,
        flexDirection: wide ? "row" : "column",
        alignItems: "flex-start",
      }}
    >
      {wide ? (
        <>
          <View style={{ flex: 2, gap: 16 }}>
            {printerCard}
            {settingsCard}
            <OtaCard />
          </View>
          <View style={{ flex: 3, gap: 16 }}>
            {statusCard}
            {actionsCard}
            {burstCard}
            {logCard}
          </View>
        </>
      ) : (
        <View style={{ alignSelf: "stretch", gap: 16 }}>
          {printerCard}
          {statusCard}
          {actionsCard}
          {burstCard}
          {settingsCard}
          {logCard}
          <OtaCard />
        </View>
      )}
    </ScrollView>
  );
};

export default MainScreen;
