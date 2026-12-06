import { File, Paths } from 'expo-file-system';

type Settings = {
  hideBalance: boolean;
};

const defaults: Settings = { hideBalance: false };
const settingsFile = () => new File(Paths.document, 'preview-settings.json');

export function readSettings(): Settings {
  try {
    const file = settingsFile();
    if (!file.exists) return defaults;

    const value: unknown = JSON.parse(file.textSync());
    if (value === null || typeof value !== 'object') return defaults;

    return {
      hideBalance: 'hideBalance' in value && value.hideBalance === true,
    };
  } catch {
    return defaults;
  }
}

export function writeSettings(settings: Settings): void {
  settingsFile().writeSync(JSON.stringify(settings));
}
