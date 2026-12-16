<script setup lang="ts">
/**
 * Assistant settings, in three tabs.
 *
 * Providers: every provider in a list, grouped by how it is paid for, each
 * with whether it is set up; the selected one's setup is shown beside it.
 * Approvals: whether runs and changes ask first. Other AI tools: the endpoint
 * for MCP clients outside Orpheus.
 *
 * Keys are sent to the main process once, on save, and never come back: this
 * dialog only ever sees a key's status and last four characters.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NModal, NButton, NInput, NInputNumber, NSelect, NSpace, NText, NAlert, NIcon, NRadioGroup, NRadio,
  NSwitch, NTag, NTabs, NTabPane, useDialog, useMessage, useThemeVars
} from 'naive-ui'
import { CopyIcon, SuccessIcon, ErrorIcon } from '../icons'
import {
  PROVIDER_GROUPS,
  isCliProvider,
  type AssistantProviderId,
  type AssistantSettings,
  type CliStatus,
  type IpcResult
} from '@shared/assistant/assistantSettings'
import { KEY_ENVIRONMENT_VARIABLES, KEYED_PROVIDERS, type KeyedProvider, type KeyStatus } from '@shared/assistant/apiKeys'
import { AssistantSettingsForm } from '../workspace/assistantSettingsForm'
import { planName, summarizeProvider } from '../assistant/providerStatus'
import { cliPlaces, nextCliStep } from '../assistant/cliSetup'

const visible = defineModel<boolean>('show', { required: true })
const props = defineProps<{ settings: AssistantSettings | null }>()
const emit = defineEmits<{ (e: 'saved', settings: AssistantSettings): void; (e: 'providers-changed'): void }>()

const { t } = useI18n()
const dialog = useDialog()
const toast = useMessage()
const theme = useThemeVars()

/**
 * The theme as CSS variables, set on the dialog's own content: the modal is
 * moved to the end of the page, out of reach of variables set on this
 * component's root, so `v-bind()` in the styles would not apply.
 */
const themeStyle = computed(() => ({
  '--s-action-color': theme.value.actionColor,
  '--s-divider-color': theme.value.dividerColor,
  '--s-font-family-mono': theme.value.fontFamilyMono,
  '--s-hover-color': theme.value.hoverColor,
  '--s-primary-color': theme.value.primaryColor,
  '--s-success-color': theme.value.successColor,
  '--s-text-color-3': theme.value.textColor3,
  '--s-warning-color': theme.value.warningColor
}))

const form = new AssistantSettingsForm({ invoke: (channel, ...args) => window.orpheus.ipc.invoke(channel, ...args) })
const tab = ref<'providers' | 'approvals' | 'external'>('providers')

watch(visible, async open => {
  if (!open) form.dispose()
  if (!open || !props.settings) return
  tab.value = 'providers'
  await form.open(props.settings)
})

// --- The selected provider ---

const selected = computed(() => form.selected)
const selectedStatus = computed(() => form.statusOf(selected.value))

const cliStatus = computed((): CliStatus | undefined => {
  const status = selectedStatus.value
  return status?.kind === 'cli' ? status.cli : undefined
})

const keyStatus = computed((): KeyStatus | undefined => {
  const status = selectedStatus.value
  return status?.kind === 'key' ? status.key : undefined
})

const cliStep = computed(() =>
  isCliProvider(selected.value) && cliStatus.value ? nextCliStep(selected.value, cliStatus.value) : undefined)

/** The selected CLI's WSL distribution; empty on this computer. */
const distro = computed(() => (form.draft && isCliProvider(selected.value) ? form.draft.cli[selected.value].wsl.distro : ''))

/** Where the selected CLI can run; none when this computer is the only place. */
const placeOptions = computed(() => {
  if (!isCliProvider(selected.value)) return []
  return cliPlaces(distro.value, form.distributions).map(place => ({
    label: place ? t('assistant.cli.wslDistro', { distro: place }) : t('assistant.cli.thisComputer'),
    value: place
  }))
})

onBeforeUnmount(() => form.dispose())

const keyedProvider = computed((): KeyedProvider | undefined =>
  (KEYED_PROVIDERS as readonly string[]).includes(selected.value) ? selected.value as KeyedProvider : undefined)

function summary(provider: AssistantProviderId): string {
  const s = summarizeProvider(form.statusOf(provider))
  return t(s.key, s.params ?? {})
}

function ready(provider: AssistantProviderId): boolean {
  return summarizeProvider(form.statusOf(provider)).ready
}

function describeKey(status: KeyStatus | undefined): string {
  if (!status) return ''
  if (status.needsReentry && status.source === 'none') return t('assistant.keys.needsReentry')
  if (status.source === 'stored') {
    return status.hint ? t('assistant.keys.storedHint', { hint: status.hint }) : t('assistant.keys.stored')
  }
  if (status.source === 'environment') {
    return t('assistant.keys.fromEnvironment', { variable: status.environmentVariable ?? '' })
  }
  return t('assistant.keys.notSet')
}

// --- Actions ---

async function saveKey(provider: KeyedProvider, allowInsecure = false): Promise<void> {
  const result = await form.saveKey(provider, allowInsecure)
  if (!result.ok && result.insecureStorage && !allowInsecure) {
    // Only on Linux without a secret store: spell out the trade-off and let the user decide.
    dialog.warning({
      title: t('assistant.keys.insecureTitle'),
      content: `${result.error} ${t('assistant.keys.insecureQuestion')}`,
      positiveText: t('assistant.keys.insecureAccept'),
      negativeText: t('common.cancel'),
      onPositiveClick: () => { void saveKey(provider, true) }
    })
    return
  }
  if (!result.ok) {
    toast.error(result.error)
    return
  }
  toast.success(t('assistant.keys.saved'))
  emit('providers-changed')
}

async function removeKey(provider: KeyedProvider): Promise<void> {
  await form.removeKey(provider)
  emit('providers-changed')
}

async function openTerminal(): Promise<void> {
  if (!cliStep.value?.action) return
  const result = await form.openTerminal(cliStep.value.action, () => emit('providers-changed'))
  if (!result.ok) toast.error(result.error)
}

async function recheckCli(): Promise<void> {
  reportCli(await form.recheckCli())
}

async function runCliIn(place: string): Promise<void> {
  reportCli(await form.runCliIn(place))
}

function reportCli(result: IpcResult<AssistantSettings> | null): void {
  if (result && !result.ok) toast.error(result.error)
  if (result?.ok) emit('saved', result.value)
}

async function save(): Promise<void> {
  const result = await form.save()
  if (!result.ok) {
    toast.error(result.error)
    return
  }
  emit('saved', result.value)
  visible.value = false
}

async function applyEndpoint(): Promise<void> {
  const result = await form.applyEndpoint()
  if (result && !result.ok) toast.error(result.error)
  if (result?.ok) emit('saved', result.value)
}

function setEndpointEnabled(enabled: boolean): void {
  if (!form.draft) return
  form.draft.external.enabled = enabled
  void applyEndpoint()
}

async function regenerateToken(): Promise<void> {
  await form.regenerateToken()
  toast.info(t('assistant.external.regenerated'))
}

async function copy(text: string | undefined): Promise<void> {
  if (!text) return
  await navigator.clipboard.writeText(text)
  toast.success(t('assistant.external.copied'))
}
</script>

<template>
  <n-modal v-model:show="visible" preset="card" :title="t('assistant.settings')" style="width: 780px; max-width: 95vw">
    <div v-if="form.draft" class="settings-body" :style="themeStyle">
    <n-tabs v-model:value="tab" type="line" animated>
      <!-- Providers: list on the left, the selected one's setup on the right -->
      <n-tab-pane name="providers" :tab="t('assistant.tabs.providers')">
        <div class="providers">
          <nav class="provider-list" :aria-label="t('assistant.tabs.providers')">
            <template v-for="group in PROVIDER_GROUPS" :key="group.group">
              <div class="group-label">{{ t(`assistant.groups.${group.group}`) }}</div>
              <button
                v-for="provider in group.providers"
                :key="provider"
                type="button"
                class="provider-item"
                :class="{ selected: selected === provider }"
                :aria-current="selected === provider"
                @click="form.select(provider)"
              >
                <span class="dot" :class="{ ready: ready(provider) }" aria-hidden="true" />
                <span class="provider-text">
                  <span class="provider-name">
                    {{ t(`assistant.providers.${provider}`) }}
                    <n-tag v-if="form.inUse === provider" size="tiny" :bordered="false" type="success">{{ t('assistant.inUse') }}</n-tag>
                  </span>
                  <span class="provider-status">{{ summary(provider) }}</span>
                </span>
              </button>
            </template>
          </nav>

          <section class="provider-detail">
            <n-text strong class="detail-title">{{ t(`assistant.providers.${selected}`) }}</n-text>
            <n-text depth="3" class="hint">{{ t(`assistant.about.${selected}`) }}</n-text>

            <!-- A CLI on the user's own subscription -->
            <template v-if="isCliProvider(selected)">
              <template v-if="placeOptions.length">
                <n-text depth="3" class="field-label">{{ t('assistant.cli.runsIn') }}</n-text>
                <n-select
                  :value="distro"
                  :options="placeOptions"
                  size="small"
                  :aria-label="t('assistant.cli.runsIn')"
                  @update:value="runCliIn"
                />
              </template>

              <ul class="checklist">
                <li>
                  <n-icon :class="cliStatus?.installed ? 'ok' : 'bad'"><SuccessIcon v-if="cliStatus?.installed" /><ErrorIcon v-else /></n-icon>
                  <span v-if="cliStatus?.installed">{{ t('assistant.cli.installed', { version: cliStatus.version || '?' }) }}</span>
                  <span v-else>{{ cliStatus ? t('assistant.status.notInstalled') : t('assistant.status.checking') }}</span>
                </li>
                <li v-if="cliStatus?.installed">
                  <n-icon :class="cliStatus.signedIn ? 'ok' : 'bad'"><SuccessIcon v-if="cliStatus.signedIn" /><ErrorIcon v-else /></n-icon>
                  <span v-if="cliStatus.signedIn">{{ cliStatus.plan ? t('assistant.status.readyPlan', { plan: planName(cliStatus.plan) }) : t('assistant.status.ready') }}</span>
                  <span v-else>{{ t('assistant.status.notSignedIn') }}</span>
                </li>
              </ul>

              <div v-if="cliStep" class="cli-step">
                <n-text>{{ t(cliStep.key, { provider: t(`assistant.providers.${selected}`), distro: cliStep.distro ?? '' }) }}</n-text>
                <n-text v-if="cliStatus?.error" depth="3" class="hint">{{ cliStatus.error }}</n-text>
                <div v-if="cliStep.action" class="row">
                  <n-button size="small" type="primary" :disabled="form.waiting" @click="openTerminal">
                    {{ t(`assistant.cliSetup.${cliStep.action}`) }}
                  </n-button>
                </div>
                <n-text v-if="form.waiting" depth="3" class="hint">{{ t('assistant.cliSetup.waiting') }}</n-text>
                <n-text v-else-if="cliStep.command" depth="3" class="hint">{{ t(cliStep.distro ? 'assistant.cliSetup.orRunWsl' : 'assistant.cliSetup.orRun', { command: cliStep.command, distro: cliStep.distro ?? '' }) }}</n-text>
              </div>

              <n-text depth="3" class="field-label">{{ t('assistant.cli.location') }}</n-text>
              <div class="row">
                <n-input
                  v-model:value="form.cliPath"
                  size="small"
                  clearable
                  class="grow"
                  :placeholder="cliStatus?.installed ? cliStatus.path : t('assistant.cli.pathPlaceholder')"
                  :aria-label="t('assistant.cli.pathLabel', { provider: t(`assistant.providers.${selected}`) })"
                />
                <n-button size="small" :loading="form.checking" @click="recheckCli">{{ t('assistant.cli.recheck') }}</n-button>
              </div>

              <details class="more">
                <summary>{{ t('assistant.cli.whatShared') }}</summary>
                <n-text depth="3" class="hint">{{ t('assistant.cli.hint') }}</n-text>
                <n-text depth="3" class="hint">{{ t('assistant.cli.privacy') }}</n-text>
              </details>
            </template>

            <!-- An API provider with its own key -->
            <template v-else-if="keyedProvider">
              <n-text class="key-status" :class="{ warn: keyStatus?.needsReentry || keyStatus?.insecure }">
                {{ describeKey(keyStatus) }}
                <template v-if="keyStatus?.insecure"> · {{ t('assistant.keys.insecure') }}</template>
              </n-text>
              <div class="row">
                <n-input
                  v-model:value="form.keyInput"
                  type="password"
                  size="small"
                  show-password-on="click"
                  class="grow"
                  :placeholder="t('assistant.keys.placeholder')"
                  :aria-label="t('assistant.keys.label', { provider: t(`assistant.providers.${keyedProvider}`) })"
                  :input-props="{ autocomplete: 'off', spellcheck: false }"
                  @keydown.enter="form.keyInput && saveKey(keyedProvider)"
                />
                <n-button size="small" :disabled="!form.keyInput.trim()" @click="saveKey(keyedProvider)">{{ t('common.save') }}</n-button>
                <n-button v-if="keyStatus?.source === 'stored' || keyStatus?.needsReentry" size="small" quaternary type="error" @click="removeKey(keyedProvider)">
                  {{ t('common.delete') }}
                </n-button>
              </div>
              <n-text depth="3" class="hint">
                {{ t('assistant.keys.environmentHint', { variable: KEY_ENVIRONMENT_VARIABLES[keyedProvider].join(' / ') }) }}
              </n-text>
              <n-text v-if="keyedProvider === 'gemini'" depth="3" class="hint">{{ t('assistant.providers.geminiFreeTier') }}</n-text>
            </template>

            <!-- Ollama, on this computer -->
            <template v-else>
              <ul class="checklist">
                <li>
                  <n-icon :class="ready('ollama') ? 'ok' : 'bad'"><SuccessIcon v-if="ready('ollama')" /><ErrorIcon v-else /></n-icon>
                  <span>{{ summary('ollama') }}</span>
                </li>
              </ul>
              <n-text depth="3" class="field-label">{{ t('assistant.ollamaHost') }}</n-text>
              <div class="row">
                <n-input v-model:value="form.draft.ollama.host" size="small" class="grow" :aria-label="t('assistant.ollamaHost')" />
                <n-button size="small" :loading="form.checking" @click="form.refreshStatuses">{{ t('assistant.cli.recheck') }}</n-button>
              </div>
              <n-text depth="3" class="field-label">{{ t('assistant.contextSize') }}</n-text>
              <n-input-number
                v-model:value="form.draft.ollama.contextSize" size="small" :min="2048" :step="2048"
                :aria-label="t('assistant.contextSize')" style="width: 160px"
              >
                <template #suffix>{{ t('assistant.tokensUnit') }}</template>
              </n-input-number>
            </template>
          </section>
        </div>
      </n-tab-pane>

      <!-- Approvals -->
      <n-tab-pane name="approvals" :tab="t('assistant.tabs.approvals')">
        <section>
          <n-text strong>{{ t('assistant.approvalLabel') }}</n-text>
          <n-radio-group v-model:value="form.draft.approvalMode" class="block">
            <n-space vertical :size="4">
              <n-radio value="ask">{{ t('assistant.approvalAsk') }}</n-radio>
              <n-radio value="allowAll">{{ t('assistant.approvalAllowAll') }}</n-radio>
            </n-space>
          </n-radio-group>
          <n-text depth="3" class="hint block">{{ t('assistant.approvalNote') }}</n-text>
        </section>
      </n-tab-pane>

      <!-- Other AI tools -->
      <n-tab-pane name="external" :tab="t('assistant.external.title')">
        <section>
          <n-text depth="3" class="hint">{{ t('assistant.external.hint') }}</n-text>
          <n-space align="center" justify="space-between" class="block">
            <n-space align="center" :size="8">
              <n-switch :value="form.draft.external.enabled" size="small" @update:value="setEndpointEnabled" />
              <n-text>{{ t('assistant.external.enable') }}</n-text>
            </n-space>
            <n-space align="center" :size="6">
              <n-text depth="3">{{ t('assistant.external.port') }}</n-text>
              <n-input-number
                v-model:value="form.draft.external.port" :min="1024" :max="65535" :show-button="false" size="small" style="width: 90px"
                @blur="applyEndpoint" @keyup.enter="applyEndpoint"
              />
            </n-space>
          </n-space>

          <n-alert v-if="form.external?.error" type="error" :show-icon="false" class="block">{{ form.external.error }}</n-alert>
          <template v-else-if="form.external?.running">
            <n-text depth="3" class="hint">{{ t('assistant.external.listening', { url: form.external.url }) }}</n-text>
            <div class="command">
              <code>{{ form.external.claudeCommand }}</code>
              <n-button size="tiny" quaternary :aria-label="t('assistant.external.copy')" @click="copy(form.external.claudeCommand)">
                <template #icon><n-icon><CopyIcon /></n-icon></template>
              </n-button>
            </div>
            <details class="more">
              <summary>{{ t('assistant.external.otherClients') }}</summary>
              <div class="command">
                <code>{{ form.external.jsonConfig }}</code>
                <n-button size="tiny" quaternary :aria-label="t('assistant.external.copy')" @click="copy(form.external.jsonConfig)">
                  <template #icon><n-icon><CopyIcon /></n-icon></template>
                </n-button>
              </div>
            </details>
            <n-alert v-if="!form.external.tokenPersisted" type="warning" :show-icon="false" class="block">{{ t('assistant.external.notPersisted') }}</n-alert>
            <n-text depth="3" class="hint">{{ t('assistant.external.approvalNote') }}</n-text>
            <n-button size="tiny" secondary class="block" @click="regenerateToken">{{ t('assistant.external.regenerate') }}</n-button>
          </template>
        </section>
      </n-tab-pane>
    </n-tabs>
    </div>

    <template #footer>
      <n-space justify="end">
        <n-button @click="visible = false">{{ t('common.cancel') }}</n-button>
        <n-button type="primary" :loading="form.saving" @click="save">{{ t('common.save') }}</n-button>
      </n-space>
    </template>
  </n-modal>
</template>

<style scoped>
/* The same height on every tab, so the dialog doesn't jump when switching. */
.settings-body { min-height: 420px; }
section { display: flex; flex-direction: column; gap: 6px; }
.hint { display: block; font-size: 12px; }
.block { margin-top: 6px; }
.field-label { font-size: 12px; margin-top: 8px; }

.providers {
  display: grid;
  grid-template-columns: 220px 1fr;
  gap: 16px;
  min-height: 340px;
}

.provider-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-right: 12px;
  border-right: 1px solid var(--s-divider-color);
}

.group-label {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--s-text-color-3);
  padding: 10px 8px 4px;
}
.group-label:first-child { padding-top: 0; }

.provider-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 4px;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.provider-item:hover { background: var(--s-hover-color); }
.provider-item.selected { background: var(--s-action-color); }
.provider-item:focus-visible { outline: 2px solid var(--s-primary-color); outline-offset: -2px; }

.dot {
  flex: none;
  width: 8px;
  height: 8px;
  margin-top: 6px;
  border-radius: 50%;
  border: 1.5px solid var(--s-text-color-3);
}
.dot.ready { background: var(--s-success-color); border-color: var(--s-success-color); }

.provider-text { display: flex; flex-direction: column; min-width: 0; }
.provider-name { display: inline-flex; align-items: center; gap: 6px; }
.provider-status { font-size: 12px; color: var(--s-text-color-3); }

.provider-detail { min-width: 0; }
.detail-title { font-size: 15px; }

.checklist {
  list-style: none;
  margin: 8px 0 2px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.checklist li { display: flex; align-items: center; gap: 6px; }
.checklist .ok { color: var(--s-success-color); }
.checklist .bad { color: var(--s-text-color-3); }

.row { display: flex; gap: 8px; align-items: center; }
.row .grow { flex: 1; min-width: 0; }

.key-status { font-size: 13px; margin-top: 8px; }

.cli-step {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
  padding: 10px 12px;
  border-radius: 4px;
  background: var(--s-action-color);
}
.key-status.warn { color: var(--s-warning-color); }

.command {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 4px;
  background: var(--s-action-color);
}

.command code {
  flex: 1;
  min-width: 0;
  font-family: var(--s-font-family-mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
  user-select: all;
}

.more summary {
  cursor: pointer;
  font-size: 12px;
  margin-top: 10px;
  color: var(--s-text-color-3);
}
.more .hint { margin-top: 4px; }
</style>
