<template>
  <div class="app-shell">
    <AppToolbar
      :sidebar-open="!panels.sidebarCollapsed"
      :assistant-open="!panels.assistantCollapsed"
      :collection="activeCollection"
      :folders="activeFolderNames"
      :request="activeRequestTab?.request ?? null"
      :environment="currentEnvironment"
      @toggle-sidebar="panels.toggleSidebar()"
      @toggle-assistant="panels.toggleAssistant()"
      @show-collection="showActiveCollection"
      @environments="handleEnvironmentsAction"
      @open-globals="showGlobals = true"
      @open-cookies="showCookies = true"
      @open-shortcuts="showShortcuts = true"
      @open-command-line="showCommandLine = true"
    />

    <n-layout has-sider class="app-body">
      <n-layout-sider
        bordered
        v-model:collapsed="panels.sidebarCollapsed"
        :width="280"
        collapse-mode="width"
        :collapsed-width="0"
        :native-scrollbar="false"
        content-style="height: 100%"
      >
        <CollectionSidebar
          :collections="collections"
          :current="currentCollection"
          :active-collection="activeCollection"
          @select-collection="collection => tree.selectCollection(collection)"
          @add-collection="tree.dialogs.createCollection = true"
          @edit-collection="tree.dialogs.editCollection = true"
          @save-collection="handleSaveCollection"
          @load-collection="handleLoadCollection"
          @import-collection="showImportCollection = true"
          @export-collection="showExportCollection = true"
          @run-collection="handleRunCollection"
          @delete-collection="collection => tree.deleteCollection(collection)"
        >
          <template #environment>
            <EnvironmentSelector ref="environmentSelectorRef" :collection-id="currentCollection?.Id ?? null" :collections="collections" />
          </template>
          <!-- Keyed, so open folders never carry over: the tree's node keys are positions. -->
          <CollectionTree
            v-if="currentCollection"
            :key="currentCollection.Id"
            :collection="currentCollection"
            :active-request="activeRequestTab?.request ?? null"
            @select-request="request => tree.selectRequest(request)"
            @select-folder="folder => tree.selectFolder(folder)"
            @add-request="folder => tree.addRequest(folder)"
            @add-folder="folder => tree.addFolder(folder)"
            @edit-request="request => tree.editRequest(request)"
            @delete-request="request => tree.deleteRequest(request)"
            @delete-folder="folder => tree.deleteFolder(folder)"
            @edit-folder="folder => tree.editFolder(folder)"
            @run-folder="handleRunFolder"
            @reorder="tree.reordered()"
          />
          <template #plans>
            <ExecutionPlanList
              v-if="currentCollection"
              :collection="currentCollection"
              :active-plan="activePlanTab?.plan ?? null"
              :is-running="plan => planRuns.isRunning(plan)"
              @create="plans.openNaming('create')"
              @open="plan => plans.open(plan)"
              @run="plan => plans.runFromList(plan)"
              @rename="plan => plans.openNaming('rename', plan)"
              @duplicate="plan => plans.duplicate(plan)"
              @delete="plan => plans.remove(plan)"
            />
          </template>
          <template #suites>
            <InvariantSuiteList
              v-if="currentCollection"
              :collection="currentCollection"
              :active-suite="activeSuiteTab?.suite ?? null"
              :is-running="suite => suiteRuns.isRunning(suite)"
              @create="suites.openNaming('create')"
              @open="suite => suites.open(suite)"
              @run="suite => suites.runFromList(suite)"
              @rename="suite => suites.openNaming('rename', suite)"
              @duplicate="suite => suites.duplicate(suite)"
              @delete="suite => suites.remove(suite)"
            />
          </template>
        </CollectionSidebar>
      </n-layout-sider>

      <n-layout has-sider sider-placement="right" class="app-main">
        <n-layout-content content-style="height: 100%; display: flex; flex-direction: column">
          <div class="workspace-area">
            <RequestWorkspace
              ref="requestWorkspaceRef"
              :empty-description="t(collections.length ? 'collections.pickRequest' : 'collections.emptyWorkspace')"
              :suggestions="variableSuggestions"
              :inherited-auth-source="inheritedAuthSource"
              :color-of="colorOfRequest"
              @save="handleSaveFromWorkspace"
              @send="handleSendFromWorkspace"
              @cancel="handleCancelFromWorkspace"
              @close-tab="persistSession"
              @save-plan="tab => store.save(tab.collection)"
              @run-plan="tab => plans.run(tab)"
              @save-suite="tab => store.save(tab.collection)"
              @run-suite="tab => suites.run(tab)"
              @action="handleAction"
              @active-change="handleActiveChange"
              @assistant-reviewed="handleAssistantReviewed"
              @assistant-action="(action: ResponseAction, request: ApiRequest) => prompts.aboutResponse(action, request)"
            >
              <template #plan="{ tab }">
                <ExecutionPlanTab
                  :tab="tab"
                  :environments="environmentSelectorRef?.environments ?? []"
                  :running="planRuns.isRunning(tab.plan)"
                  :suggestions="variableSuggestions"
                  @run="plans.run(tab)"
                  @save="plans.save(tab)"
                  @analyse="result => prompts.aboutRun(tab.collection, result)"
                  @reviewed="handleDefinitionReviewed(tab.collection, tab.plan)"
                />
              </template>
              <template #suite="{ tab }">
                <InvariantSuiteTab
                  :tab="tab"
                  :environments="environmentSelectorRef?.environments ?? []"
                  :collection-environment="environmentFor(tab.collection)"
                  :running="suiteRuns.isRunning(tab.suite)"
                  :known-variables="variableSuggestions.map(suggestion => suggestion.name)"
                  @run="suites.run(tab)"
                  @stop="suites.stop(tab)"
                  @save="suites.save(tab)"
                  @replay="failures => suites.run(tab, { replayOnly: true, failures })"
                  @save-failure="(failure, seed) => suites.saveFailure(tab, failure, seed)"
                  @remove-failure="id => suites.removeFailure(tab, id)"
                  @manage-environments="handleEnvironmentsAction('manage')"
                  @reviewed="handleDefinitionReviewed(tab.collection, tab.suite)"
                />
              </template>
            </RequestWorkspace>
          </div>
          <BottomConsole
            v-if="activeRequestTab"
            v-model:open="panels.consoleOpen"
            v-model:tab="panels.consoleTab"
            :response="activeRequestTab.response"
            :loading="activeRequestTab.loading"
          />
        </n-layout-content>
        <n-layout-sider
          bordered
          v-model:collapsed="panels.assistantCollapsed"
          :width="panels.assistantWidth"
          collapse-mode="width"
          :collapsed-width="0"
          :native-scrollbar="false"
          class="assistant-sider"
          :class="{ resizing: panels.assistantResizing }"
          style="height: 100%"
        >
          <div
            v-if="!panels.assistantCollapsed"
            class="assistant-resizer"
            role="separator"
            aria-orientation="vertical"
            tabindex="0"
            :aria-label="t('assistant.resize')"
            :title="t('assistant.resize')"
            @mousedown="panels.startAssistantResize($event)"
            @dblclick="panels.resetAssistantWidth()"
            @keydown.left.prevent="panels.nudgeAssistantWidth(24)"
            @keydown.right.prevent="panels.nudgeAssistantWidth(-24)"
          />
          <AssistantPanel
            :active="!panels.assistantCollapsed"
            :unreviewed-variables="unreviewedVariables.map(v => v.label + ': ' + v.names.join(', '))"
            @variables-reviewed="proposals.markVariablesReviewed()"
          />
        </n-layout-sider>
      </n-layout>
    </n-layout>
  </div>

  <CreateCollectionModal v-model:show="tree.dialogs.createCollection" @created="collection => tree.collectionCreated(collection)" />
  <EditCollectionModal v-model:show="tree.dialogs.editCollection" :collection="currentCollection" @updated="(collection, oldPath) => tree.collectionUpdated(collection, oldPath)" />
  <CreateFolderModal v-model:show="tree.dialogs.createFolder" @created="folder => tree.folderCreated(folder)" />
  <CreateRequestModal
    v-model:show="tree.dialogs.request"
    :request="tree.editing.request"
    @created="request => tree.requestCreated(request)"
    @updated="request => tree.requestUpdated(request)"
  />
  <ImportCollectionModal v-model:show="showImportCollection" @imported="handleCollectionImported" />
  <ExportCollectionModal v-model:show="showExportCollection" :collection="currentCollection" />
  <CollectionRunnerDialog
    ref="collectionRunnerDialogRef"
    v-model:show="showCollectionRunner"
    :collection-name="runningCollectionName"
    :environments="environmentSelectorRef?.environments ?? []"
    :current-environment="runningCollection ? environmentFor(runningCollection) : currentEnvironment"
    :folder-path="runningFolderPath"
    @run="executeCollectionRun"
    @analyse="handleAnalyseRun"
  />
  <FolderSettingsModal
    v-model:show="tree.dialogs.folderSettings"
    :folder="tree.editing.folder"
    :inherited-auth-source="currentCollection?.Name ?? null"
    @save="(folder, name, auth) => tree.folderSettingsSaved(folder, name, auth)"
  />
  <GlobalsDialog v-model:show="showGlobals" :globals="globals" @save="session.replaceGlobals($event)" />
  <CookieManagerDialog v-model:show="showCookies" :jar="cookieJar" @save="session.replaceCookies($event)" />
  <SnippetDialog v-model:show="showSnippet" :request="snippetRequest" :error="snippetError" />
  <ShortcutsDialog v-model:show="showShortcuts" />
  <CommandLineDialog v-model:show="showCommandLine" />
  <CommandPalette v-model:show="showCommandPalette" @run="handleAction" />
  <PlanNameModal
    v-model:show="suites.naming.show"
    :title="t(suites.naming.mode === 'create' ? 'suites.createTitle' : 'suites.renameTitle')"
    :initial-name="suites.naming.initialName"
    :problem-of="name => suites.nameProblem(name)"
    :taken-message="t('suites.nameTaken')"
    @submit="name => suites.named(name)"
  />
  <PlanNameModal
    v-model:show="plans.naming.show"
    :title="t(plans.naming.mode === 'create' ? 'plans.createTitle' : 'plans.renameTitle')"
    :initial-name="plans.naming.initialName"
    :problem-of="name => plans.nameProblem(name)"
    @submit="name => plans.named(name)"
  />
</template>

<script setup lang="ts">
import { ref, shallowRef, computed, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NLayout, NLayoutSider, NLayoutContent, useMessage, useDialog } from 'naive-ui'
import EnvironmentSelector from './EnvironmentSelector.vue'
import AppToolbar from './AppToolbar.vue'
import CollectionSidebar from './CollectionSidebar.vue'
import CollectionTree from './CollectionTree.vue'
import BottomConsole from './BottomConsole.vue'
import CreateCollectionModal from './CreateCollectionModal.vue'
import EditCollectionModal from './EditCollectionModal.vue'
import CreateFolderModal from './CreateFolderModal.vue'
import CreateRequestModal from './CreateRequestModal.vue'
import RequestWorkspace, { type ActiveTab } from './RequestWorkspace.vue'
import ImportCollectionModal from './ImportCollectionModal.vue'
import ExportCollectionModal from './ExportCollectionModal.vue'
import CollectionRunnerDialog from './CollectionRunnerDialog.vue'
import FolderSettingsModal from './FolderSettingsModal.vue'
import GlobalsDialog from './GlobalsDialog.vue'
import CookieManagerDialog from './CookieManagerDialog.vue'
import SnippetDialog from './SnippetDialog.vue'
import ShortcutsDialog from './ShortcutsDialog.vue'
import CommandLineDialog from './CommandLineDialog.vue'
import CommandPalette from './CommandPalette.vue'
import ExecutionPlanList from './ExecutionPlanList.vue'
import ExecutionPlanTab from './ExecutionPlanTab.vue'
import PlanNameModal from './PlanNameModal.vue'
import InvariantSuiteList from './InvariantSuiteList.vue'
import InvariantSuiteTab from './InvariantSuiteTab.vue'
import AssistantPanel from './AssistantPanel.vue'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { collectionColor } from '@shared/models/api/collectionColor'
import { LayoutPanels } from '../workspace/layoutPanels'
import { CollectionStore } from '../workspace/collectionStore'
import { WorkspaceSession } from '../workspace/workspaceSession'
import { EgressCheck } from '../workspace/egressCheck'
import { RequestSender } from '../workspace/requestSender'
import { CollectionRuns } from '../workspace/collectionRuns'
import { ExecutionPlanActions } from '../workspace/executionPlans'
import { PlanRuns } from '../workspace/planRuns'
import { InvariantSuiteActions } from '../workspace/invariantSuites'
import { SuiteRuns } from '../workspace/suiteRuns'
import { PlanWorkspace } from '../workspace/planWorkspace'
import { SuiteWorkspace } from '../workspace/suiteWorkspace'
import type { InvariantSuite } from '@shared/models/api/invariantSuite'
import type { ExecutionPlan } from '@shared/models/api/executionPlan'
import { AssistantProposals } from '../workspace/assistantProposals'
import { DefinitionProposals } from '../workspace/definitionProposals'
import { AssistantActions } from '../workspace/assistantActions'
import { AssistantPrompts } from '../workspace/assistantPrompts'
import { WorkspaceTree } from '../workspace/workspaceTree'
import { CollectionTreeEditing } from '../workspace/collectionTreeEditing'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { IpcChannel } from '@shared/types/ipc'
import type { CollectionRunMode, CollectionRunResult } from '@shared/types/collectionRunTypes'
import type { DataRow } from '@shared/importExport/dataFile'
import { ApiRequestRunner } from '@/shared/api/apiRequestRunner'
import { IpcRequestExecutor } from '@/shared/api/ipcRequestExecutor'
import { IpcScriptExecutor } from '@/shared/scripting/ipcScriptExecutor'
import { IpcOAuth2Provider } from '@shared/api/ipcOAuth2Provider'
import { installAssistantBridge } from '../assistant/installBridge'
import { askApproval } from '../assistant/approval'
import { askAssistant, pendingPrompt, type ResponseAction } from '../assistant/actions'
import type { BridgeStateSource } from '@shared/assistant/rendererStateBridge'
import { collectAppSecrets } from '@shared/assistant/secretCollector'
import { VariableScopes, type VariableSuggestion } from '@shared/api/variableScopes'
import { ApiAuthType } from '@shared/models/api/apiAuthType'
import type { SnippetRequest } from '@shared/codegen/snippetGenerator'
import type { ShortcutAction } from '../shortcuts'
import { ErrorCommon } from '@shared/common/errorCommon'
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon'

const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()

const store = new CollectionStore({
  files: window.orpheus.ipc,
  reportError: (kind, error) => message.error(t(kind === 'save' ? 'collections.saveError' : 'collections.loadError', { error: ErrorCommon.messageOf(error) })),
})
const { collections, currentCollection } = store

const tree = new CollectionTreeEditing({
  store,
  view: () => requestWorkspaceRef.value,
  persistSession,
  showError: text => message.error(text),
  t: (key, params) => t(key, params ?? {}),
})

const showImportCollection = ref(false)
const showExportCollection = ref(false)
const showCollectionRunner = ref(false)
const runningCollectionName = ref('')
const runningCollection = ref<ApiCollection | null>(null)

const requestWorkspaceRef = ref<InstanceType<typeof RequestWorkspace> | null>(null)
const collectionRunnerDialogRef = ref<InstanceType<typeof CollectionRunnerDialog> | null>(null)
const environmentSelectorRef = ref<InstanceType<typeof EnvironmentSelector> | null>(null)
const ipcExecutor = new IpcRequestExecutor()
// Scripts run on the main process's worker pool, so a slow one can't freeze this window.
const apiRequestRunner = new ApiRequestRunner(ipcExecutor, new IpcScriptExecutor())

// --- Application-wide state: globals, cookies, dialogs ---

const session = new WorkspaceSession({ files: window.orpheus.ipc, store })
const { globals, cookieJar } = session

const showGlobals = ref(false)
const showCookies = ref(false)
const showSnippet = ref(false)
const showShortcuts = ref(false)
const showCommandLine = ref(false)
const showCommandPalette = ref(false)

const runningFolderPath = ref<string[] | null>(null)
const snippetRequest = ref<SnippetRequest | null>(null)
const snippetError = ref<string | null>(null)

/**
 * Obtains OAuth tokens, persisting the owning collection whenever one is
 * cached so a restart does not force a fresh sign-in.
 */
const oauthProvider = new IpcOAuth2Provider(() => {
  if (currentCollection.value) store.saveCurrent().catch(() => { /* surfaced by the save path */ })
})

/**
 * Variables visible to autocomplete, excluding request-level ones; those vary
 * per tab and the workspace merges them in itself.
 */
const variableSuggestions = computed<VariableSuggestion[]>(() =>
  new VariableScopes({
    environment: currentEnvironment.value?.Variables,
    collection: currentCollection.value?.Variables,
    globals: globals.value.Variables
  }).suggestions()
)

/**
 * What an inheriting request would pick up, for the auth editor's hint.
 *
 * Only the collection is named: the folder a request sits in is not known here,
 * and naming the wrong level would be worse than naming the outermost one.
 */
const inheritedAuthSource = computed(() => {
  const collection = activeCollection.value ?? currentCollection.value
  if (!collection || collection.Auth?.type === ApiAuthType.INHERIT || collection.Auth?.type === ApiAuthType.NONE) {
    return null
  }
  return collection.Name
})

// --- Panels around the workspace: sidebar, console, assistant ---

const panels = new LayoutPanels()

// --- The active tab: what the toolbar, sidebar and console show ---

const activeTab = shallowRef<ActiveTab | null>(null)
const activeRequestTab = computed(() => (activeTab.value?.kind === 'request' ? activeTab.value : null))
const activePlanTab = computed(() => (activeTab.value?.kind === 'plan' ? activeTab.value : null))
const activeSuiteTab = computed(() => (activeTab.value?.kind === 'suite' ? activeTab.value : null))

function ownerOf(request: ApiRequest): ApiCollection | null {
  return store.ownerOf(request)
}

const activeCollection = computed(() => {
  const tab = activeTab.value
  if (!tab) return null
  return tab.kind === 'request' ? ownerOf(tab.request) : tab.collection
})
const activeFolderNames = computed(() => {
  const collection = activeCollection.value
  const tab = activeRequestTab.value
  return collection && tab ? folderAncestryOf(collection, tab.request).map(folder => folder.Name) : []
})

function colorOfRequest(request: ApiRequest): string | undefined {
  const owner = ownerOf(request)
  return owner ? collectionColor(owner) : undefined
}

/**
 * Follows the active tab: the sidebar switches to the collection the request
 * plan or suite lives in, so what it shows and what is open never disagree.
 */
function handleActiveChange(active: ActiveTab | null): void {
  const previous = activeTab.value
  activeTab.value = active
  if (!active) return
  if (active.kind === 'plan') {
    if (previous?.kind === 'plan' && previous.plan === active.plan) return
  } else if (active.kind === 'suite') {
    if (previous?.kind === 'suite' && previous.suite === active.suite) return
  } else {
    if (previous?.kind === 'request' && previous.request === active.request) return
    tree.selection.request = active.request
  }
  const owner = active.kind === 'request' ? ownerOf(active.request) : active.collection
  if (owner && owner !== currentCollection.value) {
    currentCollection.value = owner
    persistSession()
  }
}

/** The collection in front: the open request's, else the one the sidebar shows. */
const frontCollection = computed(() => activeCollection.value ?? currentCollection.value)

/**
 * The environment a collection's requests run against: the one picked for
 * it, else the one selected when the app started. Sends, snippets, runs and the assistant all
 * use it, so a request never runs against another collection's choice.
 */
function environmentFor(collection: ApiCollection | null): ApiEnvironment | null {
  const selector = environmentSelectorRef.value
  return collection && selector ? selector.environmentForCollection(collection.Id) : null
}

/** The environment of the collection in front, for the toolbar, hovers and suggestions. */
const currentEnvironment = computed(() => environmentFor(frontCollection.value))

/** The toolbar's environment menu: the shared list every collection picks from. */
function handleEnvironmentsAction(action: 'manage' | 'load' | 'import'): void {
  const selector = environmentSelectorRef.value
  if (action === 'manage') selector?.openManageDialog()
  else if (action === 'load') selector?.loadFromFile()
  else selector?.importFromPostman()
}

function showActiveCollection(): void {
  if (activeCollection.value) currentCollection.value = activeCollection.value
  panels.showSidebar()
}

const handleSaveCollection = async () => {
  if (!currentCollection.value) return
  try {
    await store.saveWithIndex(currentCollection.value)
  } catch (error) {
    console.error('Failed to save collection:', error)
    message.error(t('collections.saveError', { error: ErrorCommon.messageOf(error) }))
  }
}

const handleLoadCollection = async () => {
  try {
    const result = await window.orpheus.ipc.invoke(IpcChannel.LOAD_COLLECTION_FILE)
    if (result) {
      const collection = ApiCollection.fromJSON(typeof result === 'string' ? result : JSON.stringify(result))
      // Registered, so it comes back on the next launch.
      await store.add(collection)
    }
  } catch (error) {
    console.error('Failed to load collection:', error)
    message.error(t('collections.loadError', { error: ErrorCommon.messageOf(error) }))
  }
}

const handleCollectionImported = async (collection: ApiCollection) => {
  // Imported collections have no file yet: without saving they'd be gone on
  // the next launch.
  await store.add(collection)
}

const handleSaveFromWorkspace = (_request: ApiRequest) => {
  store.saveCurrent()
}

/**
 * Folders from the collection root down to the one holding this request.
 *
 * Auth inheritance needs the chain, and the request itself does not know where
 * it lives, so the tree is walked to find it.
 */
function folderAncestryOf(collection: ApiCollection, request: ApiRequest): ApiCollectionFolder[] {
  return CollectionTreeCommon.foldersAbove(collection, request)
}

const workspaceTree = new WorkspaceTree({ globals: () => globals.value, t: (key, params) => t(key, params ?? {}) })

/**
 * The check run on a send while the assistant has influence: a host the user
 * hasn't used or approved needs their approval, whatever the approval mode.
 */
const egressCheck = new EgressCheck({
  files: window.orpheus.ipc,
  secrets: () => collectAppSecrets(bridgeSource),
  askUser: (requestName, outgoing, inspection) => askApproval(dialog, {
    title: t('assistant.egress.title'),
    note: t('assistant.egress.explain'),
    danger: true,
    rows: [
      [t('assistant.request'), outgoing.method + ' ' + requestName],
      [t('assistant.egress.host'), inspection.origin],
      [t('assistant.egress.secrets'), inspection.secrets.length ? inspection.secrets.join(', ') : t('assistant.egress.none')]
    ]
  }, { run: t('assistant.egress.allow'), deny: t('assistant.egress.block') }),
})

const sender = new RequestSender({
  runner: apiRequestRunner,
  cancel: requestId => ipcExecutor.cancel(requestId),
  store,
  session,
  egress: egressCheck,
  oauth: oauthProvider,
  view: () => requestWorkspaceRef.value,
  environmentFor,
  assistantHasInfluence,
  appSecrets: () => collectAppSecrets(bridgeSource),
  persistEnvironment: environment => environmentSelectorRef.value?.persistEnvironment?.(environment),
})

const handleSendFromWorkspace = (request: ApiRequest) => sender.send(request)
const handleCancelFromWorkspace = (request: ApiRequest) => sender.cancel(request)

const collectionRuns = new CollectionRuns({
  files: window.orpheus.ipc,
  store,
  session,
  egress: egressCheck,
  assistantHasInfluence,
  appSecrets: () => collectAppSecrets(bridgeSource),
  requestsUnder: (collection, folderPath) => workspaceTree.requestsUnder(collection, folderPath),
  destinationOf: (request, collection, environment) => workspaceTree.destinationOf(request, collection, environment),
  approveHosts: (collection, hosts) => askApproval(dialog, {
    title: t('assistant.egress.collectionTitle'),
    note: t('assistant.egress.explain'),
    danger: true,
    rows: [[t('assistant.collection'), collection.Name], [t('assistant.egress.hosts'), hosts.join(', ')]]
  }, { run: t('assistant.egress.allow'), deny: t('assistant.egress.block') }),
  persistEnvironment: environment => environmentSelectorRef.value?.persistEnvironment?.(environment),
})

const handleRunCollection = (collection: ApiCollection) => {
  runningCollectionName.value = collection.Name
  runningCollection.value = collection
  runningFolderPath.value = null
  showCollectionRunner.value = true
}

const handleRunFolder = (_folder: ApiCollectionFolder, folderPath: string[]) => {
  if (!currentCollection.value) return
  runningCollectionName.value = currentCollection.value.Name
  runningCollection.value = currentCollection.value
  runningFolderPath.value = folderPath
  showCollectionRunner.value = true
}

const executeCollectionRun = async (options: {
  mode: CollectionRunMode
  environment: ApiEnvironment | null
  iterations: number
  dataRows: DataRow[]
  stopOnFirstFailure: boolean
}) => {
  const collection = runningCollection.value
  if (!collection) return

  const request = { ...options, folderPath: runningFolderPath.value ?? undefined }
  const runId = collectionRunnerDialogRef.value?.beginRun(collectionRuns.expectedCount(collection, request))

  try {
    const result = await collectionRuns.run(collection, { ...request, runId })
    collectionRunnerDialogRef.value?.endRun(result)
  } catch (error) {
    console.error('Collection run failed:', error)
    message.error(t('collectionRunner.errorOccurred', { error: ErrorCommon.messageOf(error) }))
    collectionRunnerDialogRef.value?.endRunWithError()
  }
}

// --- Execution plans ---

const planActions = new ExecutionPlanActions({
  save: collection => store.save(collection),
  view: () => requestWorkspaceRef.value,
  copyName: name => t('plans.copyName', { name }),
})

const planRuns = new PlanRuns({
  runs: collectionRuns,
  listen: (channel, handler) => window.orpheus.ipc.on(channel, handler),
  environments: () => environmentSelectorRef.value?.environments ?? [],
  environmentFor,
})

const messages = { success: (text: string) => message.success(text), warning: (text: string) => message.warning(text), error: (text: string) => message.error(text) }

const plans = new PlanWorkspace({
  actions: planActions,
  runs: planRuns,
  collection: () => currentCollection.value,
  openTab: (collection, plan) => requestWorkspaceRef.value?.openPlan(collection, plan),
  persistSession,
  save: collection => store.save(collection),
  messages,
  t: (key, params) => t(key, params ?? {}),
})

// --- Invariant suites ---

const suiteActions = new InvariantSuiteActions({
  save: collection => store.save(collection),
  view: () => requestWorkspaceRef.value,
  copyName: name => t('plans.copyName', { name }),
})

const suiteRuns = new SuiteRuns({
  files: window.orpheus.ipc,
  runs: collectionRuns,
  listen: (channel, handler) => window.orpheus.ipc.on(channel, handler),
  environmentOf: (collection, environmentId) => planRuns.environmentOf(collection, environmentId),
})

const suites = new SuiteWorkspace({
  actions: suiteActions,
  runs: suiteRuns,
  environmentOf: (collection, environmentId) => planRuns.environmentOf(collection, environmentId),
  collection: () => currentCollection.value,
  openTab: (collection, suite) => requestWorkspaceRef.value?.openSuite(collection, suite),
  persistSession,
  save: collection => store.save(collection),
  messages,
  t: (key, params) => t(key, params ?? {}),
})

// --- Globals, cookies, and the restored session ---

function persistSession(): void {
  const workspace = requestWorkspaceRef.value
  if (workspace) void session.saveTabs(workspace.openTabs())
}

// --- Folder settings, reordering, and shortcut actions ---

/**
 * Runs a command from a keyboard shortcut or the palette.
 *
 * Send, save, and close-tab are handled inside the workspace, which owns the
 * tabs; everything here needs state that lives at this level.
 */
async function handleAction(action: ShortcutAction): Promise<void> {
  switch (action) {
    case 'newTab':
      tree.addRequest(tree.selection.folder)
      break
    case 'manageEnvironments':
      environmentSelectorRef.value?.openManageDialog?.()
      break
    case 'commandPalette':
      showCommandPalette.value = true
      break
    case 'shortcutHelp':
      showShortcuts.value = true
      break
    case 'manageGlobals':
      showGlobals.value = true
      break
    case 'manageCookies':
      showCookies.value = true
      break
    case 'runCollection':
      if (currentCollection.value) handleRunCollection(currentCollection.value)
      else message.warning(t('collectionRunner.noCollection'))
      break
    case 'generateSnippet':
      await openSnippet()
      break
    case 'toggleAssistant':
      panels.toggleAssistant()
      break
  }
}

/**
 * Resolves the focused request and shows it as a code snippet.
 *
 * Resolution runs the same path a send would - variables, inherited auth, an
 * OAuth grant if one is configured - so the snippet reproduces the real
 * request. That means it can fail, and the dialog shows why.
 */
async function openSnippet(): Promise<void> {
  const request = requestWorkspaceRef.value?.activeRequest()
  if (!request) {
    message.warning(t('snippets.unavailable'))
    return
  }

  snippetRequest.value = null
  snippetError.value = null
  showSnippet.value = true

  try {
    const resolved = await apiRequestRunner.resolveForPreview(
      request,
      environmentFor(ownerOf(request) ?? currentCollection.value) || undefined,
      sender.runOptionsFor(request)
    )
    snippetRequest.value = {
      url: resolved.url,
      method: resolved.method,
      headers: resolved.headers,
      body: resolved.body
    }
  } catch (error) {
    snippetError.value = ErrorCommon.messageOf(error)
  }
}

/**
 * Answers the main process's close request.
 *
 * Replies `false` immediately when a prompt is needed; that both keeps the
 * window open and tells the main process the renderer is responsive, so it
 * stops counting down while the user decides.
 */
function handleAppCloseRequest(): void {
  // Recorded before the prompt, so the tab list survives either answer.
  persistSession()

  const unsavedCount = requestWorkspaceRef.value?.unsavedTabCount() ?? 0

  if (unsavedCount === 0) {
    window.orpheus.ipc.invoke(IpcChannel.CONFIRM_APP_CLOSE, true)
    return
  }

  window.orpheus.ipc.invoke(IpcChannel.CONFIRM_APP_CLOSE, false)

  dialog.warning({
    title: t('app.unsavedTitle'),
    content: t('app.unsavedMessage', { count: unsavedCount }),
    positiveText: t('app.discardAndClose'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => {
      window.orpheus.ipc.invoke(IpcChannel.CONFIRM_APP_CLOSE, true)
    }
  })
}

let removeCloseListener: (() => void) | undefined
let removeAssistantBridge: (() => void) | undefined

// --- Assistant actions (answering the MCP server through the state bridge) ---

// --- Assistant writes: change cards, undo, review ---

/** The live state the bridge reads; also the source of secrets for the guard. */
const bridgeSource: BridgeStateSource = {
  collections: () => collections.value,
  environments: () => environmentSelectorRef.value?.environments ?? [],
  activeEnvironmentId: () => currentEnvironment.value?.Id ?? null,
  globals: () => globals.value,
  cookieJar: () => cookieJar.value
}

function allRequests(): ApiRequest[] {
  return collections.value.flatMap(collection => workspaceTree.requestsUnder(collection))
}

/**
 * True while any request has assistant-written scripts the user hasn't
 * reviewed. Then every send is checked, the user's own included: a test
 * script can repoint a variable that other requests use.
 */
function assistantHasInfluence(): boolean {
  return allRequests().some(request => request.AssistantEdited)
    || unreviewedVariables.value.length > 0
    || DefinitionProposals.hasUnreviewed(collections.value)
}

const proposals = new AssistantProposals({
  store,
  session,
  view: () => requestWorkspaceRef.value,
  openAssistant: () => panels.openAssistant(),
  t: (key, params) => t(key, params ?? {}),
  environments: () => environmentSelectorRef.value?.environments ?? [],
  persistEnvironment: environment => environmentSelectorRef.value?.persistEnvironment?.(environment),
  collectionById: id => {
    const collection = collections.value.find(c => c.Id === id)
    if (!collection) throw new Error('That collection is not open.')
    return collection
  },
  containerAt: (collection, path) => workspaceTree.containerAt(collection, path),
})

const definitionProposals = new DefinitionProposals({
  store,
  view: () => {
    const workspace = requestWorkspaceRef.value
    return workspace && {
      hasUnsavedChanges: item => workspace.definitionDirty(item),
      reload: item => workspace.reloadDefinition(item),
      close: item => workspace.closeDefinition(item),
    }
  },
  openAssistant: () => panels.openAssistant(),
  t: (key, params) => t(key, params ?? {}),
  collections: () => collections.value,
  environmentName: id => environmentSelectorRef.value?.environments.find(environment => environment.Id === id)?.Name ?? id,
})

/** The user reviewed what the assistant wrote into a suite or plan: it is theirs again. */
async function handleDefinitionReviewed(collection: ApiCollection, item: ExecutionPlan | InvariantSuite): Promise<void> {
  item.AssistantEdited = false
  await store.save(collection)
}

const unreviewedVariables = computed(() => proposals.unreviewedVariables())

// --- One-click assistant actions ---

const prompts = new AssistantPrompts({
  ask: askAssistant,
  lastResponse: request => sender.lastResponse(request),
  t: (key, params) => t(key, params ?? {}),
})

function handleAnalyseRun(result: CollectionRunResult): void {
  if (runningCollection.value) prompts.aboutRun(runningCollection.value, result)
}

// A queued prompt is sent by the panel, which has to be open to show it.
watch(pendingPrompt, text => { if (text) panels.openAssistant() })

/** The user reviewed the assistant's changes: the request is theirs again. */
async function handleAssistantReviewed(request: ApiRequest): Promise<void> {
  request.AssistantEdited = false
  await proposals.saveOwner(request)
}

// --- What the assistant can do, answering the MCP server through the state bridge ---

const assistantActions = new AssistantActions({
  collections: () => collections.value,
  ownerOf,
  environments: () => environmentSelectorRef.value?.environments ?? [],
  environmentFor,
  tree: workspaceTree,
  sender,
  runs: collectionRuns,
  planRuns,
  suiteRuns,
  proposals,
  definitions: definitionProposals,
  approve: summary => askApproval(dialog, summary, { run: t('assistant.run'), deny: t('assistant.deny') }),
  t: (key, params) => t(key, params ?? {}),
})

onMounted(async () => {
  await session.load()
  await store.load()
  // Tabs can only be restored once the collections holding them are loaded.
  await session.restoreTabs({
    request: request => requestWorkspaceRef.value?.openRequest(request),
    plan: (collection, plan) => requestWorkspaceRef.value?.openPlan(collection, plan),
    suite: (collection, suite) => requestWorkspaceRef.value?.openSuite(collection, suite),
  })
  panels.start()
  removeCloseListener = window.orpheus?.ipc?.on(IpcChannel.REQUEST_APP_CLOSE, handleAppCloseRequest)
  // Lets the assistant's MCP server read live state; installed last so it never
  // answers from a half-loaded workspace.
  await egressCheck.load()
  removeAssistantBridge = installAssistantBridge(bridgeSource, assistantActions)
})

onUnmounted(() => {
  panels.dispose()
  store.dispose()
  removeCloseListener?.()
  removeAssistantBridge?.()
})

</script>

<style scoped>
.app-shell {
  height: 100vh;
  display: flex;
  flex-direction: column;
}

.app-body {
  flex: 1;
  min-height: 0;
}

.app-main {
  height: 100%;
}

.workspace-area {
  flex: 1;
  min-height: 0;
  padding: 10px 12px 8px;
}

.assistant-sider {
  position: relative;
}

/* A slim grab area on the panel's left edge. */
.assistant-resizer {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -3px;
  width: 6px;
  cursor: col-resize;
  z-index: 10;
}

.assistant-resizer:hover,
.assistant-resizer:focus-visible {
  background: var(--n-trigger-color, rgba(128, 128, 128, 0.35));
  outline: none;
}

/* The sider animates width changes; while dragging that only adds lag. */
.assistant-sider.resizing,
.assistant-sider.resizing :deep(*) {
  transition: none !important;
  user-select: none;
}

:deep(.n-scrollbar-container),
:deep(.n-scrollbar-content) {
  height: 100%;
}

.empty-workspace {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
}

:deep(.n-layout-sider) {
  z-index: auto;
}

:deep(.n-layout-sider__trigger) {
  z-index: 100;
}
</style>
