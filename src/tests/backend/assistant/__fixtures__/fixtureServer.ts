/**
 * The assistant's real MCP server over the real bridge protocol, backed by the
 * planted-secrets workspace and fake runs. For agent-loop and live-model tests.
 */
import { createAssistantMcpServer, type ApprovalMode } from '@/backend/assistant/assistantMcpServer'
import { StateBridgeClient } from '@shared/assistant/stateBridgeClient'
import type { BodyStore } from '@shared/assistant/responseShaper'
import { RendererStateBridge, type BridgeActions } from '@shared/assistant/rendererStateBridge'
import { workspace } from '../../../shared/assistant/__fixtures__/workspace'
import type { ApiResponse } from '@shared/api/apiRequestRunner'
import type { ApiRequest } from '@shared/models/api/apiRequest'
import { requestUid } from '@shared/assistant/requestIdentity'
import type { ActionOutcome, ChangeProposal, CreateOutcome, CreateProposal, DeleteProposal, MoveProposal, PlanProposal, SuiteProposal, VariablesProposal } from '@shared/assistant/stateBridgeProtocol'
import type { BridgeStateSource } from '@shared/assistant/rendererStateBridge'
import { applyPatch } from '@shared/assistant/requestPatch'
import { ApiRequest as ApiRequestClass } from '@shared/models/api/apiRequest'
import { ApiCollectionFolder, type ApiCollection } from '@shared/models/api/apiCollection'
import { DefinitionProposals } from '@/ui/workspace/definitionProposals'
import { testScripts } from '../../../setup/testScripts'

/**
 * Applies a script change the way the app does: into the named version
 * (created, unselected, when new) or the selected one.
 */
export function applyProposal(proposal: ChangeProposal, request: ApiRequest): void {
  applyPatch(request, proposal.patch)
  request.AssistantEdited = true
}

/** Adds a proposed request or folder the way the app does, and says where it went. */
export function applyCreation(proposal: CreateProposal, collection: ApiCollection): CreateOutcome {
  let container: { Requests: ApiRequest[]; Folders: ApiCollectionFolder[] } = collection
  for (const name of proposal.folderPath) {
    const folder = container.Folders.find(f => f.Name === name)
    if (!folder) throw new Error(`The collection has no folder ${proposal.folderPath.join(' / ')}.`)
    container = folder
  }
  if (proposal.kind === 'folder') {
    container.Folders.push(new ApiCollectionFolder(proposal.name))
    return { applied: true }
  }
  const request = new ApiRequestClass()
  applyPatch(request, proposal.request)
  request.AssistantEdited = true
  container.Requests.push(request)
  return { applied: true, ref: { collectionId: collection.Id, folderPath: proposal.folderPath, index: container.Requests.length - 1, uid: requestUid(request) } }
}


function locate(collections: ApiCollection[], request: ApiRequest) {
  for (const collection of collections) {
    const walk = (c: { Requests: ApiRequest[]; Folders: ApiCollectionFolder[] }): { c: typeof c; i: number } | null => {
      const i = c.Requests.indexOf(request)
      if (i >= 0) return { c, i }
      for (const f of c.Folders) { const r = walk(f); if (r) return r }
      return null
    }
    const found = walk(collection)
    if (found) return found
  }
  return null
}

/** Moves, deletes, changes variables, suites and plans the way the app does, without asking. */
export function housekeepingActions(source: BridgeStateSource) {
  const definitions = new DefinitionProposals({
    store: { save: async () => {} },
    view: () => null,
    openAssistant: () => {},
    t: key => key,
    collections: () => source.collections(),
    environmentName: id => source.environments().find(environment => environment.Id === id)?.Name ?? id,
  })
  return {
    proposeSuite: (proposal: SuiteProposal, collection: ApiCollection) => definitions.proposeSuite({ ...proposal, autoApply: true }, collection),
    proposePlan: (proposal: PlanProposal, collection: ApiCollection) => definitions.proposePlan({ ...proposal, autoApply: true }, collection),
    proposeMove: async (proposal: MoveProposal, request: ApiRequest): Promise<ActionOutcome> => {
      const from = locate(source.collections(), request)!
      const collection = source.collections().find(c => c.Id === proposal.toCollectionId)!
      let to: { Requests: ApiRequest[]; Folders: ApiCollectionFolder[] } = collection
      for (const name of proposal.toFolderPath) to = to.Folders.find(f => f.Name === name)!
      from.c.Requests.splice(from.i, 1)
      to.Requests.push(request)
      request.AssistantEdited = true
      return { applied: true, ref: { collectionId: collection.Id, folderPath: proposal.toFolderPath, index: to.Requests.length - 1, uid: requestUid(request) } }
    },
    proposeDelete: async (_proposal: DeleteProposal, request: ApiRequest): Promise<ActionOutcome> => {
      const from = locate(source.collections(), request)!
      from.c.Requests.splice(from.i, 1)
      return { applied: true }
    },
    proposeVariables: async (proposal: VariablesProposal): Promise<ActionOutcome> => {
      const store = proposal.scope === 'environment'
        ? source.environments().find(e => e.Id === proposal.environmentId)!
        : proposal.scope === 'collection'
          ? source.collections().find(c => c.Id === proposal.collectionId)!
          : source.globals()
      for (const name of proposal.change.remove ?? []) store.Variables.remove(name)
      for (const [name, value] of Object.entries(proposal.change.set ?? {})) store.Variables.set(name, value)
      return { applied: true }
    },
  }
}

export function okResponse(name: string): ApiResponse {
  return {
    success: true, status: 200, statusText: 'OK', durationMs: 25,
    headers: { 'content-type': 'application/json' },
    data: { request: name, items: [{ id: 1, status: 'active' }, { id: 2, status: 'suspended' }] },
  }
}

export function fixtureServer(options: { mode?: ApprovalMode; approve?: boolean; bodies?: BodyStore; clientName?: string } = {}) {
  const runs: string[] = []
  const source = workspace()
  const actions: BridgeActions = {
    lastResponse: () => null,
    lastRun: () => null,
    requestApproval: async () => options.approve ?? true,
    runRequest: async (_args, request) => { runs.push(request.Name); return okResponse(request.Name) },
    runCollection: async () => { throw new Error('not used in these tests') },
    runPlan: async () => { throw new Error('not used in these tests') },
    runSuite: async () => { throw new Error('not used in these tests') },
    proposeChange: async (proposal, request) => {
      applyProposal(proposal, request)
      return { applied: true, requestName: request.Name }
    },
    proposeCreate: async (proposal, collection) => applyCreation(proposal, collection),
    ...housekeepingActions(source),
  }

  const renderer = new RendererStateBridge(source, actions)
  const bridge: StateBridgeClient = new StateBridgeClient(message => {
    void renderer.handle(message).then(response => bridge.handleResponse(response))
  })

  return {
    server: createAssistantMcpServer({ bridge, scripts: testScripts, approvalMode: () => options.mode ?? 'allowAll', bodies: options.bodies, clientName: options.clientName }),
    runs,
  }
}
