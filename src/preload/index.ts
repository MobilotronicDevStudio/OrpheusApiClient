import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

interface OrpheusIpcBridge {
  send(channel: string, ...args: any[]): void;
  on(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void): () => void;
  off(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void): void;
  invoke(channel: string, ...args: any[]): Promise<unknown>;
}

interface VersionInfoBridge {
  node(): string;
  chrome(): string;
  electron(): string;
}

interface OrpheusBridge {
  ipc: OrpheusIpcBridge;
  versionInfo: VersionInfoBridge;
}

const orpheusBridge: OrpheusBridge = {
  ipc: {
    send(channel: string, ...args: any[]) {
      ipcRenderer.send(channel, ...args);
    },
    on(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void) {
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.off(channel, listener);
    },
    off(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void) {
      ipcRenderer.off(channel, listener);
    },
    invoke(channel: string, ...args: any[]) {
      return ipcRenderer.invoke(channel, ...args);
    },
  },
  versionInfo: {
    node: () => process.versions.node,
    chrome: () => process.versions.chrome,
    electron: () => process.versions.electron,
  },
};

contextBridge.exposeInMainWorld('orpheus', orpheusBridge);
