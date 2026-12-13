import { ipcMain, app } from 'electron';
import { IpcChannel } from '../../shared/types/ipc';
import type { MainWindow } from '../window';

/** The app's own channels: its version, the system, and closing the window. */
export class AppHandlers {
  //#region private
  private readonly window: MainWindow;
  //#endregion

  //#region constructor
  constructor(window: MainWindow) {
    this.window = window;
  }
  //#endregion

  //#region public
  public register(): void {
    ipcMain.handle(IpcChannel.GET_APP_VERSION, () => app.getVersion());

    // The renderer answers the close request the main window raises. The first
    // reply also disarms the "renderer is unresponsive" fallback.
    ipcMain.handle(IpcChannel.CONFIRM_APP_CLOSE, (_event, shouldClose: boolean) => {
      this.window.resolveClose(shouldClose);
    });

    ipcMain.handle(IpcChannel.GET_SYSTEM_INFO, () => ({
      platform: process.platform,
      arch: process.arch,
      version: process.version,
    }));
  }
  //#endregion
}
