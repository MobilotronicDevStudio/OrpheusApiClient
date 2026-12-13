<template>
  <div class="request-editor">
    <n-alert
      v-if="tab.request.AssistantEdited"
      type="warning"
      :show-icon="true"
      class="assistant-review"
    >
      {{ t('assistant.review.banner') }}
      <n-button size="tiny" secondary type="warning" class="assistant-review-button" @click="emit('assistant-reviewed')">
        {{ t('assistant.review.markReviewed') }}
      </n-button>
    </n-alert>
    <!-- Verb + URL bar -->
    <div class="url-bar">
      <n-select
        :value="tab.form.verb"
        :options="methodOptions"
        :render-label="renderMethodLabel"
        style="width: 130px; flex-shrink: 0;"
        @update:value="(v: ApiHttpVerb) => tab.form.verb = v"
      ><template #arrow><ChevronDownIcon /></template></n-select>
      <UrlBar
        :model-value="tab.form.url"
        :var-map="varMap"
        :suggestions="mergedSuggestions"
        @update:model-value="(v: string) => tab.form.url = v"
      />
      <n-tooltip trigger="hover">
        <template #trigger>
          <n-button
            v-if="tab.isLoading"
            type="error"
            @click="emit('cancel')"
            style="padding: 0 10px;"
          >
            <n-icon :component="ErrorIcon" :size="16" />
          </n-button>
          <n-button v-else type="primary" @click="emit('send')" style="padding: 0 10px;">
            <n-icon :component="SendIcon" :size="16" />
          </n-button>
        </template>
        {{ tab.isLoading ? t('tooltips.cancel') : t('tooltips.send') }}
      </n-tooltip>
      <n-tooltip trigger="hover">
        <template #trigger>
          <n-button @click="emit('save')" style="padding: 0 10px;">
            <n-icon :component="SaveIcon" :size="16" />
          </n-button>
        </template>
        {{ t('tooltips.save') }}
      </n-tooltip>
      <n-tooltip trigger="hover">
        <template #trigger>
          <n-button @click="emit('action', 'generateSnippet')" style="padding: 0 10px;">
            <n-icon :component="CodeIcon" :size="16" />
          </n-button>
        </template>
        {{ t('snippets.generate') }}
      </n-tooltip>
    </div>

    <!-- Split pane: request properties (left) | response (right) -->
    <div class="split-container" :class="{ stacked }">
      <div class="split-left" :style="stacked ? { height: splitPane.topPercent + '%' } : { width: splitPane.leftPercent + '%' }">
        <n-tabs type="line" animated size="small" class="property-tabs">
          <!-- Variables -->
          <n-tab-pane :name="t('requests.tabs.variables')" :tab="t('requests.tabs.variables')">
            <n-scrollbar class="property-pane-scroll">
              <KeyValueEditor v-model="tab.form.variables" :suggestions="mergedSuggestions" />
            </n-scrollbar>
          </n-tab-pane>

          <!-- Query Params -->
          <n-tab-pane :name="t('requests.tabs.queryParams')" :tab="t('requests.tabs.queryParams')">
            <n-scrollbar class="property-pane-scroll">
              <KeyValueEditor v-model="tab.form.queryParams" :suggestions="mergedSuggestions" />
            </n-scrollbar>
          </n-tab-pane>

          <!-- Auth -->
          <n-tab-pane :name="t('requests.tabs.auth')" :tab="t('requests.tabs.auth')">
            <n-scrollbar class="property-pane-scroll">
              <AuthEditor
                :config="tab.form.auth"
                :inherited-from="inheritedAuthSource"
                @update:config="(next: AuthConfig) => tab.form.auth = next"
              />
            </n-scrollbar>
          </n-tab-pane>

          <!-- Headers -->
          <n-tab-pane :name="t('requests.tabs.headers')" :tab="t('requests.tabs.headers')">
            <n-scrollbar class="property-pane-scroll">
              <KeyValueEditor v-model="tab.form.headers" :suggestions="mergedSuggestions" />
            </n-scrollbar>
          </n-tab-pane>

          <!-- Body -->
          <n-tab-pane :name="t('requests.tabs.body')" :tab="t('requests.tabs.body')">
            <n-scrollbar class="property-pane-scroll body-pane-scroll">
              <VersionBar :list="mapper.bodyVersions" :set="tab.form.body" kind="body" />

              <!-- Body editor for selected version -->
              <template v-if="currentBody">
                <n-form label-placement="left" label-width="auto" size="small" class="body-editor-form">
                  <n-form-item :label="t('body.type')">
                    <n-select
                      :value="currentBody!.bodyType"
                      :options="bodyTypeOptions"
                      @update:value="(v: ApiBodyType) => currentBody!.bodyType = v"
                    ><template #arrow><ChevronDownIcon /></template></n-select>
                  </n-form-item>

                  <template v-if="currentBody!.bodyType === ApiBodyType.FORM_URLENCODED || currentBody!.bodyType === ApiBodyType.FORM_DATA">
                    <KeyValueEditor v-model="currentBody!.formData" />
                  </template>

                  <template v-if="currentBody!.bodyType === ApiBodyType.RAW || currentBody!.bodyType === ApiBodyType.JSON || currentBody!.bodyType === ApiBodyType.XML">
                    <CodeEditor
                      v-model="currentBody!.rawContent"
                      :language="currentBody!.bodyType === ApiBodyType.JSON ? 'json' : currentBody!.bodyType === ApiBodyType.XML ? 'xml' : 'auto'"
                      :placeholder="bodyPlaceholder(currentBody!.bodyType)"
                      fill
                    />
                  </template>

                  <template v-if="currentBody!.bodyType === ApiBodyType.NONE">
                    <n-text depth="3">{{ t('body.none') }}</n-text>
                  </template>
                  <template v-if="currentBody!.bodyType === ApiBodyType.BINARY">
                    <n-text depth="3">{{ t('body.binary') }}</n-text>
                  </template>
                </n-form>
              </template>
              <template v-else>
                <n-text depth="3">{{ t('body.noVersions') }}</n-text>
              </template>
            </n-scrollbar>
          </n-tab-pane>

          <!-- Scripts -->
          <n-tab-pane :name="t('requests.tabs.scripts')" :tab="t('requests.tabs.scripts')">
            <div class="scripts-container">
              <!-- Script versions: the pre-request and test scripts are versioned together -->
              <VersionBar :list="mapper.scriptVersions" :set="tab.form.scripts" kind="script" class="script-version-bar" />
              <n-tabs type="line" animated size="small" class="script-tabs">
              <!-- Pre-request script -->
              <n-tab-pane :name="t('scripts.preRequest')" :tab="t('scripts.preRequest')">
                <div class="script-tab-content">
                  <ScriptEditor
                    v-model="currentScripts.preRequestScript"
                    fill
                    :runtime-error="scriptRuntimeError(tab.response?.preRequestScriptResult, tab.isLoading)"
                  />
                </div>
              </n-tab-pane>

              <!-- Post-request script -->
              <n-tab-pane :name="t('scripts.postRequest')" :tab="t('scripts.postRequest')">
                <div class="script-tab-content">
                  <ScriptEditor
                    v-model="currentScripts.postRequestScript"
                    fill
                    :runtime-error="scriptRuntimeError(tab.response?.testScriptResult, tab.isLoading)"
                  />
                </div>
              </n-tab-pane>
              </n-tabs>
            </div>
          </n-tab-pane>

          <!-- Options -->
          <n-tab-pane :name="t('requests.tabs.options')" :tab="t('requests.tabs.options')">
            <n-scrollbar class="property-pane-scroll">
              <n-form label-placement="left" label-width="auto" size="small">
                <n-form-item :label="t('options.verifySSL')">
                  <n-switch v-model:value="tab.form.verifySSL" />
                  <n-text depth="3" class="option-hint">{{ t('options.verifySSLHint') }}</n-text>
                </n-form-item>
                <n-form-item :label="t('options.timeout')">
                  <n-input-number
                    v-model:value="tab.form.timeoutMs"
                    :min="0"
                    :step="1000"
                    style="width: 160px;"
                  />
                  <n-text depth="3" class="option-hint">{{ t('options.timeoutHint') }}</n-text>
                </n-form-item>
                <n-form-item :label="t('options.maxResponseSize')">
                  <n-input-number
                    v-model:value="tab.form.maxResponseMB"
                    :min="0"
                    :step="10"
                    style="width: 160px;"
                  />
                  <n-text depth="3" class="option-hint">{{ t('options.maxResponseSizeHint') }}</n-text>
                </n-form-item>
              </n-form>
            </n-scrollbar>
          </n-tab-pane>
        </n-tabs>
      </div>

      <!-- Resizable splitter bar -->
      <div
        class="split-handle"
        @mousedown="splitPane.startResize($event, stacked)"
      />

      <div class="split-right" :style="stacked ? { height: (100 - splitPane.topPercent) + '%' } : { width: (100 - splitPane.leftPercent) + '%' }">
        <ResponseViewer
          :response="tab.response"
          :loading="tab.isLoading"
          assistant-actions
          @assistant-action="(action: ResponseAction) => emit('assistant-action', action)"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, h, type VNodeChild } from 'vue'
import {
  NSelect, NButton, NForm, NFormItem, NText, NScrollbar, NTooltip,
  NIcon, NSwitch, NInputNumber, NAlert, NTabs, NTabPane,
  useThemeVars,
  type SelectOption
} from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { SendIcon, SaveIcon, ErrorIcon, CodeIcon, ChevronDownIcon } from '../icons'
import { ApiHttpVerb } from '@shared/models/api/apiHttpVerb'
import { ApiBodyType } from '@shared/models/api/apiBodyType'
import type { AuthConfig } from '@shared/authentication/authConfig'
import { normalizeVariableName, type VariableSuggestion } from '@shared/api/variableScopes'
import type { ScriptResult } from '@shared/scripting/scriptContext'
import { verbColors } from '../verbColors'
import type { ResponseAction } from '../assistant/actions'
import type { ShortcutAction } from '../shortcuts'
import type { RequestFormMapper } from '../workspace/requestForm'
import type { RequestTab } from '../workspace/workspaceTabs'
import type { SplitPane } from '../workspace/splitPane'
import UrlBar from './UrlBar.vue'
import AuthEditor from './AuthEditor.vue'
import KeyValueEditor from './KeyValueEditor.vue'
import CodeEditor, { type RuntimeError } from './CodeEditor.vue'
import ScriptEditor from './ScriptEditor.vue'
import ResponseViewer from './ResponseViewer.vue'
import VersionBar from './VersionBar.vue'

/**
 * One request tab: the method and URL bar, the request's properties, and its
 * response beside them, or below when the workspace is narrow.
 */
const props = defineProps<{
  tab: RequestTab
  mapper: RequestFormMapper
  /** Variables from every scope; the tab's own request variables are merged on top. */
  suggestions: VariableSuggestion[]
  /** What an inheriting request would pick up, for the auth editor's hint. */
  inheritedAuthSource: string | null
  /** Shared by every tab, so the panes keep their size from tab to tab. */
  splitPane: SplitPane
  stacked: boolean
}>()

const emit = defineEmits<{
  (e: 'save'): void
  (e: 'send'): void
  (e: 'cancel'): void
  (e: 'action', action: ShortcutAction): void
  (e: 'assistant-reviewed'): void
  (e: 'assistant-action', action: ResponseAction): void
}>()

const { t } = useI18n()
const themeVars = useThemeVars()

/**
 * Autocomplete entries for the tab: the scopes given plus its own request
 * variables, which sit at the top of the resolution order.
 */
const mergedSuggestions = computed<VariableSuggestion[]>(() => {
  const byName = new Map<string, VariableSuggestion>()
  for (const suggestion of props.suggestions) {
    byName.set(suggestion.name, suggestion)
  }
  for (const row of props.tab.form.variables) {
    const name = normalizeVariableName(row.key)
    if (name) byName.set(name, { name, scope: 'request', value: row.value })
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
})

/**
 * Values the URL bar highlights and shows in tooltips. Built from the same
 * merged scopes as autocomplete, so globals and collection variables resolve
 * here exactly as they do when the request is sent.
 */
const varMap = computed<Record<string, string>>(() =>
  Object.fromEntries(mergedSuggestions.value.map(suggestion => [suggestion.name, suggestion.value]))
)

const methodOptions = computed(() => [
  { label: t('httpMethods.GET'), value: ApiHttpVerb.GET },
  { label: t('httpMethods.POST'), value: ApiHttpVerb.POST },
  { label: t('httpMethods.PUT'), value: ApiHttpVerb.PUT },
  { label: t('httpMethods.PATCH'), value: ApiHttpVerb.PATCH },
  { label: t('httpMethods.DELETE'), value: ApiHttpVerb.DELETE },
  { label: t('httpMethods.HEAD'), value: ApiHttpVerb.HEAD },
  { label: t('httpMethods.OPTIONS'), value: ApiHttpVerb.OPTIONS }
])

function renderMethodLabel(option: SelectOption): VNodeChild {
  return h(
    'span',
    {
      style: {
        color: verbColors[option.value as ApiHttpVerb],
        fontWeight: 'bold',
        fontSize: '12px'
      }
    },
    option.label as string
  )
}

const bodyTypeOptions = computed(() => [
  { label: t('body.none'), value: ApiBodyType.NONE },
  { label: t('body.json'), value: ApiBodyType.JSON },
  { label: t('body.xml'), value: ApiBodyType.XML },
  { label: t('body.raw'), value: ApiBodyType.RAW },
  { label: t('body.formUrlEncoded'), value: ApiBodyType.FORM_URLENCODED },
  { label: t('body.formData'), value: ApiBodyType.FORM_DATA },
  { label: t('body.binary'), value: ApiBodyType.BINARY }
])

function bodyPlaceholder(bodyType: ApiBodyType): string {
  if (bodyType === ApiBodyType.JSON) return '{\n  "key": "value"\n}'
  if (bodyType === ApiBodyType.XML) return '<root>\n  <element>value</element>\n</root>'
  return ''
}

/** The body version the tab shows and edits, if it has one. */
const currentBody = computed(() => props.mapper.bodyVersions.current(props.tab.form.body))

/** The script version the tab shows and edits. There is always one. */
const currentScripts = computed(() => props.mapper.scriptVersions.current(props.tab.form.scripts)!)

/**
 * A failed script as the editor marks it; null while loading, without a
 * result, or when the script succeeded.
 */
function scriptRuntimeError(result: ScriptResult | undefined, isLoading: boolean): RuntimeError | null {
  if (isLoading || !result || result.success) return null
  return {
    line: result.errorLine ?? 1,
    col: result.errorColumn,
    message: result.error ?? 'Unknown error',
  }
}
</script>

<style scoped>
.request-editor {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.script-version-bar {
  margin-bottom: 4px;
}

.assistant-review {
  margin-bottom: 8px;
}

.assistant-review-button {
  margin-left: 8px;
}

.url-bar {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 8px 0;
  flex-shrink: 0;
}

.split-container {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  margin-top: 4px;
}

.split-left {
  min-width: 300px;
  flex-shrink: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/* Make property-tabs internals also stretch */
.property-tabs {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.property-tabs :deep(.n-tabs-pane-wrapper) {
  flex: 1;
  min-height: 0;
}

.property-tabs :deep(.n-tab-pane) {
  height: 100%;
}

.property-pane-scroll {
  height: 100%;
}

.body-pane-scroll :deep(.n-scrollbar-content) {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.split-handle {
  width: 5px;
  cursor: col-resize;
  background: transparent;
  flex-shrink: 0;
  position: relative;
  transition: background-color 0.15s;
}

.split-handle:hover,
.split-handle:active {
  background-color: v-bind('themeVars.primaryColor');
}

.split-handle::after {
  content: '';
  position: absolute;
  top: 0;
  left: -3px;
  right: -3px;
  bottom: 0;
}

.split-right {
  min-width: 300px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  padding-left: 8px;
}

/* Narrow workspace: request above, response below. */
.split-container.stacked {
  flex-direction: column;
}

.split-container.stacked .split-left,
.split-container.stacked .split-right {
  width: 100%;
  min-width: 0;
  min-height: 0;
}

.split-container.stacked .split-right {
  padding-left: 0;
  padding-top: 4px;
}

.split-container.stacked .split-handle {
  width: auto;
  height: 5px;
  cursor: row-resize;
}

.split-container.stacked .split-handle::after {
  left: 0;
  right: 0;
  top: -3px;
  bottom: -3px;
}

.body-editor-form {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  height: 95%;
}

.body-editor-form :deep(.n-form-item) {
  flex-shrink: 0;
}

.scripts-container {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.script-tabs {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.script-tabs :deep(.n-tabs-pane-wrapper) {
  flex: 1;
  min-height: 0;
}

.script-tabs :deep(.n-tab-pane) {
  height: 100%;
}

.script-tab-content {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.option-hint {
  margin-left: 10px;
  font-size: 12px;
}
</style>
