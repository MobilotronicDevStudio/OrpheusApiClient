/**
 * The main process: creates the app's services once, hands each IPC host the
 * ones it routes to, and opens the window.
 */
import { app, BrowserWindow, nativeTheme } from 'electron';
import { homedir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { MAIN_DIST } from './constant';
import { MainWindow } from './window';
import { Appearance } from './appearance';
import { DataFolder } from './storage/dataFolder';
import { DataFile } from './storage/dataFile';
import { ScriptHost } from './scripting/scriptHost';
import { OAuth2Tokens } from './api/oauth2Tokens';
import { SafeStorageCipher } from './assistant/safeStorageCipher';
import { KeyStore } from './assistant/keyStore';
import { KnownOrigins } from './assistant/knownOrigins';
import { EndpointToken } from './assistant/endpointToken';
import { WindowStateBridge } from './assistant/bridge';
import { AppAssistantServers } from './assistant';
import { AssistantService } from './assistant/assistantService';
import { AssistantProviders } from './assistant/providers';
import { CommandLineInstaller } from './commandLine/commandLineInstaller';
import { PosixUserPath, WindowsUserPath } from './commandLine/userPath';
import { AppHandlers } from './ipc/appHandlers';
import { FileDialogs } from './ipc/fileDialogs';
import { FileHandlers } from './ipc/fileHandlers';
import { ApiHandlers } from './ipc/apiHandlers';
import { AssistantHandlers } from './ipc/assistantHandlers';
import { ScriptHandlers } from './ipc/scriptHandlers';
import { CommandLineHandlers } from './ipc/commandLineHandlers';

/** Owner-only permissions, for files that hold secrets. */
const PRIVATE_FILE = 0o600;

const userData = app.getPath('userData');
const data = new DataFolder(path.join(userData, 'data'));
const appearance = new Appearance(new DataFile(data, 'appearance.json'), nativeTheme);
const mainWindow = new MainWindow(appearance);
const dialogs = new FileDialogs(new DataFile(data, 'last-folder.json'));
// The script worker is bundled next to the main entry.
const scripts = new ScriptHost(() => new Worker(path.join(MAIN_DIST, 'scriptWorker.js')));

const cipher = new SafeStorageCipher();
const bridge = new WindowStateBridge(mainWindow);
const keys = new KeyStore(cipher, new DataFile(data, 'assistant-keys.json', PRIVATE_FILE));
const assistant = new AssistantService({
  settings: new DataFile(data, 'assistant-settings.json'),
  keys,
  servers: new AppAssistantServers(bridge, scripts),
  token: new EndpointToken(cipher, new DataFile(data, 'assistant-endpoint.json', PRIVATE_FILE)),
  // CLI backends run in empty folders of Orpheus's own, kept between turns so conversations resume.
  providers: new AssistantProviders(keys, {
    cliWorkRoot: path.join(userData, 'assistant-cli'),
    // Bundled next to the main entry, and run by the app's own executable as plain Node.
    mcpBridge: { executable: process.execPath, script: path.join(MAIN_DIST, 'mcpBridgeMain.js') },
  }),
});

const commandLine = new CommandLineInstaller(
  {
    platform: process.platform,
    execPath: process.execPath,
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    env: process.env,
    home: homedir(),
  },
  process.platform === 'win32' ? new WindowsUserPath() : new PosixUserPath(process.env),
);

new AppHandlers(mainWindow).register();
new FileHandlers(data, dialogs).register();
new ApiHandlers(scripts, new OAuth2Tokens()).register();
new AssistantHandlers(assistant, new KnownOrigins(new DataFile(data, 'assistant-known-origins.json')), bridge).register();
new ScriptHandlers(scripts).register();
new CommandLineHandlers(commandLine, dialogs).register();

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) mainWindow.open();
});

app.whenReady().then(() => {
  appearance.apply();
  mainWindow.open();
  // Secure storage, which the assistant's keys and token need, is only available from here.
  assistant.start().catch(error => console.error('Assistant services failed to start:', error));
  // Repairs an installed command whose app has moved. Never installs one.
  commandLine.refresh().catch(error => console.error('Updating the orpheus command failed:', error));
});

app.on('before-quit', () => {
  mainWindow.beginQuit();
  void assistant.stop();
});
