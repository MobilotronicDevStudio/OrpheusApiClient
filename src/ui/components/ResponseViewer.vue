<template>
  <div class="response-viewer">
    <!-- Loading state -->
    <div v-if="loading" class="response-loading">
      <n-spin size="medium" />
      <span class="response-loading-text">{{ t('response.sending') }}</span>
    </div>

    <!-- Empty state -->
    <div v-else-if="!response" class="response-empty">
      <n-empty :description="t('requests.noResponse')">
        <template #icon>
          <n-icon :component="ResponseIllustration" size="48" />
        </template>        
      </n-empty>

    </div>

    <!-- Response display -->
    <template v-else>
      <!-- Status bar -->
      <div class="response-status-bar">
        <n-tag :type="statusTagType" size="small" :bordered="false" strong>
          {{ response.status }} {{ response.statusText }}
        </n-tag>
        <span v-if="response.durationMs !== undefined" class="response-meta">
          {{ response.durationMs.toFixed(2) }} ms
        </span>
        <span v-if="displayBodySize" class="response-meta">
          {{ displayBodySize }}
        </span>
        <div class="response-actions">
          <n-button
            v-if="!isBinary"
            quaternary
            size="tiny"
            :title="t('response.copyBody')"
            @click="copyBodyToClipboard"
          >
            <template #icon><n-icon :component="CopyIcon" size="14" /></template>
          </n-button>
          <n-button
            quaternary
            size="tiny"
            :title="t('response.saveToFile')"
            @click="saveResponseToFile"
          >
            <template #icon><n-icon :component="DownloadIcon" size="14" /></template>
          </n-button>
        </div>
      </div>

      <!-- One-click assistant actions -->
      <div v-if="assistantActions" class="assistant-actions">
        <n-button v-if="!response.success" size="tiny" secondary type="warning" @click="emit('assistant-action', 'explain')">
          <template #icon><n-icon :component="SparkleIcon" size="14" /></template>
          {{ t('assistantActions.explain') }}
        </n-button>
        <n-button v-if="response.status > 0" size="tiny" secondary @click="emit('assistant-action', 'tests')">
          <template #icon><n-icon :component="SparkleIcon" size="14" /></template>
          {{ t('assistantActions.tests') }}
        </n-button>
        <n-button v-if="hasJsonBody" size="tiny" secondary @click="emit('assistant-action', 'contract')">
          <template #icon><n-icon :component="SparkleIcon" size="14" /></template>
          {{ t('assistantActions.contract') }}
        </n-button>
      </div>

      <!-- Error alert -->
      <n-alert
        v-if="response.error"
        type="error"
        :title="t('response.error')"
        size="small"
        class="response-error-alert"
        :show-icon="true"
      >
        {{ response.error }}
      </n-alert>

      <!-- Body + Headers + Cookies + Metrics tabs -->
      <n-tabs type="line" animated size="small" class="response-tabs">
        <!-- Body tab -->
        <n-tab-pane name="body" :tab="t('response.body')">
          <div class="response-body-pane">
            <div v-if="isBinary" class="binary-placeholder">
              <n-icon :component="FileUnknownIcon" size="40" />
              <p class="binary-placeholder-text">
                {{ t('response.binaryResponse', { type: contentType || 'unknown', size: displayBodySize }) }}
              </p>
              <p class="binary-placeholder-hint">{{ t('response.downloadToView') }}</p>
              <n-button size="small" @click="saveResponseToFile">
                <template #icon><n-icon :component="DownloadIcon" size="16" /></template>
                {{ t('response.saveToFile') }}
              </n-button>
            </div>
            <n-tabs
              v-else
              type="line"
              animated
              size="small"
              v-model:value="activeBodyFormat"
              class="response-body-format-tabs"
            >
              <template v-if="!isImage">
                <n-tab-pane name="pretty" :tab="t('response.pretty')">
                  <div class="response-code-pane">
                    <CodeEditor
                      :model-value="prettyBody"
                      :language="detectedLanguage"
                      :readonly="true"
                      :fill="true"
                    />
                  </div>
                </n-tab-pane>
                <n-tab-pane name="raw" :tab="t('response.raw')">
                  <div class="response-code-pane">
                    <CodeEditor
                      :model-value="rawBody"
                      language="text"
                      :readonly="true"
                      :fill="true"
                    />
                  </div>
                </n-tab-pane>
              </template>
              <n-tab-pane v-if="isImage" name="preview" :tab="t('response.preview')">
                <div class="image-preview-container">
                  <img :src="imageDataUrl" class="image-preview" :alt="t('response.preview')" />
                </div>
              </n-tab-pane>
            </n-tabs>
          </div>
        </n-tab-pane>

        <!-- Headers tab -->
        <n-tab-pane name="headers" :tab="`${t('response.headers')} (${headerCount})`">
          <n-scrollbar class="headers-scrollbar">
            <div class="headers-list">
              <div
                v-for="([key, value], i) in headerEntries"
                :key="i"
                class="header-row"
              >
                <span class="header-key">{{ key }}</span>
                <span class="header-value">{{ value }}</span>
                <n-button
                  quaternary
                  size="tiny"
                  class="header-copy-btn"
                  :title="t('response.copyValue')"
                  @click="copyToClipboard(value)"
                >
                  <template #icon><n-icon :component="CopyIcon" size="14" /></template>
                </n-button>
              </div>
              <div v-if="headerCount === 0" class="headers-empty">
                <n-text depth="3">{{ t('response.noHeaders') }}</n-text>
              </div>
            </div>
          </n-scrollbar>
        </n-tab-pane>

        <!-- Cookies tab -->
        <n-tab-pane name="cookies" :tab="`${t('response.cookies')} (${cookieCount})`">
          <n-scrollbar class="cookies-scrollbar">
            <div class="cookies-list">
              <template v-if="cookieCount > 0">
                <div class="cookies-table">
                  <div class="cookies-table-header">
                    <span class="cookie-col cookie-col-name">{{ t('response.cookie.name') }}</span>
                    <span class="cookie-col cookie-col-value">{{ t('response.cookie.value') }}</span>
                    <span class="cookie-col cookie-col-domain">{{ t('response.cookie.domain') }}</span>
                    <span class="cookie-col cookie-col-path">{{ t('response.cookie.path') }}</span>
                    <span class="cookie-col cookie-col-expires">{{ t('response.cookie.expires') }}</span>
                    <span class="cookie-col cookie-col-flags">{{ t('response.cookie.flags') }}</span>
                    <span class="cookie-col cookie-col-actions" />
                  </div>
                  <div
                    v-for="(cookie, i) in parsedCookies"
                    :key="i"
                    class="cookie-row"
                  >
                    <span class="cookie-col cookie-col-name cookie-mono">{{ cookie.name }}</span>
                    <span class="cookie-col cookie-col-value cookie-mono cookie-value-text">{{ cookie.value }}</span>
                    <span class="cookie-col cookie-col-domain cookie-mono">{{ cookie.domain ?? '—' }}</span>
                    <span class="cookie-col cookie-col-path cookie-mono">{{ cookie.path ?? '—' }}</span>
                    <span class="cookie-col cookie-col-expires cookie-mono">{{ cookie.expires ?? '—' }}</span>
                    <span class="cookie-col cookie-col-flags">
                      <n-tag v-if="cookie.httpOnly" size="tiny" type="info" :bordered="false" class="cookie-flag">HttpOnly</n-tag>
                      <n-tag v-if="cookie.secure" size="tiny" type="success" :bordered="false" class="cookie-flag">Secure</n-tag>
                      <n-tag v-if="cookie.sameSite" size="tiny" :bordered="false" class="cookie-flag">{{ cookie.sameSite }}</n-tag>
                    </span>
                    <span class="cookie-col cookie-col-actions">
                      <n-button
                        quaternary
                        size="tiny"
                        :title="t('response.copyValue')"
                        @click="copyToClipboard(cookie.value)"
                      >
                        <template #icon><n-icon :component="CopyIcon" size="14" /></template>
                      </n-button>
                    </span>
                  </div>
                </div>
              </template>
              <div v-else class="cookies-empty">
                <n-text depth="3">{{ t('response.noCookies') }}</n-text>
              </div>
            </div>
          </n-scrollbar>
        </n-tab-pane>

        <!-- Tests tab: what orpheus.test() reported -->
        <n-tab-pane name="tests">
          <template #tab>
            {{ t('response.tests.title') }}
            <span v-if="tests.length" class="tests-badge" :class="failedCount ? 'tests-badge--fail' : 'tests-badge--pass'">
              {{ passedCount }}/{{ tests.length }}
            </span>
          </template>
          <n-scrollbar class="tests-scrollbar">
            <div v-if="tests.length" class="tests-list">
              <div
                v-for="(test, i) in tests"
                :key="i"
                class="test-row"
                :class="test.passed ? 'test-row--pass' : 'test-row--fail'"
              >
                <n-icon :component="test.passed ? SuccessIcon : ErrorIcon" size="14" class="test-icon" />
                <span class="test-name">{{ test.name }}</span>
                <span v-if="!test.passed && test.error" class="test-error">{{ test.error }}</span>
              </div>
            </div>
            <div v-else class="tests-empty">
              <n-text depth="3">{{ t('response.tests.none') }}</n-text>
            </div>
          </n-scrollbar>
        </n-tab-pane>
      </n-tabs>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { NTabs, NTabPane, NTag, NAlert, NSpin, NEmpty, NText, NScrollbar, NButton, NIcon, useThemeVars, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import CodeEditor from './CodeEditor.vue'
import { CopyIcon, SuccessIcon, ErrorIcon, ResponseIllustration, DownloadIcon, FileUnknownIcon, SparkleIcon } from '../icons'
import type { ResponseAction } from '../assistant/actions'
import type { ApiResponse, ParsedCookie } from '@shared/api/apiRequestRunner'
import { IpcChannel } from '@shared/types/ipc'
import { ErrorCommon } from '@shared/common/errorCommon'
import { ResponseViewCommon } from '../workspace/responseViewCommon'

const { t } = useI18n()
const themeVars = useThemeVars()
const message = useMessage()

interface Props {
  response?: ApiResponse | null
  loading?: boolean
  assistantActions?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  response: null,
  loading: false,
  assistantActions: false
})

const emit = defineEmits<{
  (e: 'assistant-action', action: ResponseAction): void
}>()

const activeBodyFormat = ref<'pretty' | 'raw' | 'preview'>('pretty')

watch(() => props.response, (newResponse) => {
  if (!newResponse) return
  activeBodyFormat.value = ResponseViewCommon.isImage(ResponseViewCommon.contentTypeOf(newResponse)) ? 'preview' : 'pretty'
})

// --- What the body shows ---

const contentType = computed(() => ResponseViewCommon.contentTypeOf(props.response))
const isImage = computed(() => ResponseViewCommon.isImage(contentType.value))
const isBinary = computed(() => ResponseViewCommon.isBinary(props.response, contentType.value))
const hasJsonBody = computed(() => ResponseViewCommon.hasJsonBody(props.response))
const detectedLanguage = computed(() => ResponseViewCommon.languageOf(contentType.value))
const rawBody = computed(() => ResponseViewCommon.rawBody(props.response))
const prettyBody = computed(() => ResponseViewCommon.prettyBody(props.response, contentType.value))
const imageDataUrl = computed(() => ResponseViewCommon.imageDataUrl(props.response, contentType.value))
const displayBodySize = computed(() => ResponseViewCommon.formatSize(ResponseViewCommon.bodySize(props.response)))
const statusTagType = computed(() => ResponseViewCommon.statusTone(props.response?.status ?? 0))

// --- Headers, cookies and tests ---

const headerEntries = computed(() => Object.entries(props.response?.headers ?? {}))
const headerCount = computed(() => headerEntries.value.length)

const parsedCookies = computed((): ParsedCookie[] => props.response?.cookies ?? [])
const cookieCount = computed(() => parsedCookies.value.length)

const tests = computed(() => ResponseViewCommon.testsOf(props.response))
const passedCount = computed(() => tests.value.filter(test => test.passed).length)
const failedCount = computed(() => tests.value.length - passedCount.value)

// --- Copy and save ---

async function copyToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    message.success(t('response.copied'), { duration: 1500 })
  } catch {
    // fallback: do nothing silently
  }
}

function copyBodyToClipboard() {
  copyToClipboard(prettyBody.value)
}

/** Saves the body to a file the user picks: binary bodies as their bytes, text as shown raw. */
async function saveResponseToFile() {
  if (!props.response || props.response.data === undefined || props.response.data === null) return

  const isBase64 = !!props.response.bodyIsBase64
  const content = isBase64 ? String(props.response.data) : rawBody.value

  try {
    const filePath: string | null = await window.orpheus.ipc.invoke(
      IpcChannel.SAVE_RESPONSE_BODY,
      ResponseViewCommon.suggestedFileName(props.response, contentType.value),
      content,
      isBase64
    )
    if (filePath) {
      message.success(t('response.saveSuccess'))
    }
  } catch (error) {
    message.error(t('response.saveError', { error: ErrorCommon.messageOf(error) }))
  }
}
</script>

<style scoped>
.response-viewer {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.response-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  height: 100%;
  color: v-bind('themeVars.textColor3');
}

.response-loading-text {
  font-size: 13px;
}

.response-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
}

.response-status-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 0 8px;
  flex-shrink: 0;
}

.response-meta {
  font-size: 12px;
  color: v-bind('themeVars.textColor3');
}

.assistant-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 2px 0 6px;
}

.response-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
}

.binary-placeholder {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px;
  text-align: center;
  color: v-bind('themeVars.textColor3');
}

.binary-placeholder-text {
  font-size: 13px;
  color: v-bind('themeVars.textColor2');
  margin: 4px 0 0;
}

.binary-placeholder-hint {
  font-size: 12px;
  margin: 0 0 8px;
}

.response-error-alert {
  flex-shrink: 0;
  margin-bottom: 8px;
}

/* Outer tabs (Body / Headers / Cookies / Metrics) */
.response-tabs {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.response-tabs :deep(.n-tabs-pane-wrapper) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.response-tabs :deep(.n-tab-pane) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* Body pane wrapper */
.response-body-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* Inner tabs (Pretty / Raw / Preview) */
.response-body-format-tabs {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.response-body-format-tabs :deep(.n-tabs-pane-wrapper) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.response-body-format-tabs :deep(.n-tab-pane) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* Code editor container */
.response-code-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* Image preview */
.image-preview-container {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
  padding: 16px;
}

.image-preview {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

/* Headers tab */
.headers-scrollbar {
  height: 100%;
}

.headers-list {
  padding: 4px 0;
}

.header-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 5px 8px;
  border-bottom: 1px solid v-bind('themeVars.dividerColor');
  font-size: 13px;
  line-height: 1.5;
}

.header-row:last-child {
  border-bottom: none;
}

.header-copy-btn {
  margin-left: auto;
  flex-shrink: 0;
  opacity: 0;
  transition: opacity 0.15s;
}

.header-row:hover .header-copy-btn {
  opacity: 1;
}

.header-key {
  font-weight: 600;
  color: v-bind('themeVars.primaryColor');
  min-width: 180px;
  flex-shrink: 0;
  font-family: 'Consolas', 'Monaco', monospace;
  word-break: break-all;
}

.header-value {
  color: v-bind('themeVars.textColor2');
  font-family: 'Consolas', 'Monaco', monospace;
  word-break: break-all;
  flex: 1;
}

.headers-empty {
  padding: 16px;
  text-align: center;
}

/* Cookies tab */
.cookies-scrollbar {
  height: 100%;
}

.cookies-list {
  padding: 4px 0;
}

.cookies-empty {
  padding: 16px;
  text-align: center;
}

.cookies-table {
  width: 100%;
  font-size: 13px;
}

.cookies-table-header {
  display: flex;
  align-items: center;
  padding: 4px 8px 6px;
  border-bottom: 2px solid v-bind('themeVars.dividerColor');
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: v-bind('themeVars.textColor3');
}

.cookie-row {
  display: flex;
  align-items: center;
  padding: 6px 8px;
  border-bottom: 1px solid v-bind('themeVars.dividerColor');
  gap: 4px;
}

.cookie-row:last-child {
  border-bottom: none;
}

.cookie-col {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 4px;
}

.cookie-col-name    { flex: 0 0 140px; }
.cookie-col-value   { flex: 1 1 0; min-width: 80px; }
.cookie-col-domain  { flex: 0 0 140px; }
.cookie-col-path    { flex: 0 0 80px; }
.cookie-col-expires { flex: 0 0 180px; }
.cookie-col-flags   { flex: 0 0 140px; display: flex; gap: 4px; flex-wrap: wrap; }
.cookie-col-actions { flex: 0 0 32px; display: flex; justify-content: flex-end; }

.cookie-mono {
  font-family: 'Consolas', 'Monaco', monospace;
}

.cookie-value-text {
  color: v-bind('themeVars.textColor2');
}

.cookie-col-name {
  font-weight: 600;
  color: v-bind('themeVars.primaryColor');
}

.cookie-flag {
  flex-shrink: 0;
}

/* ── Tests tab ───────────────────────────────────────────────────────────── */
.tests-scrollbar {
  height: 100%;
}

.tests-badge {
  margin-left: 6px;
  font-size: 11px;
  font-weight: 600;
}

.tests-badge--pass {
  color: v-bind('themeVars.successColor');
}

.tests-badge--fail {
  color: v-bind('themeVars.errorColor');
}

.tests-list {
  display: flex;
  flex-direction: column;
  padding: 4px 0;
}

.test-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 6px 4px;
  border-bottom: 1px solid v-bind('themeVars.dividerColor');
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 12px;
}

.test-row--pass .test-icon {
  color: v-bind('themeVars.successColor');
}

.test-row--fail .test-icon,
.test-error {
  color: v-bind('themeVars.errorColor');
}

.test-icon {
  flex-shrink: 0;
  align-self: center;
}

.test-name {
  color: v-bind('themeVars.textColor1');
}

.test-error {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.tests-empty {
  padding: 16px 4px;
}
</style>
