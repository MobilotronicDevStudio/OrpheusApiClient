<template>
  <div class="exploration-results">
    <template v-if="results.running">
      <div class="live">
        <div class="live-phase">
          <n-spin size="small" />
          <span>{{ results.stopping ? t('suites.stopping') : t(`suites.phases.${progress?.phase ?? (results.replayOnly ? 'replaying' : 'exploring')}`) }}</span>
        </div>
        <n-progress
          v-if="progress?.phase === 'exploring'"
          type="line"
          :percentage="Math.min(100, Math.round(progress.calls / Math.max(1, progress.budget) * 100))"
          :show-indicator="false"
          class="live-bar"
        />
        <div class="stats">
          <div class="stat"><span class="stat-value">{{ progress?.calls ?? 0 }}</span><span class="stat-key">{{ t('suites.statCalls') }}</span></div>
          <div class="stat"><span class="stat-value">{{ progress?.sequences ?? 0 }}</span><span class="stat-key">{{ t('suites.statSequences') }}</span></div>
          <div class="stat"><span class="stat-value">{{ progress?.rulesChecked ?? 0 }}</span><span class="stat-key">{{ t('suites.statRules') }}</span></div>
          <div class="stat"><span class="stat-value">{{ rate === null ? '–' : Math.round(rate) }}</span><span class="stat-key">{{ t('suites.statRate') }}</span></div>
          <div v-if="remaining !== null" class="stat"><span class="stat-value">{{ ExplorationView.formatDuration(remaining) }}</span><span class="stat-key">{{ t('suites.statLeft') }}</span></div>
        </div>
      </div>
    </template>

    <n-alert v-else-if="results.status === 'failed'" type="error" :title="t('suites.runFailedTitle')" :show-icon="true">
      {{ results.error }}
    </n-alert>

    <template v-else-if="result">
      <n-alert v-if="result.outcome === 'passed'" type="success" :show-icon="true" :title="t(results.replayOnly ? 'suites.replayPassedTitle' : 'suites.passedTitle')">
        {{ t('suites.summary', summaryArgs) }}
      </n-alert>
      <n-alert v-else-if="result.outcome === 'stopped'" type="info" :show-icon="true" :title="t('suites.stoppedTitle')">
        {{ t('suites.summary', summaryArgs) }}
      </n-alert>
      <n-alert v-else-if="result.outcome === 'error'" type="error" :show-icon="true" :title="t('suites.errorTitle')">
        {{ result.error }}
      </n-alert>
      <n-alert v-else type="error" :show-icon="true" :title="t('suites.brokenTitle', { rule: failure?.rule ?? '' })">
        <template v-if="failure && facts">
          <div class="broken-headline">{{ headline }}</div>
          <div>{{ context }}</div>
          <div v-if="facts.odd.length" class="broken-odd">
            <div class="broken-odd-title">{{ t('suites.oddTitle') }}</div>
            <ul>
              <li v-for="odd in facts.odd" :key="odd.name">
                {{ t(`suites.odd.${odd.kind}`, { name: odd.name, value: ExplorationView.valueText(odd.value), limit: 'limit' in odd ? odd.limit ?? '' : '', other: 'other' in odd ? odd.other : '' }) }}
              </li>
            </ul>
          </div>
          <div v-if="range" class="broken-range">{{ range }}</div>
          <div class="broken-facts">
            <n-tag size="small" :type="failure.reproducible ? 'error' : 'warning'" :bordered="false">
              {{ t(failure.reproducible ? 'suites.reproducible' : 'suites.flaky') }}
            </n-tag>
            <span>{{ confidence }}</span>
            <span>{{ shrink }}</span>
          </div>
          <n-text depth="3" class="broken-stats">{{ t('suites.summary', summaryArgs) }}</n-text>
        </template>
      </n-alert>

      <div v-if="result.replayed.length" class="replayed">
        <div class="section-title">{{ t('suites.replayedTitle') }}</div>
        <div v-for="replay in result.replayed" :key="replay.id" class="replay-row">
          <n-tag size="small" :bordered="false" :type="replay.stillBroken ? 'error' : 'success'">
            {{ t(replay.stillBroken ? 'suites.stillBroken' : 'suites.fixed') }}
          </n-tag>
          <span class="replay-rule">{{ replay.rule }}</span>
          <n-text v-if="replay.message" depth="3" class="replay-message">{{ replay.message }}</n-text>
        </div>
      </div>

      <div v-if="failure" class="trace">
        <div class="trace-header">
          <div class="section-title">{{ t('suites.traceTitle') }}</div>
          <n-space size="small">
            <n-button size="small" :disabled="running" @click="emit('replay', failure)">
              <template #icon><n-icon :component="RetryIcon" /></template>
              {{ t('suites.replay') }}
            </n-button>
            <n-button size="small" type="primary" :disabled="saved" @click="emit('save', failure, result.seed)">
              <template #icon><n-icon :component="SaveIcon" /></template>
              {{ saved ? t('suites.saved') : t('suites.saveFailure') }}
            </n-button>
          </n-space>
        </div>
        <n-collapse :default-expanded-names="[lastStepName]" display-directive="if">
          <n-collapse-item v-for="(step, index) in failure.report" :key="step.id" :name="String(step.id)">
            <template #header>
              <span class="step-header">
                <span class="step-number">{{ index + 1 }}</span>
                <n-tag v-if="step.kind === 'setup'" size="tiny" :bordered="false">{{ t('suites.setupTag') }}</n-tag>
                <span class="step-name">{{ step.name }}</span>
                <span v-for="(value, name) in step.inputs" :key="name" class="step-input"><code>{{ name }}</code> = <code>{{ ExplorationView.valueText(value) }}</code></span>
              </span>
            </template>
            <template #header-extra>
              <n-tag size="small" :bordered="false" :type="ExplorationView.statusType(step)">
                {{ step.error ? t('suites.noResponse') : step.status }}
              </n-tag>
            </template>
            <div class="step-detail">
              <div class="step-url"><b>{{ step.method }}</b> {{ step.url }} <n-text depth="3">· {{ ExplorationView.formatDuration(step.durationMs) }}</n-text></div>
              <n-text v-if="step.error" type="error" class="step-error">{{ step.error }}</n-text>
              <n-text v-if="ExplorationView.htmlTitle(step.data)" class="step-page">{{ t('suites.htmlPage', { title: ExplorationView.htmlTitle(step.data) }) }}</n-text>
              <pre v-if="step.data !== undefined" class="step-data">{{ ExplorationView.dataText(step.data) }}</pre>
              <template v-for="probe in step.probes ?? []" :key="probe.name">
                <div class="probe-title">
                  {{ t('suites.probeAfter', { name: probe.name }) }}
                  <n-tag size="tiny" :bordered="false" :type="ExplorationView.statusType(probe)">{{ probe.status }}</n-tag>
                </div>
                <n-text v-if="ExplorationView.htmlTitle(probe.data)" class="step-page">{{ t('suites.htmlPage', { title: ExplorationView.htmlTitle(probe.data) }) }}</n-text>
                <pre v-if="probe.data !== undefined" class="step-data">{{ ExplorationView.dataText(probe.data) }}</pre>
              </template>
            </div>
          </n-collapse-item>
        </n-collapse>
      </div>

      <div class="seed">
        <n-text depth="3">{{ t('suites.seedUsed', { seed: result.seed }) }}</n-text>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
/** A suite's latest exploration: live counters while it runs, then the outcome and the sequence that broke a rule. */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NCollapse, NCollapseItem, NIcon, NProgress, NSpace, NSpin, NTag, NText, useThemeVars } from 'naive-ui'
import { RetryIcon, SaveIcon } from '../icons'
import { FailureSummary } from '@shared/invariants/failureSummary'
import type { SuiteInput } from '@shared/models/api/invariantSuite'
import type { ExplorationFailure } from '@shared/types/explorationTypes'
import type { ExplorationResults } from '../workspace/explorationResults'
import { ExplorationView } from '../workspace/explorationView'

const props = defineProps<{
  results: ExplorationResults
  /** The suite's inputs, to tell which of the breaking step's values were edge cases. */
  inputs: SuiteInput[]
  /** Whether the failure shown is already kept with the suite. */
  saved: boolean
  running: boolean
}>()

const emit = defineEmits<{
  (e: 'save', failure: ExplorationFailure, seed: number): void
  (e: 'replay', failure: ExplorationFailure): void
}>()

const { t } = useI18n()
const themeVars = useThemeVars()

// The rate and time left move with the clock, not only with progress events.
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | null = null
watch(() => props.results.running, running => {
  if (timer) clearInterval(timer)
  timer = running ? setInterval(() => { now.value = Date.now() }, 500) : null
}, { immediate: true })
onBeforeUnmount(() => { if (timer) clearInterval(timer) })

const progress = computed(() => props.results.progress)
const result = computed(() => props.results.result)
const failure = computed(() => result.value?.failure ?? null)
const rate = computed(() => props.results.callsPerSecond(now.value))
const remaining = computed(() => props.results.remainingMs(now.value))
const facts = computed(() => failure.value?.report.length ? FailureSummary.of(failure.value, props.inputs) : null)

const headline = computed(() => {
  const cause = facts.value?.cause
  if (!facts.value || !cause) return ''
  const step = FailureSummary.stepText(facts.value.step)
  switch (cause.kind) {
    case 'status': return t('suites.cause.status', { step, status: `${cause.status} ${cause.statusText}`.trim() })
    case 'noResponse': return t('suites.cause.noResponse', { step, error: cause.error })
    case 'probe': return cause.status
      ? t('suites.cause.probe', { step, probe: cause.probe, status: cause.status })
      : t('suites.cause.probeNoResponse', { step, probe: cause.probe })
    case 'rule': return t('suites.cause.rule', { step, message: cause.message })
  }
})

const context = computed(() => {
  if (!facts.value) return ''
  if (facts.value.step.kind === 'setup') return t('suites.context.setup')
  return facts.value.earlier.length ? t('suites.context.after', { names: facts.value.earlier.join(', ') }) : t('suites.context.first')
})

const range = computed(() => {
  const finding = facts.value?.range
  if (!finding) return ''
  if (finding.kind === 'allInRange') return t('suites.range.allInRange')
  const values = finding.values.join(', ')
  const status = 'status' in finding ? finding.status : ''
  return t(`suites.range.${finding.kind}`, { step: finding.step, values, status }, finding.values.length)
})

const confidence = computed(() => {
  const confirmations = failure.value?.confirmations
  if (!confirmations) return ''
  return failure.value?.reproducible
    ? t('suites.confidenceReproducible', { of: confirmations.of })
    : t('suites.confidenceFlaky', { broke: confirmations.broke, of: confirmations.of })
})

const shrink = computed(() => {
  const needed = facts.value?.needed ?? 0
  const from = failure.value?.originalActions ?? 0
  if (!needed) return t('suites.shrinkSetup')
  return from > needed ? t('suites.shrinkCut', { from, to: needed }, needed) : t('suites.shrinkNone', { to: needed })
})
const lastStepName = computed(() => String(failure.value?.report.at(-1)?.id ?? ''))

const summaryArgs = computed(() => ({
  calls: result.value?.calls ?? 0,
  sequences: result.value?.sequences ?? 0,
  rules: result.value?.rulesChecked ?? 0,
  time: ExplorationView.formatDuration(result.value?.durationMs ?? 0),
}))
</script>

<style scoped>
.exploration-results {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 8px 2px 16px;
}

.live {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.live-phase {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
}

.stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.stat {
  min-width: 96px;
  display: flex;
  flex-direction: column;
  padding: 8px 10px;
  border: 1px solid v-bind('themeVars.borderColor');
  border-radius: 6px;
}

.stat-value {
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.stat-key {
  font-size: 11px;
  color: v-bind('themeVars.textColor3');
}

.broken-headline {
  font-weight: 600;
  white-space: pre-wrap;
  word-break: break-word;
}

.broken-odd {
  margin-top: 6px;
}

.broken-range {
  margin-top: 6px;
}

.broken-odd-title {
  font-size: 12px;
  font-weight: 600;
}

.broken-odd ul {
  margin: 2px 0 0;
  padding-left: 18px;
}

.broken-stats {
  display: block;
  margin-top: 6px;
  font-size: 12px;
}

.step-page {
  font-size: 12px;
  font-weight: 500;
}

.broken-facts {
  margin-top: 6px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  font-size: 12px;
}

.section-title {
  font-weight: 600;
  font-size: 13px;
  margin-bottom: 6px;
}

.replay-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  font-size: 13px;
}

.replay-message {
  font-size: 12px;
}

.trace-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.step-header {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
}

.step-number {
  min-width: 18px;
  color: v-bind('themeVars.textColor3');
  text-align: right;
}

.step-name {
  font-weight: 500;
}

.step-input {
  font-size: 12px;
  color: v-bind('themeVars.textColor2');
}

.step-detail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-left: 28px;
}

.step-url {
  font-size: 12px;
  word-break: break-all;
}

.step-data {
  margin: 0;
  max-height: 240px;
  overflow: auto;
  padding: 8px;
  font-size: 12px;
  border-radius: 4px;
  background: v-bind('themeVars.codeColor');
}

.probe-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 500;
}

.seed {
  font-size: 12px;
}
</style>
