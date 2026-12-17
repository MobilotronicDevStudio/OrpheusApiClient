import { BrowserWindow, Menu, app, session } from 'electron';
import path from 'node:path';
import { VITE_DEV_SERVER_URL, RENDERER_DIST, VITE_PUBLIC, PRELOAD_DIST } from './constant';
import { IpcChannel } from '../shared/types/ipc';
import type { Appearance, AppTheme } from './appearance';

/** How long to wait for the renderer's close verdict before giving up on it. */
const CLOSE_CONFIRM_TIMEOUT_MS = 5_000;

/**
 * The app's one window: creates it with its menu, and hands a close over to
 * the renderer, which is the only side that knows whether any tab has
 * unsaved edits.
 */
export class MainWindow {
  //#region private
  private readonly appearance: Appearance;
  private window: BrowserWindow | null = null;

  /**
   * Set once the renderer has confirmed there is no unsaved work (or that the
   * user chose to discard it), which lets the next close attempt through.
   */
  private closeConfirmed = false;

  private closeFallbackTimer: NodeJS.Timeout | undefined;

  /** Set while the app is quitting, as asking the renderer first interrupts that. */
  private quitting = false;

  private static themeItem(appearance: Appearance, label: string, theme: AppTheme): Electron.MenuItemConstructorOptions {
    return {
      label,
      type: 'radio',
      checked: appearance.theme === theme,
      click: () => appearance.set(theme),
    };
  }

  /**
   * The menus a Mac expects first. Without the Edit menu, its copy and paste
   * shortcuts do nothing.
   */
  private static leadingMenus(): Electron.MenuItemConstructorOptions[] {
    if (process.platform === 'darwin') return [{ role: 'appMenu' }, { role: 'editMenu' }];
    return [
      {
        label: 'File',
        submenu: [
          {
            label: 'Exit',
            accelerator: 'Alt+F4',
            click: () => {
              app.quit();
            }
          }
        ]
      },
    ];
  }

  private menu(): Electron.MenuItemConstructorOptions[] {
    return [
      ...MainWindow.leadingMenus(),
      {
        label: 'View',
        submenu: [
          {
            label: 'Toggle Developer Tools',
            accelerator: 'F12',
            click: () => {
              this.window?.webContents.toggleDevTools();
            }
          },
          {
            label: 'Reload',
            accelerator: 'Ctrl+R',
            click: () => {
              this.window?.webContents.reload();
            }
          }
        ]
      },
      {
        label: 'Settings',
        submenu: [
          {
            label: 'Theme',
            submenu: [
              MainWindow.themeItem(this.appearance, 'Light', 'light'),
              MainWindow.themeItem(this.appearance, 'Dark', 'dark'),
              MainWindow.themeItem(this.appearance, 'System', 'system'),
            ]
          },
          {
            label: 'Language',
            submenu: [
              {
                label: 'English',
                type: 'radio',
                checked: true,
                click: () => {
                  this.window?.webContents.send(IpcChannel.CHANGE_LOCALE, 'en');
                }
              },
              {
                label: 'Ελληνικά',
                type: 'radio',
                click: () => {
                  this.window?.webContents.send(IpcChannel.CHANGE_LOCALE, 'el');
                }
              }
            ]
          }
        ]
      }
    ];
  }

  /**
   * Applies a Content-Security-Policy to the packaged app.
   *
   * Skipped in development because Vite's dev server relies on inline scripts
   * and a websocket back to itself for hot reload.
   *
   * `script-src` allows `'wasm-unsafe-eval'` so the script sandbox can compile
   * its QuickJS engine. That permits WebAssembly only; JavaScript `eval` and
   * `new Function` stay blocked.
   *
   * `style-src` allows inline styles because Naive UI injects them at runtime,
   * and `img-src data:` is needed for the response viewer's image preview,
   * which renders base64 bodies as data URLs.
   */
  private static applyContentSecurityPolicy(): void {
    if (VITE_DEV_SERVER_URL) return;

    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; " +
            "script-src 'self' 'wasm-unsafe-eval'; " +
            "style-src 'self' 'unsafe-inline'; " +
            "img-src 'self' data: blob:; " +
            "font-src 'self' data:; " +
            "connect-src 'self'",
          ],
        },
      });
    });
  }

  /**
   * Shows the window once it has something to draw. On Wayland, Electron may
   * never emit `ready-to-show` for a hidden window (electron/electron#48859),
   * so on Linux a loaded page is enough.
   */
  private static showWhenReady(window: BrowserWindow): void {
    const show = () => {
      if (!window.isDestroyed() && !window.isVisible()) window.show();
    };
    window.once('ready-to-show', show);
    if (process.platform === 'linux') window.webContents.once('did-finish-load', show);
  }

  private onClose(event: Electron.Event): void {
    if (this.closeConfirmed) return;
    event.preventDefault();
    this.send(IpcChannel.REQUEST_APP_CLOSE);

    // A renderer that never answers (crashed, or still booting) must not leave
    // an unclosable window behind; it cannot report unsaved work either way.
    if (this.closeFallbackTimer) clearTimeout(this.closeFallbackTimer);
    this.closeFallbackTimer = setTimeout(() => {
      if (!this.closeConfirmed && this.isOpen) this.resolveClose(true);
    }, CLOSE_CONFIRM_TIMEOUT_MS);
  }
  //#endregion

  //#region constructor
  constructor(appearance: Appearance) {
    this.appearance = appearance;
  }
  //#endregion

  //#region public
  public get isOpen(): boolean {
    return !!this.window && !this.window.isDestroyed();
  }

  public open(): void {
    MainWindow.applyContentSecurityPolicy();

    const window = new BrowserWindow({
      width: 1200,
      height: 800,
      minWidth: 980,
      minHeight: 630,
      show: false,
      backgroundColor: this.appearance.windowBackground,
      icon: path.join(VITE_PUBLIC, 'icons', process.platform === 'win32' ? 'orpheus-app.ico' : 'orpheus-app.png'),
      webPreferences: {
        preload: path.join(PRELOAD_DIST, 'index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    this.window = window;

    Menu.setApplicationMenu(Menu.buildFromTemplate(this.menu()));
    MainWindow.showWhenReady(window);

    if (VITE_DEV_SERVER_URL) {
      window.loadURL(VITE_DEV_SERVER_URL);
    } else {
      window.loadFile(path.join(RENDERER_DIST, 'index.html'));
    }

    window.on('close', event => this.onClose(event));
    window.on('closed', () => {
      this.window = null;
      this.closeConfirmed = false;
    });
  }

  /** Call when the app starts to quit, so it carries on once the renderer agrees. */
  public beginQuit(): void {
    this.quitting = true;
  }

  /**
   * Records the renderer's verdict on a pending close.
   *
   * The first reply, whatever it says, proves the renderer is alive and
   * disarms the fallback timer, so a user deliberating over an "unsaved changes"
   * prompt never has the window yanked out from under them.
   */
  public resolveClose(shouldClose: boolean): void {
    if (this.closeFallbackTimer) {
      clearTimeout(this.closeFallbackTimer);
      this.closeFallbackTimer = undefined;
    }
    if (!shouldClose) {
      this.quitting = false;
      return;
    }
    this.closeConfirmed = true;
    // On a Mac, closing the window alone would leave the app running.
    if (this.quitting) app.quit();
    else this.window?.close();
  }

  /** Sends to the renderer. Throws when the window isn't open. */
  public send(channel: IpcChannel, ...args: unknown[]): void {
    if (!this.window || this.window.isDestroyed()) throw new Error('The Orpheus window is not open.');
    this.window.webContents.send(channel, ...args);
  }
  //#endregion
}
