
import type { ScriptJobResult } from '../scripting/scriptContext';

export enum IpcChannel {
  // System/App channels
  MAIN_PROCESS_MESSAGE = 'main-process-message',
  CHANGE_LOCALE = 'change-locale',
  GET_APP_VERSION = 'get-app-version',
  GET_SYSTEM_INFO = 'get-system-info',
  /** Main → renderer: the window wants to close; check for unsaved work. */
  REQUEST_APP_CLOSE = 'app:request-close',
  /** Renderer → main: the user confirmed (or declined) closing. */
  CONFIRM_APP_CLOSE = 'app:confirm-close',
  
  // File channels
  SAVE_COLLECTION_FILE = 'save-collection-file',
  LOAD_COLLECTION_FILE = 'load-collection-file',
  SAVE_COLLECTION_TO_DISK = 'save-collection-to-disk',
  REMOVE_COLLECTION_FROM_DISK = 'remove-collection-from-disk',
  SAVE_COLLECTIONS_INDEX = 'save-collections-index',
  LOAD_COLLECTIONS_INDEX = 'load-collections-index',
  LOAD_COLLECTION_BY_PATH = 'load-collection-by-path',
  CHOOSE_SAVE_PATH = 'choose-save-path',
  GET_COLLECTIONS_INDEX = 'get-collections-index',
  LOAD_COLLECTION_FROM_PATH = 'load-collection-from-path',
  SAVE_JSON_FILE = 'save-json-file',
  LOAD_JSON_FILE = 'load-json-file',
  GET_ENVIRONMENTS_INDEX = 'get-environments-index',
  SAVE_ENVIRONMENTS_INDEX = 'save-environments-index',
  LOAD_ENVIRONMENT_FROM_PATH = 'load-environment-from-path',
  SAVE_ENVIRONMENT_TO_DISK = 'save-environment-to-disk',
  REMOVE_ENVIRONMENT_FROM_DISK = 'remove-environment-from-disk',

  // Application-wide variable store
  LOAD_GLOBALS = 'load-globals',
  SAVE_GLOBALS = 'save-globals',

  // Cookie jar
  LOAD_COOKIES = 'load-cookies',
  SAVE_COOKIES = 'save-cookies',

  /** Open tabs restored on the next launch. */
  LOAD_SESSION = 'load-session',
  SAVE_SESSION = 'save-session',

  OPEN_DATA_FILE = 'open-data-file',
  EXPORT_RUN_REPORT = 'export-run-report',

  // Import/export channels
  OPEN_IMPORT_FILE = 'open-import-file',
  EXPORT_COLLECTION_FILE = 'export-collection-file',
  SAVE_RESPONSE_BODY = 'save-response-body',

  // API channels
  EXECUTE_API_REQUEST = 'api:execute-request',
  CANCEL_API_REQUEST = 'api:cancel-request',
  OAUTH2_REQUEST_TOKEN = 'api:oauth2-token',

  // Collection runner channels
  RUN_COLLECTION = 'api:run-collection',

  // Script channels
  RUN_SCRIPT_JOB = 'scripts:run-job',
  COLLECTION_RUN_PROGRESS = 'api:collection-run-progress',

  // Invariant exploration channels
  EXPLORE_SUITE = 'api:explore-suite',
  /** Main → renderer: how far an exploration has got. */
  EXPLORE_PROGRESS = 'api:explore-progress',
  /** Stops the exploration with the given run id. */
  STOP_EXPLORATION = 'api:stop-exploration',

  // Assistant state bridge (see shared/assistant/stateBridgeProtocol.ts)
  /** Main → renderer: a state request from the assistant's MCP server. */
  ASSISTANT_BRIDGE_REQUEST = 'assistant:bridge-request',
  /** Renderer → main: the answer to a bridge request. */
  ASSISTANT_BRIDGE_RESPONSE = 'assistant:bridge-response',

  // Assistant chat (see backend/assistant/chatSession.ts)
  /** Sends a user message; resolves when the turn ends. */
  ASSISTANT_SEND = 'assistant:send',
  ASSISTANT_STOP = 'assistant:stop',
  ASSISTANT_RESET = 'assistant:reset',
  /** Main → renderer: a streamed event of the turn in progress. */
  ASSISTANT_EVENT = 'assistant:event',
  ASSISTANT_GET_SETTINGS = 'assistant:get-settings',
  ASSISTANT_SAVE_SETTINGS = 'assistant:save-settings',
  ASSISTANT_LIST_MODELS = 'assistant:list-models',
  /** Key status for every keyed provider: never the keys. */
  ASSISTANT_KEY_STATUS = 'assistant:key-status',
  /** Renderer → main, once: encrypts and stores a key. */
  ASSISTANT_SAVE_KEY = 'assistant:save-key',
  ASSISTANT_REMOVE_KEY = 'assistant:remove-key',
  ASSISTANT_EXTERNAL_STATUS = 'assistant:external-status',
  /** Whether each provider is set up: key saved, CLI installed and signed in, Ollama running. */
  ASSISTANT_PROVIDER_STATUS = 'assistant:provider-status',
  /** Opens a terminal running a CLI's sign-in or update, for the user to finish there. */
  ASSISTANT_CLI_TERMINAL = 'assistant:cli-terminal',
  /** The WSL distributions a CLI can run in; none outside Windows. */
  ASSISTANT_WSL_DISTRIBUTIONS = 'assistant:wsl-distributions',
  /** Replaces the endpoint's access token; registered clients must be updated. */
  ASSISTANT_EXTERNAL_REGENERATE = 'assistant:external-regenerate',
  /** Origins the egress guard lets assistant-influenced requests reach. */
  ASSISTANT_KNOWN_ORIGINS = 'assistant:known-origins',
  /** Records origins the user sent to, or approved; returns the full list. */
  ASSISTANT_ADD_KNOWN_ORIGINS = 'assistant:add-known-origins',

  // The orpheus command and the agent guide (see backend/ipc/commandLineHandlers.ts)
  COMMAND_LINE_STATUS = 'command-line:status',
  /** Puts the orpheus command on the PATH. */
  COMMAND_LINE_INSTALL = 'command-line:install',
  COMMAND_LINE_REMOVE = 'command-line:remove',
  /** Asks for a project folder, then writes the agent guide into the files named. */
  COMMAND_LINE_WRITE_GUIDE = 'command-line:write-guide',
}

import type { CollectionRunResult, CollectionRunProgress } from './collectionRunTypes';
import type { ExplorationProgress, ExplorationResult } from './explorationTypes';

export interface IpcPayloads {
  [IpcChannel.MAIN_PROCESS_MESSAGE]: string;
  [IpcChannel.CHANGE_LOCALE]: string;
  [IpcChannel.GET_APP_VERSION]: string;
  [IpcChannel.GET_SYSTEM_INFO]: SystemInfo;
  [IpcChannel.SAVE_COLLECTION_FILE]: string | null; // Returns file path or null
  [IpcChannel.LOAD_COLLECTION_FILE]: string | null; // Returns JSON string or null
  [IpcChannel.SAVE_COLLECTION_TO_DISK]: string | null; // Returns file path where collection was saved, or null on failure
  [IpcChannel.SAVE_RESPONSE_BODY]: string | null; // Returns file path where the response body was saved, or null if cancelled/failed
  [IpcChannel.REMOVE_COLLECTION_FROM_DISK]: boolean; // Returns true on success
  [IpcChannel.SAVE_COLLECTIONS_INDEX]: boolean; // Returns true on success
  [IpcChannel.LOAD_COLLECTIONS_INDEX]: string | null; // Returns JSON string of index or null
  [IpcChannel.LOAD_COLLECTION_BY_PATH]: string | null; // Returns JSON string of collection or null
  [IpcChannel.EXECUTE_API_REQUEST]: any; // ApiResponse
  [IpcChannel.CANCEL_API_REQUEST]: boolean; // True when a matching in-flight request was aborted
  [IpcChannel.RUN_SCRIPT_JOB]: ScriptJobResult;
  [IpcChannel.OAUTH2_REQUEST_TOKEN]: { success: boolean; token?: any; error?: string };
  [IpcChannel.LOAD_GLOBALS]: string | null; // JSON string of the globals store, or null when never saved
  [IpcChannel.SAVE_GLOBALS]: boolean;
  [IpcChannel.LOAD_COOKIES]: string | null; // JSON string of the cookie jar, or null when never saved
  [IpcChannel.SAVE_COOKIES]: boolean;
  [IpcChannel.LOAD_SESSION]: string | null; // JSON string of the restored tab session, or null on first launch
  [IpcChannel.SAVE_SESSION]: boolean;
  [IpcChannel.OPEN_DATA_FILE]: { content: string; extension: string } | null;
  [IpcChannel.EXPORT_RUN_REPORT]: string | null; // Saved file path, or null when cancelled
  [IpcChannel.RUN_COLLECTION]: CollectionRunResult;
  [IpcChannel.COLLECTION_RUN_PROGRESS]: CollectionRunProgress;
  [IpcChannel.EXPLORE_SUITE]: ExplorationResult;
  [IpcChannel.EXPLORE_PROGRESS]: ExplorationProgress;
  [IpcChannel.STOP_EXPLORATION]: boolean;
}

export interface SystemInfo {
  platform: NodeJS.Platform;
  arch: string;
  version: string;
}
