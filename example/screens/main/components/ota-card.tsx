import * as Updates from "expo-updates";
import { FC, useState } from "react";
import * as React from "react";
import { Text } from "react-native";

import { Button, Card, KeyValue } from "../../../components/ui";
import { colors } from "../../../theme";

/** Shows which JS bundle is running, to verify OTA updates. */
const OtaCard: FC = () => {
  const [message, setMessage] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const checkForUpdate = async () => {
    setChecking(true);
    try {
      setMessage(null);
      const result = await Updates.checkForUpdateAsync();
      if (!result.isAvailable) {
        setMessage("You are on the latest update.");
        return;
      }
      setMessage("Downloading the update…");
      await Updates.fetchUpdateAsync();
      await Updates.reloadAsync();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const bundle = Updates.isEmbeddedLaunch
    ? "Embedded in the app"
    : Updates.updateId
      ? `OTA update ${Updates.updateId}`
      : "Development server";

  return (
    <Card title="App" subtitle="Which JavaScript bundle is running">
      <KeyValue label="Bundle" value={bundle} />
      <KeyValue label="Channel" value={Updates.channel || "–"} />
      <KeyValue label="Runtime" value={Updates.runtimeVersion ?? "–"} />
      {Updates.createdAt && (
        <KeyValue label="Published" value={Updates.createdAt.toLocaleString()} />
      )}
      {Updates.isEnabled && !__DEV__ ? (
        <Button title="Check for update" loading={checking} onPress={checkForUpdate} />
      ) : (
        <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>
          Update checks are available in release builds.
        </Text>
      )}
      {message && (
        <Text selectable style={{ fontSize: 13, color: colors.secondaryLabel }}>
          {message}
        </Text>
      )}
    </Card>
  );
};

export default OtaCard;
