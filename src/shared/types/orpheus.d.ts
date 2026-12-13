import type { IpcRendererEvent } from 'electron';

export interface OrpheusAPI {
  ipc: {
    send(channel: string, ...args: any[]): void;
    on(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void): () => void;
    off(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void): void;
    invoke(channel: string, ...args: any[]): Promise<any>;
  };
  versionInfo: {
    node: () => string;
    chrome: () => string;
    electron: () => string;
  };
}
declare global {
  interface Window {
    orpheus: OrpheusAPI;
  }
}

export {};
