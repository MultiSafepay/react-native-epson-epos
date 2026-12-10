import { FC } from "react";
import * as React from "react";
import { Text, View } from "react-native";
import * as EpsonSDK from "react-native-epson-epos";

import { Button, Card } from "../../../components/ui";
import { colors, fonts } from "../../../theme";

export interface LogLine {
  id: number;
  time: string;
  level: EpsonSDK.LogLevel;
  message: string;
}

const LEVEL_COLORS: Record<EpsonSDK.LogLevel, string> = {
  debug: colors.secondaryLabel,
  info: colors.label,
  warn: colors.warning,
  error: colors.danger,
};

const VISIBLE_LINES = 40;

const ActivityLog: FC<{ lines: LogLine[]; onClear: () => void }> = ({
  lines,
  onClear,
}) => (
  <Card
    title="Activity"
    subtitle="Printer events, newest first"
    right={
      <Button
        title="Clear"
        variant="plain"
        disabled={!lines.length}
        onPress={onClear}
      />
    }
  >
    {lines.length ? (
      <View style={{ gap: 6 }}>
        {lines.slice(0, VISIBLE_LINES).map((line) => (
          <View key={line.id} style={{ flexDirection: "row", gap: 10 }}>
            <Text
              style={{
                fontFamily: fonts.mono,
                fontSize: 12,
                color: colors.tertiaryLabel,
              }}
            >
              {line.time}
            </Text>
            <Text
              selectable
              style={{
                flex: 1,
                fontFamily: fonts.mono,
                fontSize: 12,
                color: LEVEL_COLORS[line.level],
              }}
            >
              {line.message}
            </Text>
          </View>
        ))}
      </View>
    ) : (
      <Text style={{ fontSize: 14, color: colors.secondaryLabel }}>
        Nothing yet. Actions and printer events will appear here.
      </Text>
    )}
  </Card>
);

export default ActivityLog;
