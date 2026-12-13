<template>
  <section class="bottom-console" :class="{ closed: !open }" :style="open ? { height: height + 'px' } : undefined">
    <div
      v-if="open"
      class="console-resizer"
      role="separator"
      aria-orientation="horizontal"
      tabindex="0"
      :aria-label="t('console.resize')"
      :title="t('console.resize')"
      @mousedown="startResize"
      @dblclick="resetHeight"
      @keydown.up.prevent="nudge(24)"
      @keydown.down.prevent="nudge(-24)"
    />
    <div class="console-header" role="tablist">
      <button
        v-for="item in tabs"
        :key="item.key"
        type="button"
        role="tab"
        class="console-tab"
        :class="{ active: open && tab === item.key }"
        :aria-selected="open && tab === item.key"
        @click="select(item.key)"
      >
        <n-icon :component="item.icon" size="14" />
        {{ item.label }}
        <span v-if="item.badge" class="console-badge" :class="{ 'console-badge--error': item.error }">{{ item.badge }}</span>
      </button>
      <div class="console-spacer" />
      <n-button
        quaternary
        size="tiny"
        :aria-label="t(open ? 'console.collapse' : 'console.expand')"
        :title="t(open ? 'console.collapse' : 'console.expand')"
        @click="emit('update:open', !open)"
      >
        <template #icon>
          <n-icon :component="ChevronDownIcon" size="14" :class="{ flipped: !open }" />
        </template>
      </n-button>
    </div>

    <div v-if="open" class="console-body">
      <n-scrollbar>
        <div v-if="loading" class="console-empty">{{ t('response.sending') }}</div>
        <div v-else-if="!response" class="console-empty">{{ t('console.empty') }}</div>
        <div v-else-if="tab === 'console'" class="console-lines">
          <div v-for="(line, i) in lines" :key="i" class="console-line" :class="`console-line--${line.kind}`">
            <span class="console-source">{{ t(`console.source.${line.source}`) }}</span>
            <span class="console-text">{{ line.text }}</span>
          </div>
        </div>
        <div v-else class="console-timeline">
          <ResponseTimeline :response="response" />
        </div>
      </n-scrollbar>
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * The panel under the request and response: what the scripts logged, and how
 * the request went over the wire. It follows the active tab.
 */
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NScrollbar, useThemeVars } from 'naive-ui'
import { ChevronDownIcon, TerminalIcon, TimerIcon } from '../icons'
import type { ApiResponse } from '@shared/api/apiRequestRunner'
import type { ScriptResult } from '@shared/scripting/scriptContext'
import ResponseTimeline from './ResponseTimeline.vue'
import { useStoredSize } from '../composables/useStoredSize'

type ConsoleTab = 'console' | 'timeline'

const props = defineProps<{
  response: ApiResponse | null
  loading: boolean
  open: boolean
  tab: ConsoleTab
}>()

const emit = defineEmits<{
  (e: 'update:open', open: boolean): void
  (e: 'update:tab', tab: ConsoleTab): void
}>()

const { t } = useI18n()
const themeVars = useThemeVars()

const { size: height, startResize, nudge, reset: resetHeight } = useStoredSize({
  key: 'orpheus.consoleHeight',
  initial: 200,
  min: 80,
  max: () => Math.max(120, window.innerHeight - 260),
  axis: 'y',
})

interface ConsoleLine {
  source: 'preRequest' | 'request' | 'test'
  kind: 'log' | 'error' | 'info'
  text: string
}

function scriptLines(result: ScriptResult | undefined, source: ConsoleLine['source']): ConsoleLine[] {
  if (!result) return []
  const lines: ConsoleLine[] = result.logs.map(text => ({ source, kind: 'log', text }))
  if (!result.success) {
    const where = result.errorLine ? ` (${t('console.line', { line: result.errorLine })})` : ''
    lines.push({ source, kind: 'error', text: (result.error ?? t('scripts.unknownError')) + where })
  }
  return lines
}

const lines = computed<ConsoleLine[]>(() => {
  const response = props.response
  if (!response) return []
  const sent = response.resolvedRequest
  const outcome = response.status ? `${response.status} ${response.statusText ?? ''}`.trim() : t('console.noResponse')
  const duration = response.durationMs !== undefined ? ` · ${response.durationMs.toFixed(1)} ms` : ''
  return [
    ...scriptLines(response.preRequestScriptResult, 'preRequest'),
    ...(sent ? [{ source: 'request' as const, kind: 'info' as const, text: `${sent.method} ${sent.url} → ${outcome}${duration}` }] : []),
    ...(response.error ? [{ source: 'request' as const, kind: 'error' as const, text: response.error }] : []),
    ...scriptLines(response.testScriptResult, 'test'),
  ]
})

const errorCount = computed(() => lines.value.filter(line => line.kind === 'error').length)
const logCount = computed(() => lines.value.filter(line => line.kind === 'log').length)

const tabs = computed(() => [
  {
    key: 'console' as const,
    label: t('console.title'),
    icon: TerminalIcon,
    badge: errorCount.value ? String(errorCount.value) : logCount.value ? String(logCount.value) : '',
    error: errorCount.value > 0,
  },
  {
    key: 'timeline' as const,
    label: t('response.timeline.title'),
    icon: TimerIcon,
    badge: props.response?.timingMs?.total ? `${props.response.timingMs.total.toFixed(0)} ms` : '',
    error: false,
  },
])

function select(tab: ConsoleTab): void {
  emit('update:tab', tab)
  emit('update:open', true)
}

// A failing script is worth seeing straight away.
watch(() => props.response, response => {
  const failed = response?.preRequestScriptResult?.success === false || response?.testScriptResult?.success === false
  if (failed) select('console')
})
</script>

<style scoped>
.bottom-console {
  position: relative;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid v-bind('themeVars.borderColor');
  background: v-bind('themeVars.cardColor');
}

.console-resizer {
  position: absolute;
  top: -3px;
  left: 0;
  right: 0;
  height: 6px;
  cursor: row-resize;
  z-index: 1;
}

.console-resizer:hover,
.console-resizer:focus-visible {
  background: v-bind('themeVars.primaryColor');
  opacity: 0.5;
  outline: none;
}

.console-header {
  height: 32px;
  flex-shrink: 0;
  display: flex;
  align-items: stretch;
  gap: 2px;
  padding: 0 8px;
}

.console-tab {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  font: inherit;
  font-size: 12px;
  color: v-bind('themeVars.textColor3');
  cursor: pointer;
}

.console-tab:hover {
  color: v-bind('themeVars.textColor1');
}

.console-tab.active {
  color: v-bind('themeVars.textColor1');
  border-bottom-color: v-bind('themeVars.primaryColor');
}

.console-tab:focus-visible {
  outline: 2px solid v-bind('themeVars.primaryColor');
  outline-offset: -2px;
}

.console-badge {
  font-size: 11px;
  color: v-bind('themeVars.textColor3');
}

.console-badge--error {
  color: v-bind('themeVars.errorColor');
  font-weight: 600;
}

.console-spacer {
  flex: 1;
}

.console-header :deep(.n-button) {
  align-self: center;
}

.flipped {
  transform: rotate(180deg);
}

.console-body {
  flex: 1;
  min-height: 0;
}

.console-empty {
  padding: 12px 14px;
  font-size: 12px;
  color: v-bind('themeVars.textColor3');
}

.console-lines {
  padding: 4px 14px 10px;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 12px;
  line-height: 1.6;
}

.console-line {
  display: flex;
  gap: 12px;
}

.console-source {
  flex: 0 0 96px;
  color: v-bind('themeVars.textColor3');
}

.console-text {
  flex: 1;
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: v-bind('themeVars.textColor2');
}

.console-line--info .console-text {
  color: v-bind('themeVars.textColor1');
}

.console-line--error .console-text {
  color: v-bind('themeVars.errorColor');
}

.console-timeline {
  padding: 6px 12px 10px;
}
</style>
