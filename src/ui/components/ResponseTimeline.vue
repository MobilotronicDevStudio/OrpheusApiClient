<template>
  <div class="tl-container">
    <!-- Waterfall section -->
    <div class="tl-section">
      <div class="tl-section-header">
        <span class="tl-section-icon"><n-icon :component="TimerIcon" size="13" /></span>
        <span class="tl-section-title">{{ t('response.timeline.waterfall') }}</span>
        <span v-if="response.timingMs?.total" class="tl-section-badge">
          {{ response.timingMs.total.toFixed(1) }} ms
        </span>
        <n-tooltip v-if="connectionReused" trigger="hover" :delay="300">
          <template #trigger>
            <span class="tl-section-badge tl-section-badge--reused">
              {{ t('response.timeline.connectionReused') }}
            </span>
          </template>
          {{ t('response.timeline.connectionReusedHint') }}
        </n-tooltip>
      </div>
      <div v-if="ganttRows.length > 0" class="tl-gantt">
        <div
          v-for="row in ganttRows"
          :key="row.key"
          class="tl-gantt-row"
          :class="{ 'tl-gantt-row--skipped': !row.measured }"
        >
          <div class="tl-gantt-label">
            <span class="tl-phase-dot" :style="{ backgroundColor: row.color }" />
            <span class="tl-phase-name">{{ row.label }}</span>
          </div>
          <div class="tl-gantt-track">
            <template v-if="row.measured">
              <div class="tl-gantt-offset" :style="{ flexBasis: row.offsetPct + '%' }" />
              <div
                class="tl-gantt-bar"
                :style="{ flexBasis: row.widthPct + '%', backgroundColor: row.color }"
                :title="`${row.label}: ${row.ms.toFixed(2)} ms`"
              />
            </template>
            <!-- A skipped phase gets a rule rather than a zero-width
                 bar, which would read as a measurement of zero. -->
            <div v-else class="tl-gantt-skipped" />
          </div>
          <div class="tl-gantt-ms">
            <template v-if="row.measured">{{ row.ms.toFixed(1) }} ms</template>
            <span v-else class="tl-gantt-ms--skipped">{{ t('response.timing.skipped') }}</span>
          </div>
        </div>
      </div>
      <div v-else class="tl-empty">
        <n-text depth="3">{{ t('response.timeline.noTimingData') }}</n-text>
      </div>
    </div>

    <!-- Request section -->
    <div class="tl-section">
      <div class="tl-section-header tl-section-header--request">
        <span class="tl-section-icon"><n-icon :component="ArrowUpIcon" size="13" /></span>
        <span class="tl-section-title">{{ t('response.timeline.requestSection') }}</span>
      </div>
      <template v-if="resolvedRequest">
        <div class="tl-request-line">
          <span class="tl-method-badge" :style="{ color: methodColor }">{{ resolvedRequest.method }}</span>
          <span class="tl-url-text">{{ resolvedRequest.url }}</span>
        </div>
        <div v-if="requestHeaderEntries.length > 0" class="tl-sub-section">
          <div class="tl-sub-label">{{ t('response.timeline.requestHeaders') }}</div>
          <div class="tl-headers-grid">
            <template v-for="([k, v]) in requestHeaderEntries" :key="k">
              <span class="tl-hdr-key">{{ k }}</span>
              <span class="tl-hdr-val">{{ v }}</span>
            </template>
          </div>
        </div>
        <div class="tl-body-line">
          <span class="tl-body-label">{{ t('response.timeline.requestBody') }}:</span>
          <span v-if="resolvedRequest.body" class="tl-body-size">{{ requestBodySizeDisplay }}</span>
          <span v-else class="tl-body-none">{{ t('response.timeline.noBody') }}</span>
        </div>
      </template>
      <div v-else class="tl-empty">
        <n-text depth="3">{{ t('response.timeline.noRequestData') }}</n-text>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * How long each phase of a request took, and the request as it was sent.
 */
import { computed } from 'vue'
import { NIcon, NText, NTooltip, useThemeVars } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { TimerIcon, ArrowUpIcon } from '../icons'
import type { ApiResponse } from '@shared/api/apiRequestRunner'
import type { ApiHttpVerb } from '@shared/models/api/apiHttpVerb'
import { verbColors } from '../verbColors'

const props = defineProps<{ response: ApiResponse }>()

const { t } = useI18n()
const themeVars = useThemeVars()

interface GanttRow {
  key: string
  label: string
  ms: number
  color: string
  offsetPct: number
  widthPct: number
  /**
   * False when the phase did not run because the connection was reused.
   * The row is still shown, so the breakdown keeps a stable shape between the
   * first request to a host and every one after it.
   */
  measured: boolean
}

const isSecureRequest = computed(() =>
  (props.response.resolvedRequest?.url ?? '').toLowerCase().startsWith('https:')
)

const ganttRows = computed((): GanttRow[] => {
  const tm = props.response.timingMs
  if (!tm) return []

  const phases: Array<{ key: TimingPhaseKey; labelKey: string }> = [
    { key: 'dns',      labelKey: 'response.timing.dns' },
    { key: 'tcp',      labelKey: 'response.timing.tcp' },
    // A TLS row on a plain HTTP request would be noise, not information.
    ...(isSecureRequest.value
      ? [{ key: 'tls' as TimingPhaseKey, labelKey: 'response.timing.tls' }]
      : []),
    { key: 'ttfb',     labelKey: 'response.timing.ttfb' },
    { key: 'transfer', labelKey: 'response.timing.transfer' },
  ]

  const totalMs = tm.total || 1
  const rows: GanttRow[] = []
  let cumulativeMs = 0

  for (const phase of phases) {
    const ms = tm[phase.key]

    // A missing phase on a reused connection is meaningful; it is shown as
    // skipped. A missing phase otherwise is simply unknown, so it is omitted.
    if (ms === undefined && !tm.connectionReused) continue

    const measured = ms !== undefined
    rows.push({
      key: phase.key,
      label: t(phase.labelKey),
      ms: ms ?? 0,
      color: PHASE_COLORS[phase.key],
      offsetPct: (cumulativeMs / totalMs) * 100,
      widthPct: measured ? Math.max(0.5, (ms / totalMs) * 100) : 0,
      measured,
    })

    if (measured) cumulativeMs += ms
  }

  return rows
})

const connectionReused = computed(() => props.response.timingMs?.connectionReused === true)

const resolvedRequest = computed(() => props.response.resolvedRequest)

const requestHeaderEntries = computed(() => {
  if (!resolvedRequest.value?.headers) return []
  return Object.entries(resolvedRequest.value.headers)
})

const requestBodySizeDisplay = computed(() => {
  const body = resolvedRequest.value?.body
  if (!body) return ''
  const bytes = new Blob([body]).size
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
})

const methodColor = computed(() => {
  const method = resolvedRequest.value?.method?.toUpperCase() ?? ''
  return verbColors[method as ApiHttpVerb] ?? themeVars.value.textColor1
})

const PHASE_COLORS: Record<string, string> = {
  dns:      '#007acc',   // VS blue: matches dark theme primary
  tcp:      '#4fc1ff',   // light blue
  tls:      '#d7ba7d',   // VS gold/warning
  ttfb:     '#4ec994',   // VS green
  transfer: '#c586c0',   // VS purple (as seen in VS Code syntax)
}

type TimingPhaseKey = 'dns' | 'tcp' | 'tls' | 'ttfb' | 'transfer'
</script>

<style scoped>
.tl-container {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 8px;
  align-items: start;
}

.tl-section {
  border: 1px solid v-bind('themeVars.dividerColor');
  border-radius: 6px;
  overflow: hidden;
}

.tl-section-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  background-color: v-bind('themeVars.tableHeaderColor');
  border-bottom: 1px solid v-bind('themeVars.dividerColor');
}

.tl-section-header--request .tl-section-icon { color: #3b82f6; }

.tl-section-icon {
  font-size: 13px;
  font-weight: 700;
  width: 18px;
  text-align: center;
  color: v-bind('themeVars.textColor3');
  flex-shrink: 0;
}

.tl-section-title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: v-bind('themeVars.textColor2');
  flex: 1;
}

.tl-section-badge {
  font-size: 12px;
  font-family: 'Consolas', 'Monaco', monospace;
  color: v-bind('themeVars.primaryColor');
  font-weight: 600;
}

/* Gantt chart */
.tl-gantt {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.tl-gantt-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.tl-gantt-label {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 140px;
  min-width: 0;
}

.tl-phase-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.tl-phase-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: v-bind('themeVars.textColor2');
}

.tl-gantt-track {
  flex: 1;
  height: 12px;
  border-radius: 2px;
  background-color: v-bind('themeVars.dividerColor');
  display: flex;
  overflow: hidden;
}

.tl-gantt-offset {
  flex-shrink: 0;
  height: 100%;
  min-width: 0;
}

.tl-gantt-bar {
  flex-shrink: 0;
  height: 100%;
  min-width: 3px;
  border-radius: 0 2px 2px 0;
}

.tl-gantt-ms {
  flex: 0 0 72px;
  text-align: right;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 11px;
  color: v-bind('themeVars.textColor1');
  font-weight: 600;
}

/*
 * A phase that did not run on a reused connection stays in the list so the
 * breakdown keeps the same shape request to request, but recedes so it never
 * competes with the phases that carry a real measurement.
 */
.tl-gantt-row--skipped {
  opacity: 0.55;
}

.tl-gantt-skipped {
  flex: 1;
  align-self: center;
  height: 0;
  border-top: 1px dashed v-bind('themeVars.borderColor');
}

.tl-gantt-ms--skipped {
  font-weight: 400;
  font-style: italic;
  color: v-bind('themeVars.textColor3');
}

.tl-section-badge--reused {
  cursor: default;
}

/* Request method + URL line */
.tl-request-line {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 10px 12px 8px;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 13px;
}

.tl-method-badge {
  font-weight: 700;
  flex-shrink: 0;
}

.tl-url-text {
  color: v-bind('themeVars.textColor1');
  word-break: break-all;
}

/* Sub-sections (headers blocks) */
.tl-sub-section {
  padding: 6px 12px 10px;
  border-top: 1px solid v-bind('themeVars.dividerColor');
}

.tl-sub-label {
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: v-bind('themeVars.textColor3');
  margin-bottom: 6px;
}

.tl-headers-grid {
  display: grid;
  grid-template-columns: minmax(140px, max-content) 1fr;
  column-gap: 12px;
  font-size: 12px;
  font-family: 'Consolas', 'Monaco', monospace;
}

.tl-hdr-key {
  color: v-bind('themeVars.primaryColor');
  padding: 2px 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tl-hdr-val {
  color: v-bind('themeVars.textColor2');
  padding: 2px 0;
  word-break: break-all;
}

/* Body line */
.tl-body-line {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px 10px;
  font-size: 12px;
  border-top: 1px solid v-bind('themeVars.dividerColor');
}

.tl-body-label {
  color: v-bind('themeVars.textColor3');
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  flex-shrink: 0;
}

.tl-body-size {
  font-family: 'Consolas', 'Monaco', monospace;
  color: v-bind('themeVars.textColor1');
  font-weight: 600;
}

.tl-body-none {
  color: v-bind('themeVars.textColor3');
  font-style: italic;
}

/* Empty state */
.tl-empty {
  padding: 16px 12px;
  text-align: center;
}
</style>
