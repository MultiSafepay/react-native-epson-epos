import { createNativeStackNavigator } from "@react-navigation/native-stack";

import MainScreen from "../screens/main";
import { colors } from "../theme";

export type RootStackParamList = {
  Main: undefined;
};

const RootStack = createNativeStackNavigator();
const RootNavigator = () => {
  return (
    <RootStack.Navigator
      screenOptions={{
        headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.background },
        headerTitleStyle: { color: colors.label },
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <RootStack.Screen
        name="Main"
        component={MainScreen}
        options={{ title: "Epson ePOS demo" }}
      />
    </RootStack.Navigator>
  );
};
export default RootNavigator;
