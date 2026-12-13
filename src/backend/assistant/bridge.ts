/**
 * Main-process end of the assistant's state bridge.
 *
 * Requests go to the main window's renderer, which answers from its live
 * state; see `shared/assistant/stateBridgeProtocol.ts` for the protocol.
 */
import { ipcMain } from 'electron';
import { IpcChannel } from '../../shared/types/ipc';
import { StateBridgeClient } from '../../shared/assistant/stateBridgeClient';
import type { BridgeResponseMessage } from '../../shared/assistant/stateBridgeProtocol';
import type { MainWindow } from '../window';

export class WindowStateBridge extends StateBridgeClient {
    //#region constructor
    constructor(window: MainWindow) {
        super(message => {
            if (!window.isOpen) throw new Error('The assistant needs the Orpheus window to be open.');
            window.send(IpcChannel.ASSISTANT_BRIDGE_REQUEST, message);
        });
    }
    //#endregion

    //#region public
    /** Starts taking the renderer's answers. */
    public listen(): void {
        ipcMain.on(IpcChannel.ASSISTANT_BRIDGE_RESPONSE, (_event, message: BridgeResponseMessage) => this.handleResponse(message));
    }
    //#endregion
}
