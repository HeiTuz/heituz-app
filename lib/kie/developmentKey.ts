import { connectionCheckEnabled, developmentKeyPath, loadDevelopmentKey, saveDevelopmentKey, validDevelopmentKey } from '../providerKeys/developmentKey.js';

// The KIE lane's names for the shared development-key functions (lib/providerKeys/developmentKey.ts).
export { validDevelopmentKey };

export function kieConnectionCheckEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return connectionCheckEnabled('kie', env);
}
export function kieDevelopmentKeyPath(home?: string): string {
  return developmentKeyPath('kie', home);
}
export function saveKieDevelopmentKey(key: string, home?: string): Promise<void> {
  return saveDevelopmentKey('kie', key, home);
}
export function loadKieDevelopmentKey(options: Parameters<typeof loadDevelopmentKey>[1]): Promise<string | undefined> {
  return loadDevelopmentKey('kie', options);
}
