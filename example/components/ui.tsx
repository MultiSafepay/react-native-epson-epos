import { FC, ReactNode } from "react";
import * as React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleProp,
  Switch,
  Text,
  View,
  ViewStyle,
} from "react-native";
import { PrinterStatus } from "react-native-epson-epos";

import { cardShadow, colors, radius } from "../theme";

export const Card: FC<{
  title?: string;
  subtitle?: string;
  right?: ReactNode;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}> = ({ title, subtitle, right, children, style }) => (
  <View
    style={[
      {
        backgroundColor: colors.card,
        borderRadius: radius.card,
        borderCurve: "continuous",
        padding: 16,
        gap: 14,
        boxShadow: cardShadow,
      },
      style,
    ]}
  >
    {(title || right) && (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ flex: 1, gap: 2 }}>
          {title && (
            <Text style={{ fontSize: 17, fontWeight: "600", color: colors.label }}>
              {title}
            </Text>
          )}
          {subtitle && (
            <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>
              {subtitle}
            </Text>
          )}
        </View>
        {right}
      </View>
    )}
    {children}
  </View>
);

type ButtonVariant = "primary" | "secondary" | "destructive" | "plain";

const BUTTON_COLORS: Record<
  ButtonVariant,
  { background: string; text: string }
> = {
  primary: { background: colors.accent, text: "#FFFFFF" },
  secondary: { background: colors.fill, text: colors.accent },
  destructive: { background: colors.dangerSoft, text: colors.danger },
  plain: { background: "transparent", text: colors.accent },
};

export const Button: FC<{
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
}> = ({ title, onPress, variant = "secondary", disabled, loading, style }) => {
  const palette = BUTTON_COLORS[variant];
  const inactive = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        {
          minHeight: variant === "plain" ? 32 : 44,
          paddingHorizontal: variant === "plain" ? 4 : 16,
          borderRadius: radius.control,
          borderCurve: "continuous",
          backgroundColor: palette.background,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 8,
          opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
        },
        style,
      ]}
    >
      {loading && <ActivityIndicator size="small" color={palette.text} />}
      <Text
        numberOfLines={1}
        style={{ color: palette.text, fontSize: 15, fontWeight: "600" }}
      >
        {title}
      </Text>
    </Pressable>
  );
};

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  disabled,
}: {
  options: readonly { label: string; value: T }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        backgroundColor: colors.fill,
        borderRadius: 10,
        borderCurve: "continuous",
        padding: 2,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={String(option.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => onChange(option.value)}
            style={{
              flex: 1,
              minHeight: 34,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 8,
              borderCurve: "continuous",
              backgroundColor: selected ? colors.card : "transparent",
              boxShadow: selected ? "0 1px 2px rgba(0, 0, 0, 0.12)" : undefined,
            }}
          >
            <Text
              style={{
                fontSize: 14,
                fontWeight: selected ? "600" : "500",
                color: colors.label,
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export const ToggleRow: FC<{
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
}> = ({ label, description, value, onValueChange }) => (
  <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={{ fontSize: 15, color: colors.label }}>{label}</Text>
      {description && (
        <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>
          {description}
        </Text>
      )}
    </View>
    <Switch
      accessibilityLabel={label}
      value={value}
      onValueChange={onValueChange}
      trackColor={{ true: colors.success }}
    />
  </View>
);

/** "780 ms", "3.1 s" or "–". */
export const formatDuration = (ms: number | null | undefined) =>
  ms === null || ms === undefined
    ? "–"
    : ms < 1000
      ? `${Math.round(ms)} ms`
      : `${(ms / 1000).toFixed(1)} s`;

export const Stat: FC<{ label: string; value: string | number; tone?: string }> = ({
  label,
  value,
  tone,
}) => (
  <View
    style={{
      flexGrow: 1,
      flexBasis: 90,
      backgroundColor: colors.background,
      borderRadius: radius.control,
      borderCurve: "continuous",
      paddingVertical: 10,
      paddingHorizontal: 12,
      gap: 2,
    }}
  >
    <Text style={{ fontSize: 12, color: colors.secondaryLabel }}>{label}</Text>
    <Text
      selectable
      numberOfLines={1}
      adjustsFontSizeToFit
      style={{
        fontSize: 20,
        fontWeight: "600",
        color: tone ?? colors.label,
        fontVariant: ["tabular-nums"],
      }}
    >
      {value}
    </Text>
  </View>
);

export const KeyValue: FC<{ label: string; value: string }> = ({ label, value }) => (
  <View style={{ flexDirection: "row", gap: 12 }}>
    <Text style={{ fontSize: 14, color: colors.secondaryLabel, width: 80 }}>
      {label}
    </Text>
    <Text selectable style={{ flex: 1, fontSize: 14, color: colors.label }}>
      {value}
    </Text>
  </View>
);

export const STATUS_STYLE: Record<PrinterStatus, { label: string; color: string }> =
  {
    unconfigured: { label: "No printer", color: colors.gray },
    disconnected: { label: "Disconnected", color: colors.gray },
    connecting: { label: "Connecting", color: colors.warning },
    connected: { label: "Connected", color: colors.success },
    printing: { label: "Printing", color: colors.purple },
    recovering: { label: "Recovering", color: colors.warning },
    disconnecting: { label: "Disconnecting", color: colors.gray },
  };

export const StatusBadge: FC<{ status: PrinterStatus }> = ({ status }) => {
  const { label, color } = STATUS_STYLE[status];
  return (
    <View
      accessibilityLabel={`Printer status: ${label}`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        backgroundColor: `${color}1F`,
      }}
    >
      <View
        style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }}
      />
      <Text style={{ fontSize: 13, fontWeight: "600", color }}>{label}</Text>
    </View>
  );
};

export const ProgressBar: FC<{ value: number; color?: string }> = ({
  value,
  color = colors.accent,
}) => (
  <View
    accessibilityRole="progressbar"
    accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100) }}
    style={{
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.fill,
      overflow: "hidden",
    }}
  >
    <View
      style={{
        width: `${Math.max(0, Math.min(1, value)) * 100}%`,
        height: "100%",
        borderRadius: 4,
        backgroundColor: color,
      }}
    />
  </View>
);
