import { desktopCloudBridge } from '../lib/cloud/desktopBridge.ts';

const bridge = desktopCloudBridge('https://cloud.example.test');
await bridge.store.write('fixture-device-token');
if (await bridge.store.read() !== 'fixture-device-token') throw Error('IPC_STORE_ROUNDTRIP_FAILED');
await bridge.openBrowser('https://accounts.example.test/login');
await bridge.store.delete();
if (await bridge.store.read() !== null) throw Error('IPC_STORE_DELETE_FAILED');
process.disconnect();
