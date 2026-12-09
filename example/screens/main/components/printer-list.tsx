import { FC } from "react";
import * as React from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import * as EpsonSDK from "react-native-epson-epos";

import { Button, Card, Segmented } from "../../../components/ui";
import { colors, radius } from "../../../theme";

const PORTS = [
  { label: "LAN", value: "LAN" },
  { label: "Bluetooth", value: "BLUETOOTH" },
  { label: "USB", value: "USB" },
] as const;

interface Props {
  printers: EpsonSDK.Printer[];
  portType: EpsonSDK.PrinterPortType;
  onPortTypeChange: (portType: EpsonSDK.PrinterPortType) => void;
  discovering: boolean;
  searched: boolean;
  selectedTarget: string | undefined;
  onSearch: () => void;
  onSelect: (printer: EpsonSDK.Printer) => void;
}

const PrinterRow: FC<{
  printer: EpsonSDK.Printer;
  selected: boolean;
  onPress: () => void;
}> = ({ printer, selected, onPress }) => (
  <Pressable
    accessibilityRole="button"
    accessibilityState={{ selected }}
    accessibilityHint={selected ? "Deselects this printer" : "Selects this printer"}
    onPress={onPress}
    style={({ pressed }) => ({
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      padding: 12,
      borderRadius: radius.control,
      borderCurve: "continuous",
      borderWidth: 1.5,
      borderColor: selected ? colors.accent : colors.separator,
      backgroundColor: selected ? colors.accentSoft : colors.card,
      opacity: pressed ? 0.7 : 1,
    })}
  >
    <View style={{ flex: 1, gap: 2 }}>
      <Text
        numberOfLines={1}
        style={{ fontSize: 15, fontWeight: "600", color: colors.label }}
      >
        {printer.name || "Unknown printer"}
      </Text>
      <Text selectable numberOfLines={1} style={{ fontSize: 13, color: colors.secondaryLabel }}>
        {printer.target}
        {printer.mac ? `  ·  ${printer.mac}` : ""}
      </Text>
    </View>
    <View
      style={{
        width: 22,
        height: 22,
        borderRadius: 11,
        borderWidth: selected ? 0 : 1.5,
        borderColor: colors.tertiaryLabel,
        backgroundColor: selected ? colors.accent : "transparent",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {selected && (
        <Text style={{ color: "#FFFFFF", fontSize: 13, fontWeight: "700" }}>
          ✓
        </Text>
      )}
    </View>
  </Pressable>
);

const PrinterList: FC<Props> = ({
  printers,
  portType,
  onPortTypeChange,
  discovering,
  searched,
  selectedTarget,
  onSearch,
  onSelect,
}) => (
  <Card title="Printers" subtitle="Find a printer and tap it to select it">
    <Segmented
      options={PORTS}
      value={portType}
      onChange={onPortTypeChange}
      disabled={discovering}
    />
    <Button
      title={discovering ? "Searching…" : `Search ${PORTS.find((p) => p.value === portType)?.label}`}
      variant="primary"
      loading={discovering}
      onPress={onSearch}
    />
    {printers.length > 0 ? (
      <View style={{ gap: 8 }}>
        {printers.map((printer, index) => (
          <PrinterRow
            key={`${index}-${printer.target}`}
            printer={printer}
            selected={!!printer.target && printer.target === selectedTarget}
            onPress={() => onSelect(printer)}
          />
        ))}
      </View>
    ) : (
      <View style={{ alignItems: "center", gap: 6, paddingVertical: 16 }}>
        {discovering ? (
          <ActivityIndicator color={colors.secondaryLabel} />
        ) : null}
        <Text style={{ fontSize: 14, color: colors.secondaryLabel, textAlign: "center" }}>
          {discovering
            ? "Looking for printers…"
            : searched
              ? "No printers found. Check that the printer is on and on the same network."
              : "No printers yet. Search to discover printers nearby."}
        </Text>
      </View>
    )}
  </Card>
);

export default PrinterList;
