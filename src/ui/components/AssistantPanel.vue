<script setup lang="ts">
/**
 * The assistant chat panel.
 *
 * Renders the event stream of the main-process chat session: streamed reply
 * text, the model's reasoning (collapsed), and each tool call with the exact
 * sanitized result the model saw. Runs still ask for approval through the
 * bridge's dialog. Script changes appear as cards under the tool call that
 * made them; changes from other MCP clients appear at the bottom.
 */
import { computed, h, nextTick, onMounted, onUnmounted, ref, watch, type VNodeChild } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton, NInput, NSelect, NText, NTooltip, NAlert, NSpin, NIcon, NTag, useMessage, useThemeVars, type SelectOption
} from 'naive-ui'
import { AddIcon, SettingsIcon, SuccessIcon, ErrorIcon, SendIcon, CloseIcon } from '../icons'
import AssistantSettingsDialog from './AssistantSettingsDialog.vue'
import AssistantChangeCard from './AssistantChangeCard.vue'
import { changeCards, IN_APP_CLIENT, type ChangeCard } from '../assistant/changes'
import { pendingPrompt, takePendingPrompt } from '../assistant/actions'
import { IpcChannel } from '@shared/types/ipc'
import {
  PROVIDER_GROUPS,
  isCliProvider,
  type AssistantModelOption,
  type AssistantProviderId,
  type AssistantSettings,
  type AssistantTurnOutcome
} from '@shared/assistant/assistantSettings'
import type { CostTier } from '@shared/assistant/llm/chatProvider'
import { ANTHROPIC_PRICES_AS_OF, GEMINI_PRICING_AS_OF, formatTokens } from '@shared/assistant/llm/modelCatalog'
import { renderMarkdown } from '../assistant/markdown'
import { summarizeProvider } from '../assistant/providerStatus'
import { nextCliStep } from '../assistant/cliSetup'
import { AssistantChat } from '../workspace/assistantChat'
import { AssistantModels } from '../workspace/assistantModels'

const props = defineProps<{
  /** False while the panel is collapsed; models load on first activation. */
  active: boolean
  /** Variables the assistant changed that are not reviewed yet, one line per store. */
  unreviewedVariables?: string[]
}>()

const emit = defineEmits<{
  (e: 'variables-reviewed'): void
}>()

const { t, te } = useI18n()
const theme = useThemeVars()

// --- Conversation ---

const scroller = ref<HTMLElement | null>(null)

function scrollToEnd(): void {
  nextTick(() => {
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

const chat = new AssistantChat({
  send: message => window.orpheus.ipc.invoke(IpcChannel.ASSISTANT_SEND, message) as Promise<AssistantTurnOutcome>,
  stop: () => { window.orpheus.ipc.invoke(IpcChannel.ASSISTANT_STOP) },
  reset: async () => { await window.orpheus.ipc.invoke(IpcChannel.ASSISTANT_RESET) },
  t: key => t(key),
  onGrow: scrollToEnd
})

/** Enter sends, Shift+Enter breaks the line. Kept from the window-level shortcuts. */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return
  event.stopPropagation()
  if (event.shiftKey) return
  event.preventDefault()
  if (!chat.busy) chat.send()
}

function toolLabel(name: string): string {
  const key = `assistant.tools.${name}`
  return te(key) ? t(key) : name
}

function toolArgs(args: Record<string, unknown>): string {
  const parts = Object.entries(args ?? {}).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
  return parts.join(', ')
}

/** Pretty-prints a tool result when it is JSON; clips very long output. */
function formatResult(result: string | undefined): string {
  if (!result) return ''
  let text = result
  try { text = JSON.stringify(JSON.parse(result), null, 2) } catch { /* not JSON */ }
  return text.length > 6000 ? `${text.slice(0, 6000)}\n…` : text
}

// --- Change cards ---

watch(() => changeCards.length, () => chat.linkCards(changeCards))

function cardById(id: number): ChangeCard | undefined {
  return changeCards.find(card => card.id === id)
}

/** Cards not shown under a tool call: other clients' changes, and any still waiting. */
const looseCards = computed(() => {
  const linked = chat.linkedCardIds
  return changeCards.filter(card => !linked.has(card.id) && (card.client !== IN_APP_CLIENT || card.status === 'pending'))
})

// --- Settings: provider and model ---

const models = new AssistantModels({ invoke: (channel, ...args) => window.orpheus.ipc.invoke(channel, ...args) })
const showSettings = ref(false)

/** Where the CLI in use runs, when there is a choice of place: "Codex (Ubuntu)". */
const runsIn = computed(() => {
  const provider = models.settings?.provider
  const place = provider && models.placeOf(provider)
  if (!provider || place === undefined) return undefined
  return `${t(`assistant.providers.${provider}`)} (${place || t('assistant.cli.thisComputer')})`
})

/** Grouped by how the user pays, each with whether it is set up. */
const providerOptions = computed(() => PROVIDER_GROUPS.map(({ group, providers }) => ({
  type: 'group' as const,
  key: group,
  label: t(`assistant.groups.${group}`),
  children: providers.map(provider => ({ label: t(`assistant.providers.${provider}`), value: provider }))
})))

function renderProviderLabel(option: SelectOption): VNodeChild {
  if (option.type === 'group') return String(option.label ?? '')
  const summary = summarizeProvider(models.statusOf(option.value as AssistantProviderId))
  return h('span', { class: 'model-label' }, [
    h('span', { class: 'model-label-name' }, String(option.label)),
    h('span', { class: ['model-label-facts', summary.ready ? '' : 'provider-not-ready'] }, t(summary.key, summary.params ?? {}))
  ])
}

/**
 * A CLI keeps its own history, which no other provider can continue, so
 * moving to or from one starts a new chat; the main process forgets the old
 * one at the same time.
 */
async function selectProvider(provider: AssistantProviderId): Promise<void> {
  const current = models.settings?.provider
  if (current && current !== provider && (isCliProvider(current) || isCliProvider(provider)) && chat.items.length) {
    await chat.newChat()
  }
  await models.selectProvider(provider)
}

/** A CLI moved into WSL or out of it can't continue its conversation there either. */
async function settingsSaved(next: AssistantSettings): Promise<void> {
  const current = models.settings
  const provider = current?.provider
  const moved = current && provider && isCliProvider(provider) && current.cli[provider].wsl.distro !== next.cli[provider].wsl.distro
  if (moved && chat.items.length) await chat.newChat()
  models.settingsSaved(next)
}

/** What the user still has to do before the CLI in use works; shown in place of the chat's hints. */
const cliStep = computed(() => {
  const provider = models.settings?.provider
  if (!provider || !isCliProvider(provider)) return undefined
  const status = models.statusOf(provider)
  return status?.kind === 'cli' ? nextCliStep(provider, status.cli) : undefined
})

const toast = useMessage()

async function openTerminal(): Promise<void> {
  if (!cliStep.value?.action) return
  const result = await models.openTerminal(cliStep.value.action)
  if (!result.ok) toast.error(result.error)
}

/** The vendor's main models first; older ones it tucks away go in a group after them. */
const modelOptions = computed(() => {
  const option = (m: AssistantModelOption) => ({ label: m.displayName || m.id, value: m.id, disabled: !m.supportsTools })
  const main = models.models.filter(m => !m.secondary).map(option)
  const more = models.models.filter(m => m.secondary).map(option)
  return more.length ? [...main, { type: 'group' as const, key: 'more', label: t('assistant.moreModels'), children: more }] : main
})

const costTagType: Record<CostTier, 'default' | 'success' | 'info' | 'warning' | 'error'> = {
  local: 'success', free: 'success', low: 'info', medium: 'warning', high: 'error', paid: 'warning', subscription: 'info'
}

function modelFacts(model: AssistantModelOption): string[] {
  const facts: string[] = []
  if (model.contextWindow) facts.push(t('assistant.meta.context', { n: formatTokens(model.contextWindow) }))
  if (model.price) facts.push(t('assistant.meta.price', { input: model.price.input, output: model.price.output }))
  if (model.details) facts.push(model.details)
  if (!model.supportsTools) facts.push(t('assistant.noToolSupport'))
  return facts
}

/**
 * Picker entries: name, cost tag, then facts. The facts are hidden in the
 * closed picker by CSS (see the unscoped style) so the name stays readable.
 */
function renderModelLabel(option: SelectOption): VNodeChild {
  const model = models.models.find(m => m.id === option.value)
  if (!model) return String(option.label ?? '')
  return h('span', { class: 'model-label' }, [
    h('span', { class: 'model-label-name' }, model.displayName || model.id),
    model.cost
      ? h(NTag, { size: 'tiny', bordered: false, type: costTagType[model.cost], class: `cost-${model.cost}` }, () => t(`assistant.cost.${model.cost}`))
      : null,
    h('span', { class: 'model-label-facts' }, modelFacts(model).join(' · '))
  ])
}

/**
 * The model the picker shows: only once it is in the loaded list. Shown
 * earlier, as just after switching providers, the picker would make up an
 * entry from the bare id and keep showing it after the list arrives.
 */
const shownModel = computed(() => (!cliStep.value && models.currentInfo ? models.current : null))

const selectedFacts = computed(() => {
  const model = models.currentInfo
  if (!model) return ''
  const facts = [model.id !== model.displayName ? model.id : '', ...modelFacts(model)]
  if (model.maxOutputTokens) facts.push(t('assistant.meta.output', { n: formatTokens(model.maxOutputTokens) }))
  if (model.price) facts.push(t('assistant.meta.pricesAsOf', { date: ANTHROPIC_PRICES_AS_OF }))
  if (model.cost === 'free' || model.cost === 'paid') facts.push(t('assistant.meta.googlePricing', { date: GEMINI_PRICING_AS_OF }))
  return facts.filter(Boolean).join(' · ')
})

watch(() => props.active, active => { if (active) models.initialize() }, { immediate: true })

/**
 * Sends a message queued by a one-click action. Waits for the settings to
 * load the first time the panel opens; if a turn is still running, the
 * message waits in the input box instead of interrupting it.
 */
watch(pendingPrompt, async text => {
  if (!text) return
  await models.initialize()
  const message = takePendingPrompt()
  if (!message) return
  if (chat.busy || !models.current) {
    chat.draft = message
    return
  }
  chat.send(message)
}, { immediate: true })

let removeListener: (() => void) | undefined
onMounted(() => {
  removeListener = window.orpheus.ipc.on(IpcChannel.ASSISTANT_EVENT, chat.onEvent)
})
onUnmounted(() => {
  removeListener?.()
  models.dispose()
})

const examples = computed(() => [t('assistant.example1'), t('assistant.example2'), t('assistant.example3')])
const canSend = computed(() => !!chat.draft.trim() && !chat.busy && !!models.current)
</script>

<template>
  <div class="assistant-panel">
    <div class="assistant-header">
      <div class="header-row">
        <n-text strong>{{ t('assistant.title') }}</n-text>
        <n-text v-if="runsIn" depth="3" class="runs-in" :title="runsIn">{{ runsIn }}</n-text>
        <span class="spacer" />
        <n-tooltip :delay="500">
          <template #trigger>
            <n-button size="small" quaternary circle :aria-label="t('assistant.settings')" @click="showSettings = true">
              <template #icon><n-icon><SettingsIcon /></n-icon></template>
            </n-button>
          </template>
          {{ t('assistant.settings') }}
        </n-tooltip>
        <n-tooltip :delay="500">
          <template #trigger>
            <n-button size="small" quaternary circle :disabled="chat.busy" :aria-label="t('assistant.newChat')" @click="chat.newChat()">
              <template #icon><n-icon><AddIcon /></n-icon></template>
            </n-button>
          </template>
          {{ t('assistant.newChat') }}
        </n-tooltip>
      </div>
      <div class="header-row">
        <n-select
          size="small"
          class="provider-select"
          :value="models.settings?.provider ?? null"
          :options="providerOptions"
          :render-label="renderProviderLabel"
          @update:show="(open: boolean) => { if (open) void models.loadStatuses() }"
          :consistent-menu-width="false"
          :menu-props="{ class: 'assistant-model-menu' }"
          :aria-label="t('assistant.provider')"
          :disabled="chat.busy || !models.settings"
          @update:value="selectProvider"
        />
        <n-select
          size="small"
          class="model-select"
          :value="shownModel"
          :options="modelOptions"
          :render-label="renderModelLabel"
          :consistent-menu-width="false"
          :menu-props="{ class: 'assistant-model-menu' }"
          :loading="models.loading"
          :placeholder="cliStep && models.settings
            ? t('assistant.cliSetup.noModels', { provider: t(`assistant.providers.${models.settings.provider}`) })
            : t('assistant.chooseModel')"
          :aria-label="t('assistant.model')"
          :disabled="chat.busy || !!cliStep"
          filterable
          @update:value="models.selectModel"
        />
      </div>
      <n-text v-if="selectedFacts && !cliStep" depth="3" class="model-facts" :title="selectedFacts">{{ selectedFacts }}</n-text>
    </div>

    <AssistantSettingsDialog v-model:show="showSettings" :settings="models.settings" @saved="settingsSaved" @providers-changed="models.recheck" />

    <!-- The CLI in use isn't ready: say what to do, and help do it -->
    <n-alert v-if="cliStep && models.settings" type="info" :show-icon="false" class="models-error cli-setup">
      <div>{{ t(cliStep.key, { provider: t(`assistant.providers.${models.settings.provider}`), distro: cliStep.distro ?? '' }) }}</div>
      <div class="cli-setup-actions">
        <n-button v-if="cliStep.action" size="tiny" type="primary" :disabled="models.waiting" @click="openTerminal">
          {{ t(`assistant.cliSetup.${cliStep.action}`) }}
        </n-button>
        <n-button size="tiny" secondary @click="models.recheck">{{ t('assistant.cli.recheck') }}</n-button>
      </div>
      <n-text v-if="models.waiting" depth="3" class="cli-setup-hint">{{ t('assistant.cliSetup.waiting') }}</n-text>
      <n-text v-else-if="cliStep.command" depth="3" class="cli-setup-hint">{{ t(cliStep.distro ? 'assistant.cliSetup.orRunWsl' : 'assistant.cliSetup.orRun', { command: cliStep.command, distro: cliStep.distro ?? '' }) }}</n-text>
    </n-alert>

    <n-alert v-else-if="models.error" type="warning" :show-icon="false" class="models-error">
      {{ models.error }}
      <n-button text size="tiny" type="primary" @click="showSettings = true">{{ t('assistant.openSettings') }}</n-button>
      ·
      <n-button text size="tiny" type="primary" @click="models.loadModels">{{ t('assistant.retry') }}</n-button>
    </n-alert>

    <n-alert v-if="unreviewedVariables?.length" type="warning" :show-icon="false" class="variables-review">
      {{ t('assistant.review.variables') }}
      <ul class="variables-review-list"><li v-for="line in unreviewedVariables" :key="line">{{ line }}</li></ul>
      <n-button size="tiny" secondary type="warning" @click="emit('variables-reviewed')">{{ t('assistant.review.markReviewed') }}</n-button>
    </n-alert>

    <div ref="scroller" class="assistant-messages">
      <div v-if="!chat.items.length && !looseCards.length" class="assistant-empty">
        <n-text depth="3">{{ t('assistant.emptyHint') }}</n-text>
        <n-button
          v-for="example in examples"
          :key="example"
          size="small"
          dashed
          class="example"
          :disabled="!models.current || !!cliStep"
          @click="chat.send(example)"
        >{{ example }}</n-button>
      </div>

      <template v-for="item in chat.items" :key="item.id">
        <div v-if="item.kind === 'user'" class="msg msg-user">{{ item.text }}</div>

        <div v-else-if="item.kind === 'assistant'" class="msg msg-assistant">
          <details v-if="item.thinking" class="thinking">
            <summary>{{ item.streaming && !item.text ? t('assistant.thinking') : t('assistant.reasoning') }}</summary>
            <pre>{{ item.thinking }}</pre>
          </details>
          <div class="markdown" v-html="renderMarkdown(item.text)" />
          <n-spin v-if="item.streaming && !item.text" :size="14" />
        </div>

        <details v-else-if="item.kind === 'tool'" class="msg msg-tool" :class="`tool-${item.status}`">
          <summary>
            <n-spin v-if="item.status === 'running'" :size="12" />
            <n-icon v-else-if="item.status === 'done'" :size="14" class="tool-icon-ok"><SuccessIcon /></n-icon>
            <n-icon v-else :size="14" class="tool-icon-error"><ErrorIcon /></n-icon>
            <span class="tool-name">{{ toolLabel(item.name) }}</span>
            <span v-if="toolArgs(item.args)" class="tool-args">{{ toolArgs(item.args) }}</span>
          </summary>
          <pre v-if="item.result" class="tool-result">{{ formatResult(item.result) }}</pre>
        </details>

        <n-alert v-else-if="item.kind === 'error'" type="error" :show-icon="false" class="msg">{{ item.text }}</n-alert>
        <div v-else class="msg msg-notice"><n-text depth="3">{{ item.text }}</n-text></div>
        <AssistantChangeCard v-if="item.kind === 'tool' && item.changeId && cardById(item.changeId)" :card="cardById(item.changeId)!" />
      </template>

      <AssistantChangeCard v-for="card in looseCards" :key="`card-${card.id}`" :card="card" />
    </div>

    <div class="assistant-input">
      <n-input
        v-model:value="chat.draft"
        type="textarea"
        :autosize="{ minRows: 2, maxRows: 8 }"
        :placeholder="t('assistant.placeholder')"
        :aria-label="t('assistant.placeholder')"
        @keydown="onKeydown"
      />
      <div class="input-footer">
        <n-text depth="3" class="usage">
          <template v-if="chat.tokens.cached">{{ t('assistant.tokensCached', { input: chat.tokens.input.toLocaleString(), cached: chat.tokens.cached.toLocaleString(), output: chat.tokens.output.toLocaleString() }) }}</template>
          <template v-else-if="chat.tokens.input || chat.tokens.output">{{ t('assistant.tokens', { input: chat.tokens.input.toLocaleString(), output: chat.tokens.output.toLocaleString() }) }}</template>
        </n-text>
        <n-button v-if="chat.busy" size="small" type="error" secondary @click="chat.stop()">
          <template #icon><n-icon><CloseIcon /></n-icon></template>
          {{ t('assistant.stop') }}
        </n-button>
        <n-button v-else size="small" type="primary" :disabled="!canSend" @click="chat.send()">
          <template #icon><n-icon><SendIcon /></n-icon></template>
          {{ t('assistant.send') }}
        </n-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.assistant-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.assistant-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px 10px;
  border-bottom: 1px solid v-bind('theme.dividerColor');
}

.header-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.spacer { flex: 1; }

.model-facts {
  font-size: 11px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.runs-in {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.provider-select {
  width: 136px;
  flex-shrink: 0;
}

.model-select {
  flex: 1;
  min-width: 0;
}

.models-error {
  margin: 8px 12px 0;
  font-size: 12px;
}

.cli-setup-actions { display: flex; gap: 6px; margin-top: 6px; }
.cli-setup-hint { display: block; margin-top: 6px; font-size: 11px; }

.assistant-messages {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.assistant-empty {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 24px;
}

.example {
  justify-content: flex-start;
  white-space: normal;
  height: auto;
  padding: 6px 10px;
  text-align: left;
}

.msg {
  font-size: 13px;
  line-height: 1.55;
  word-break: break-word;
}

.msg-user {
  align-self: flex-end;
  max-width: 88%;
  padding: 8px 12px;
  border-radius: 12px 12px 2px 12px;
  background: v-bind('theme.primaryColor');
  color: v-bind('theme.baseColor');
  white-space: pre-wrap;
}

.msg-assistant .markdown :deep(p) { margin: 0 0 8px; }
.msg-assistant .markdown :deep(p:last-child) { margin-bottom: 0; }
.msg-assistant .markdown :deep(ul),
.msg-assistant .markdown :deep(ol) { margin: 0 0 8px; padding-left: 20px; }
.msg-assistant .markdown :deep(h4),
.msg-assistant .markdown :deep(h5),
.msg-assistant .markdown :deep(h6) { margin: 8px 0 4px; font-size: 13px; }
.msg-assistant .markdown :deep(code) {
  font-family: v-bind('theme.fontFamilyMono');
  font-size: 12px;
  padding: 1px 4px;
  border-radius: 3px;
  background: v-bind('theme.actionColor');
}
.msg-assistant .markdown :deep(pre) {
  margin: 0 0 8px;
  padding: 8px;
  border-radius: 4px;
  overflow-x: auto;
  background: v-bind('theme.actionColor');
}
.msg-assistant .markdown :deep(pre code) { padding: 0; background: none; }

.thinking summary,
.msg-tool summary {
  cursor: pointer;
  user-select: none;
  font-size: 12px;
  color: v-bind('theme.textColor3');
}

.thinking pre,
.tool-result {
  margin: 6px 0 0;
  padding: 8px;
  max-height: 260px;
  overflow: auto;
  font-family: v-bind('theme.fontFamilyMono');
  font-size: 11px;
  white-space: pre-wrap;
  border-radius: 4px;
  background: v-bind('theme.actionColor');
}

.msg-tool {
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid v-bind('theme.dividerColor');
}

.msg-tool summary {
  display: flex;
  align-items: center;
  gap: 6px;
  list-style: none;
}

.variables-review {
  margin: 0 12px 6px;
  font-size: 12px;
}

.variables-review-list {
  margin: 4px 0 6px;
  padding-left: 18px;
}

.tool-name { color: v-bind('theme.textColor2'); font-weight: 500; flex-shrink: 0; white-space: nowrap; }
.tool-args {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: v-bind('theme.fontFamilyMono');
}
.tool-icon-ok { color: v-bind('theme.successColor'); }
.tool-icon-error { color: v-bind('theme.errorColor'); }

.msg-notice { text-align: center; font-size: 12px; }

.assistant-input {
  padding: 10px 12px;
  border-top: 1px solid v-bind('theme.dividerColor');
}

.input-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 6px;
}

.usage { font-size: 11px; }

</style>

<!-- Unscoped: the picker's menu is rendered outside this component. -->
<style>
.model-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-width: 0;
}

.model-label-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-label-facts {
  font-size: 11px;
  opacity: 0.6;
  white-space: nowrap;
}

.provider-not-ready { font-style: italic; }

/* Every model of a CLI is on the subscription: say so once, on the chosen model, not on each entry. */
.assistant-model-menu .cost-subscription { display: none; }

/* In the closed picker only the name and cost tag show; facts are listed below it. */
.n-base-selection .model-label-facts { display: none; }

.assistant-model-menu { min-width: 300px; max-width: 520px; }
</style>
