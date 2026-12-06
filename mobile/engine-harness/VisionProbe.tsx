import { useEffect, useState } from "react";
import { File, Paths } from "expo-file-system";
import { Button, Text } from "react-native";
import { NitroModules, type HybridObject } from "react-native-nitro-modules";

interface VisionDetector extends HybridObject<{ ios: "c++"; android: "c++" }> {
  runFixtures(): Promise<number>;
}

export function VisionProbe() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  useEffect(() => {
    const request = new File(Paths.cache, "retouch-d1", "run-on-launch.json");
    if (request.exists && request.textSync() === '"detect"') {
      request.delete();
      void run();
    }
  }, []);
  async function run() {
    setBusy(true);
    try {
      const count = await NitroModules.createHybridObject<VisionDetector>("VisionDetector").runFixtures();
      setStatus(`검출 완료 · ${count}장`);
    } catch (error) {
      console.log("[vision-probe]", String(error));
      setStatus(String(error));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <Button title={busy ? "검출 중" : "G3 검출 실행"} disabled={busy} onPress={run} />
    <Text style={{ color: "white", textAlign: "center" }}>{status}</Text>
  </>;
}
