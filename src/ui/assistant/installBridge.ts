import { IpcChannel } from '@shared/types/ipc'
import { RendererStateBridge, type BridgeActions, type BridgeStateSource } from '@shared/assistant/rendererStateBridge'
import type { BridgeRequestMessage } from '@shared/assistant/stateBridgeProtocol'

/**
 * Starts answering bridge requests. `source` is read at request time, so it
 * always sees the current state. Returns a function that stops listening.
 */
export function installAssistantBridge(source: BridgeStateSource, actions: BridgeActions): () => void {
  const bridge = new RendererStateBridge(source, actions)

  return window.orpheus.ipc.on(IpcChannel.ASSISTANT_BRIDGE_REQUEST, async (_event, message: BridgeRequestMessage) => {
    const response = await bridge.handle(message)
    window.orpheus.ipc.send(IpcChannel.ASSISTANT_BRIDGE_RESPONSE, response)
  })
}
