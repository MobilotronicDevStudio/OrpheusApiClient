import { ipcMain, BrowserWindow } from 'electron';
import { MainProcessHttpExecutor } from '../api/mainProcessHttpExecutor';
import { ResolvedApiRequest } from '../../shared/types/resolvedApiRequest';
import { ApiResponse } from '../../shared/api/apiRequestRunner';
import { ApiCollection } from '../../shared/models/api/apiCollection';
import { ApiEnvironment } from '../../shared/models/api/apiEnvironment';
import { IpcChannel } from '../../shared/types/ipc';
import { runCollection } from '../api/collectionRunner';
import type { ScriptExecutor } from '../../shared/scripting/scriptContext';
import type { CollectionRunOptions } from '../../shared/types/collectionRunTypes';
import type { OAuth2Tokens } from '../api/oauth2Tokens';
import { WindowSignIn } from '../api/oauth2SignInWindow';
import type { ResolvedOAuth2Config } from '../../shared/api/oauth2';
import type { OAuth2Token } from '../../shared/authentication/authCommon';
import type { OAuth2AuthConfig } from '../../shared/authentication/authConfig';
import { CachingOAuth2Provider, oauthConfigKey } from '../../shared/api/cachingOAuth2Provider';
import { ErrorCommon } from '../../shared/common/errorCommon';
import { exploreSuite } from '../api/invariantExplorer';
import type { ExplorationOptions } from '../../shared/types/explorationTypes';

/** Sends requests, runs collections and explores suites for the renderer. */
export class ApiHandlers {
  //#region private
  private readonly scripts: ScriptExecutor;
  private readonly tokens: OAuth2Tokens;
  private readonly executor = new MainProcessHttpExecutor();
  /** The explorations under way, by run id, so the renderer can stop one. */
  private readonly explorations = new Map<string, AbortController>();

  /**
   * The environment a run uses, from the copy the renderer sent: its
   * variables and which of them are secret.
   */
  private static restoreEnvironment(data: any): ApiEnvironment {
    const environment = new ApiEnvironment(data.Id, data.Name);
    for (const [key, value] of Object.entries(data.Variables?.items ?? {})) environment.Variables.set(key, value);
    if (Array.isArray(data.Secrets)) environment.Secrets = data.Secrets;
    environment.AllowExploration = data.AllowExploration === true;
    return environment;
  }

  /** OAuth tokens the way a single send gets them, signing in over the sending window. */
  private oauthFor(window: BrowserWindow | null, onToken?: (config: OAuth2AuthConfig, token: OAuth2Token) => void): CachingOAuth2Provider {
    const signIn = new WindowSignIn(window ?? undefined);
    return new CachingOAuth2Provider((config, previous) => this.tokens.obtain(config, previous, signIn), onToken);
  }

  /** Sends progress to the window, while it is still open. */
  private static sendProgress(window: BrowserWindow | null, channel: IpcChannel, progress: unknown): void {
    if (window && !window.isDestroyed()) window.webContents.send(channel, progress);
  }

  private registerRequests(): void {
    // The executor turns every failure into a response, so this never rejects.
    ipcMain.handle(IpcChannel.EXECUTE_API_REQUEST, async (_event, resolved: ResolvedApiRequest): Promise<ApiResponse> =>
      this.executor.execute(resolved),
    );

    ipcMain.handle(IpcChannel.CANCEL_API_REQUEST, async (_event, requestId: string): Promise<boolean> => {
      if (!requestId) return false;
      return this.executor.cancel(requestId);
    });

    /**
     * Runs an OAuth 2.0 grant on behalf of the renderer.
     *
     * The renderer sends an already-resolved configuration (no `{{variables}}`
     * left) plus any cached token, and gets back either a fresh token or a
     * message explaining why the grant failed. Failures are returned rather than
     * thrown so a rejected sign-in surfaces as a request error instead of an
     * unhandled IPC rejection.
     */
    ipcMain.handle(
      IpcChannel.OAUTH2_REQUEST_TOKEN,
      async (event, config: ResolvedOAuth2Config, previous?: OAuth2Token) => {
        try {
          const parent = BrowserWindow.fromWebContents(event.sender) ?? undefined;
          const token = await this.tokens.obtain(config, previous, new WindowSignIn(parent));
          return { success: true, token };
        } catch (error) {
          return {
            success: false,
            error: ErrorCommon.messageOf(error, 'OAuth 2.0 token request failed.'),
          };
        }
      },
    );
  }

  private registerRuns(): void {
    ipcMain.handle(
      IpcChannel.RUN_COLLECTION,
      async (event, collectionData: any, environmentData: any | null, options: CollectionRunOptions) => {
        const collection = ApiCollection.fromJSON(JSON.stringify(collectionData));
        const environment = environmentData ? ApiHandlers.restoreEnvironment(environmentData) : undefined;
        const senderWindow = BrowserWindow.fromWebContents(event.sender);

        // New tokens go back with the result, since the run works on a copy.
        const obtainedTokens = new Map<string, OAuth2Token>();
        const oauth = this.oauthFor(senderWindow, (config, token) => obtainedTokens.set(oauthConfigKey(config), token));

        // Each run gets its own executor, closed with its connections when the run ends.
        const requests = new MainProcessHttpExecutor();
        const result = await runCollection(collection, environment, options, { requests, scripts: this.scripts, oauth },
          progress => ApiHandlers.sendProgress(senderWindow, IpcChannel.COLLECTION_RUN_PROGRESS, progress),
        ).finally(() => requests.destroy());
        if (obtainedTokens.size) {
          result.oauthTokens = [...obtainedTokens].map(([configKey, token]) => ({ configKey, token }));
        }
        return result;
      },
    );
  }

  /**
   * Explores a suite. The environment's own flag decides whether it may be
   * explored: the override is the command line's alone, so it is never taken
   * from the renderer.
   */
  private registerExplorations(): void {
    ipcMain.handle(
      IpcChannel.EXPLORE_SUITE,
      async (event, collectionData: any, environmentData: any | null, options: ExplorationOptions) => {
        const collection = ApiCollection.fromJSON(JSON.stringify(collectionData));
        const environment = environmentData ? ApiHandlers.restoreEnvironment(environmentData) : undefined;
        const senderWindow = BrowserWindow.fromWebContents(event.sender);

        const controller = new AbortController();
        const runId = typeof options?.runId === 'string' ? options.runId : undefined;
        if (runId) this.explorations.get(runId)?.abort();
        if (runId) this.explorations.set(runId, controller);
        const stopWithWindow = () => controller.abort();
        senderWindow?.once('closed', stopWithWindow);

        const requests = new MainProcessHttpExecutor();
        try {
          return await exploreSuite(
            collection,
            environment,
            { ...options, overrideEnvironment: false },
            { requests, scripts: this.scripts, oauth: this.oauthFor(senderWindow) },
            progress => ApiHandlers.sendProgress(senderWindow, IpcChannel.EXPLORE_PROGRESS, progress),
            controller.signal,
          );
        } finally {
          requests.destroy();
          senderWindow?.off('closed', stopWithWindow);
          if (runId && this.explorations.get(runId) === controller) this.explorations.delete(runId);
        }
      },
    );

    ipcMain.handle(IpcChannel.STOP_EXPLORATION, async (_event, runId: string): Promise<boolean> => {
      const controller = typeof runId === 'string' ? this.explorations.get(runId) : undefined;
      if (!controller) return false;
      controller.abort();
      return true;
    });
  }
  //#endregion

  //#region constructor
  constructor(scripts: ScriptExecutor, tokens: OAuth2Tokens) {
    this.scripts = scripts;
    this.tokens = tokens;
  }
  //#endregion

  //#region public
  public register(): void {
    this.registerRequests();
    this.registerRuns();
    this.registerExplorations();
  }
  //#endregion
}
