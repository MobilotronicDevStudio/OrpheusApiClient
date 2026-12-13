<template>
  <div ref="workspaceRef" class="request-workspace">
    <!-- No open tabs -->
    <div v-if="tabs.all.length === 0" class="empty-workspace">
      <n-empty :description="emptyDescription">
        <template #icon>
          <n-icon :component="RequestIllustration" size="48" />
        </template>
      </n-empty>
    </div>

    <template v-else>
      <!-- Top-level tabs: one per open request -->
      <n-tabs
        ref="requestTabsRef"
        v-model:value="tabs.activeKey"
        type="card"
        closable
        @close="handleCloseTab"
        size="small"
        class="request-tabs"
      >
        <template #prefix>
          <n-button text size="small" :focusable="false" class="tab-scroll-btn" @click="scrollTabsLeft">
            <template #icon><n-icon :component="ChevronLeftIcon" size="16" /></template>
          </n-button>
        </template>
        <template #suffix>
          <n-button text size="small" :focusable="false" class="tab-scroll-btn" @click="scrollTabsRight">
            <template #icon><n-icon :component="ChevronRightIcon" size="16" /></template>
          </n-button>
        </template>
        <n-tab-pane
          v-for="tab in tabs.all"
          :key="tab.key"
          :name="tab.key"
        >
          <template #tab>
            <span @contextmenu.prevent="showTabContextMenu($event, tab.key)" class="tab-label">
              <span v-if="tab.kind === 'request' && colorOf(tab.request)" class="tab-swatch" :style="{ backgroundColor: colorOf(tab.request) }" aria-hidden="true" />
              <n-icon v-if="tab.kind === 'plan'" :component="RunIcon" size="14" aria-hidden="true" />
              <n-icon v-else-if="tab.kind === 'suite'" :component="TestIcon" size="14" aria-hidden="true" />
              {{ tabTitle(tab) }}
              <n-tooltip v-if="tabs.isDirty(tab)" trigger="hover" :delay="300">
                <template #trigger>
                  <span class="unsaved-dot" />
                </template>
                {{ t('requests.unsavedChanges') }}
              </n-tooltip>
            </span>
          </template>
          <slot v-if="tab.kind === 'plan'" name="plan" :tab="tab" />
          <slot v-else-if="tab.kind === 'suite'" name="suite" :tab="tab" />
          <RequestEditor
            v-else
            :tab="tab"
            :mapper="mapper"
            :suggestions="suggestions"
            :inherited-auth-source="inheritedAuthSource"
            :split-pane="splitPane"
            :stacked="stacked"
            @save="handleSave(tab)"
            @send="handleSend(tab)"
            @cancel="handleCancel(tab)"
            @action="action => emit('action', action)"
            @assistant-reviewed="emit('assistant-reviewed', tab.request)"
            @assistant-action="(action: ResponseAction) => emit('assistant-action', action, tab.request)"
          />
        </n-tab-pane>
      </n-tabs>
    </template>

    <!-- Shared context menu for all tab right-clicks -->
    <n-dropdown
      trigger="manual"
      :x="ctxMenuX"
      :y="ctxMenuY"
      :options="ctxMenuOptions"
      :show="ctxMenuVisible"
      @clickoutside="ctxMenuVisible = false"
      @select="handleCtxMenuSelect"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { NTabs, NTabPane, NButton, NDropdown, NEmpty, NTooltip, NIcon, useThemeVars, useDialog } from 'naive-ui'
import { RequestIllustration, ChevronLeftIcon, ChevronRightIcon, RunIcon, TestIcon } from '../icons'

import { ApiRequest } from '@shared/models/api/apiRequest'
import type { ResponseAction } from '../assistant/actions'
import { matchShortcut, type ShortcutAction } from '../shortcuts'
import type { VariableSuggestion } from '@shared/api/variableScopes'
import type { ApiResponse } from '@shared/api/apiRequestRunner'
import { useI18n } from 'vue-i18n'
import { SplitPane } from '../workspace/splitPane'
import RequestEditor from './RequestEditor.vue'
import { planTabClose, type BulkClose } from '../workspace/tabClose'
import { RequestFormMapper } from '../workspace/requestForm'
import { WorkspaceTabs, type PlanTab, type RequestTab, type SuiteTab, type WorkspaceTab } from '../workspace/workspaceTabs'
import type { ApiCollection } from '@shared/models/api/apiCollection'
import type { ExecutionPlan } from '@shared/models/api/executionPlan'
import { InvariantSuite } from '@shared/models/api/invariantSuite'

const { t } = useI18n()
const themeVars = useThemeVars()
const dialog = useDialog()

// --- Props & Emits ---

export type ActiveTab =
  | { kind: 'request'; request: ApiRequest; response: ApiResponse | null; loading: boolean }
  | { kind: 'plan'; collection: ApiCollection; plan: ExecutionPlan }
  | { kind: 'suite'; collection: ApiCollection; suite: InvariantSuite }

interface Props {
  emptyDescription?: string
  /**
   * Variables from every scope, for `{{` autocomplete and URL tooltips.
   * Request-level variables are merged in per tab on top of these.
   */
  suggestions?: VariableSuggestion[]
  /**
   * Describes what an inheriting request would pick up, e.g. a folder or
   * collection name. Null when nothing up the chain configures auth.
   */
  inheritedAuthSource?: string | null
  colorOf?: (request: ApiRequest) => string | undefined
}

const props = withDefaults(defineProps<Props>(), {
  emptyDescription: '',
  suggestions: () => [],
  inheritedAuthSource: null,
  colorOf: () => undefined
})

const emit = defineEmits<{
  (e: 'save', request: ApiRequest): void
  (e: 'send', request: ApiRequest): void
  (e: 'cancel', request: ApiRequest): void
  (e: 'close-tab', tab: WorkspaceTab): void
  (e: 'save-plan', tab: PlanTab): void
  (e: 'run-plan', tab: PlanTab): void
  (e: 'save-suite', tab: SuiteTab): void
  (e: 'run-suite', tab: SuiteTab): void
  (e: 'new-request'): void
  /** A shortcut or palette command that the parent owns. */
  (e: 'action', action: ShortcutAction): void
  (e: 'assistant-reviewed', request: ApiRequest): void
  (e: 'assistant-action', action: ResponseAction, request: ApiRequest): void
  (e: 'active-change', active: ActiveTab | null): void
}>()

// --- Tabs ---

interface RequestWorkspaceExposed {
  openRequest(request: ApiRequest): void
  closeRequest(request: ApiRequest): void
  setResponse(request: ApiRequest, response: ApiResponse): void
  setLoading(request: ApiRequest, loading: boolean): void
  unsavedTabCount(): number
  /**
   * The focused tab's request, with the current form edits applied.
   *
   * Used for actions that must reflect what the user is looking at rather than
   * what was last saved, generating a snippet for instance.
   */
  activeRequest(): ApiRequest | null
  /** Requests currently open, in tab order. */
  openRequests(): ApiRequest[]
  /** Every open tab, in order, for session persistence. */
  openTabs(): WorkspaceTab[]
  openPlan(collection: ApiCollection, plan: ExecutionPlan): PlanTab
  closePlan(plan: ExecutionPlan): void
  /** Takes a plan renamed elsewhere into its open tab, keeping the tab's other edits. */
  adoptPlanName(plan: ExecutionPlan): void
  /** Closes the plan and suite tabs of a collection being removed, without asking. */
  closePlansOf(collection: ApiCollection): void
  openSuite(collection: ApiCollection, suite: InvariantSuite): SuiteTab
  closeSuite(suite: InvariantSuite): void
  adoptSuiteName(suite: InvariantSuite): void
  hasUnsavedChanges(request: ApiRequest): boolean
  /** Reloads an open, unedited tab from its request after a change made elsewhere. */
  reloadRequest(request: ApiRequest): void
  /** Whether a suite's or plan's open tab has unsaved edits. */
  definitionDirty(item: ExecutionPlan | InvariantSuite): boolean
  /** Rereads a suite's or plan's open, unedited tab after a change made elsewhere. */
  reloadDefinition(item: ExecutionPlan | InvariantSuite): void
  closeDefinition(item: ExecutionPlan | InvariantSuite): void
}

const mapper = new RequestFormMapper({
  defaultBodyName: () => t('body.defaultVersion'),
  newVersionName: () => t('body.newVersionName')
})
const tabs = new WorkspaceTabs({ mapper, onClosed: tab => emit('close-tab', tab) })

function activeOf(tab: WorkspaceTab | null): ActiveTab | null {
  if (!tab) return null
  if (tab.kind === 'plan') return { kind: 'plan', collection: tab.collection, plan: tab.plan }
  if (tab.kind === 'suite') return { kind: 'suite', collection: tab.collection, suite: tab.suite }
  return { kind: 'request', request: tab.request, response: tab.response, loading: tab.isLoading }
}

watch(
  () => {
    const tab = tabs.active
    if (!tab) return null
    if (tab.kind === 'plan') return [tab.plan]
    if (tab.kind === 'suite') return [tab.suite]
    return [tab.request, tab.response, tab.isLoading]
  },
  () => emit('active-change', activeOf(tabs.active)),
  { immediate: true }
)

function tabTitle(tab: WorkspaceTab): string {
  if (tab.kind === 'plan') return tab.plan.Name
  if (tab.kind === 'suite') return tab.suite.Name
  return tab.request.Name || t('requests.newRequest')
}
const requestTabsRef = ref<InstanceType<typeof NTabs> | null>(null)

// Tab nav scroll
// n-tabs uses VXScroll internally (.v-x-scroll), with no native arrow buttons.
// We render them in the prefix/suffix slots and scroll the container manually.
function getTabsScrollEl(): HTMLElement | null {
  return (requestTabsRef.value as any)?.$el?.querySelector('.v-x-scroll') ?? null
}
function scrollTabsLeft() {
  getTabsScrollEl()?.scrollBy({ left: -200, behavior: 'smooth' })
}
function scrollTabsRight() {
  getTabsScrollEl()?.scrollBy({ left: 200, behavior: 'smooth' })
}

// Tab context menu
const ctxMenuVisible = ref(false)
const ctxMenuX = ref(0)
const ctxMenuY = ref(0)
const ctxMenuTabKey = ref('')

const ctxMenuOptions = computed(() => {
  const all = tabs.all
  const idx = all.findIndex(t => t.key === ctxMenuTabKey.value)
  return [
    { label: t('requests.tabMenu.newRequest'),   key: 'new' },
    { label: t('requests.tabMenu.cloneRequest'), key: 'clone', disabled: all[idx]?.kind !== 'request' },
    { type: 'divider', key: 'd1' },
    { label: t('requests.tabMenu.close'),        key: 'close' },
    { label: t('requests.tabMenu.closeOthers'),  key: 'close-others',  disabled: all.length <= 1 },
    { label: t('requests.tabMenu.closeLeft'),    key: 'close-left',    disabled: idx <= 0 },
    { label: t('requests.tabMenu.closeRight'),   key: 'close-right',   disabled: idx < 0 || idx >= all.length - 1 },
    { label: t('requests.tabMenu.closeAll'),     key: 'close-all' },
  ]
})

function showTabContextMenu(event: MouseEvent, tabKey: string) {
  ctxMenuTabKey.value = tabKey
  ctxMenuX.value = event.clientX
  ctxMenuY.value = event.clientY
  ctxMenuVisible.value = false
  nextTick(() => { ctxMenuVisible.value = true })
}

function handleCtxMenuSelect(key: string) {
  ctxMenuVisible.value = false
  const targetKey = ctxMenuTabKey.value

  switch (key) {
    case 'new':
      emit('new-request')
      break

    case 'clone': {
      const source = tabs.byKey(targetKey)
      if (source?.kind === 'request') openRequest(cloneOf(source.request))
      break
    }

    case 'close':
      handleCloseTab(targetKey)
      break

    case 'close-others':
    case 'close-left':
    case 'close-right':
    case 'close-all':
      closeTabs(key, targetKey)
      break
  }
}

/** A copy of a request, named as a copy, that belongs to no collection yet. */
function cloneOf(request: ApiRequest): ApiRequest {
  const cloned = ApiRequest.copyOf(request)
  cloned.Name = (cloned.Name || t('requests.newRequest')) + ' (copy)'
  return cloned
}

/**
 * Asks before throwing away edits that were never written to the collection,
 * the same guard the application-close path applies.
 */
function confirmDiscard(content: string, discard: () => void): void {
  dialog.warning({
    title: t('requests.closeUnsavedTitle'),
    content,
    positiveText: t('requests.closeDiscard'),
    negativeText: t('common.cancel'),
    onPositiveClick: discard
  })
}

function handleCloseTab(key: string) {
  const tab = tabs.byKey(key)
  if (!tab) return

  const close = () => {
    // The tab may have closed some other way while the dialog was open.
    const current = tabs.byKey(key)
    if (current) tabs.close(current)
  }

  if (tabs.isDirty(tab)) {
    confirmDiscard(t('requests.closeUnsavedMessage', { name: tabTitle(tab) }), close)
    return
  }
  close()
}

/**
 * Closes several tabs from the context menu. Like closing one, it asks first
 * when any of them has edits that were never saved.
 */
function closeTabs(action: BulkClose, targetKey: string): void {
  const plan = planTabClose(action, tabs.all.map(tab => tab.key), targetKey)
  if (!plan) return

  const close = () => tabs.closeMany(plan)

  const unsaved = tabs.all.filter(tab => plan.close.has(tab.key) && tabs.isDirty(tab)).length
  if (!unsaved) {
    close()
    return
  }
  confirmDiscard(t('requests.closeUnsavedManyMessage', { count: unsaved }), close)
}

// --- Save & Send ---

function handleSave(tab: RequestTab): void {
  tabs.save(tab)
  emit('save', tab.request)
}

function handleSend(tab: RequestTab): void {
  if (tab.isLoading) return
  tabs.apply(tab)
  emit('send', tab.request)
}

function handleCancel(tab: RequestTab): void {
  if (!tab.isLoading) return
  emit('cancel', tab.request)
}

function handleSavePlan(tab: PlanTab): void {
  tabs.save(tab)
  emit('save-plan', tab)
}

function handleSaveSuite(tab: SuiteTab): void {
  tabs.save(tab)
  emit('save-suite', tab)
}

/** Runs a shortcut on the active tab, with the action for its kind. */
function withActiveTab(onRequest: (tab: RequestTab) => void, onPlan: (tab: PlanTab) => void, onSuite: (tab: SuiteTab) => void): void {
  const tab = tabs.active
  if (tab?.kind === 'request') onRequest(tab)
  else if (tab?.kind === 'plan') onPlan(tab)
  else if (tab?.kind === 'suite') onSuite(tab)
}

/**
 * Dispatches every keyboard shortcut.
 *
 * Handled at the window level so the bindings work regardless of which editor
 * or input has focus. Actions the workspace does not own (environments,
 * globals, the collection runner) are forwarded to the parent, which is where
 * that state lives.
 */
function onKeyDown(event: KeyboardEvent): void {
  const shortcut = matchShortcut(event)
  if (!shortcut) return

  event.preventDefault()

  switch (shortcut.action) {
    case 'send':
      withActiveTab(handleSend, tab => emit('run-plan', tab), tab => emit('run-suite', tab))
      return
    case 'save':
      withActiveTab(handleSave, handleSavePlan, handleSaveSuite)
      return
    case 'closeTab':
      if (tabs.activeKey) handleCloseTab(tabs.activeKey)
      return
    default:
      emit('action', shortcut.action)
  }
}

// --- Resizable split pane ---

const MIN_PANEL_WIDTH = 300 // px
const splitPane = new SplitPane({
  minWidth: MIN_PANEL_WIDTH,
  // Shortest the request or response pane may be dragged to when stacked.
  minHeight: 120,
  // Matches the .split-handle width.
  handleSize: 5,
})

// --- Stacked layout for narrow workspaces ---
// Side by side, each pane needs MIN_PANEL_WIDTH. When the workspace is
// narrower than that (a small window, or the assistant panel open), the
// panes stack instead of being clipped: the request above, the response below.
const workspaceRef = ref<HTMLElement | null>(null)
const workspaceWidth = ref(Number.POSITIVE_INFINITY)
const STACK_BELOW_WIDTH = MIN_PANEL_WIDTH * 2 + 40
const stacked = computed(() => workspaceWidth.value < STACK_BELOW_WIDTH)
let workspaceObserver: ResizeObserver | null = null

const onWindowResize = () => splitPane.resetWidth()

onMounted(() => {
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('keydown', onKeyDown)
  // The workspace's own width, not the window's: side panels take space too.
  if (workspaceRef.value) {
    workspaceObserver = new ResizeObserver(entries => {
      workspaceWidth.value = entries[0]?.contentRect.width ?? workspaceWidth.value
    })
    workspaceObserver.observe(workspaceRef.value)
  }
})

onUnmounted(() => {
  window.removeEventListener('resize', onWindowResize)
  window.removeEventListener('keydown', onKeyDown)
  workspaceObserver?.disconnect()
})

// --- Public API ---

function openRequest(request: ApiRequest): void {
  tabs.open(request)
}

function closeRequest(request: ApiRequest): void {
  tabs.drop(request)
}

function activeRequest(): ApiRequest | null {
  const tab = tabs.active
  if (tab?.kind !== 'request') return null
  // Snapshot the in-progress edits onto the request without marking it saved,
  // so the caller sees exactly what a send would produce.
  tabs.apply(tab)
  return tab.request
}

function definitionTab(item: ExecutionPlan | InvariantSuite) {
  return item instanceof InvariantSuite ? tabs.findSuite(item) : tabs.findPlan(item)
}

function hasUnsavedChanges(request: ApiRequest): boolean {
  const tab = tabs.find(request)
  return !!tab && tabs.isDirty(tab)
}

defineExpose<RequestWorkspaceExposed>({
  activeRequest,
  openRequests: () => tabs.requests(),
  openTabs: () => [...tabs.all],
  openPlan: (collection, plan) => tabs.openPlan(collection, plan),
  closePlan: plan => tabs.dropPlan(plan),
  adoptPlanName: plan => tabs.findPlan(plan)?.draft.adoptName(),
  closePlansOf: collection => {
    collection.ExecutionPlans.forEach(plan => tabs.dropPlan(plan))
    collection.InvariantSuites.forEach(suite => tabs.dropSuite(suite))
  },
  openSuite: (collection, suite) => tabs.openSuite(collection, suite),
  closeSuite: suite => tabs.dropSuite(suite),
  adoptSuiteName: suite => tabs.findSuite(suite)?.draft.adoptName(),
  hasUnsavedChanges,
  reloadRequest: request => tabs.reload(request),
  definitionDirty: item => {
    const tab = definitionTab(item)
    return !!tab && tabs.isDirty(tab)
  },
  reloadDefinition: item => definitionTab(item)?.draft.reload(),
  closeDefinition: item => (item instanceof InvariantSuite ? tabs.dropSuite(item) : tabs.dropPlan(item)),
  openRequest,
  closeRequest,
  setResponse: (request, response) => tabs.setResponse(request, response),
  setLoading: (request, loading) => tabs.setLoading(request, loading),
  unsavedTabCount: () => tabs.unsavedCount
})
</script>

<style scoped>
.request-workspace {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.empty-workspace {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
}

.request-tabs {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.tab-scroll-btn {
  padding: 0 4px;
  height: 100%;
  flex-shrink: 0;
}

/* Make n-tabs internals stretch to fill available height */
.request-tabs :deep(.n-tabs-pane-wrapper) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.request-tabs :deep(.n-tab-pane) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.request-tabs :deep(.n-tabs-tab__label) {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: inline-block;
}

.tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tab-swatch {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  flex-shrink: 0;
}

.unsaved-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background-color: v-bind('themeVars.warningColor');
  flex-shrink: 0;
}
</style>
