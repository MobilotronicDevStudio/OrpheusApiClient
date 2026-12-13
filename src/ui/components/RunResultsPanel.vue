<template>
  <div class="run-results">
    <div v-if="run.started" class="runner-summary">
      <n-space justify="space-between" align="center">
        <span class="progress-text">
          {{ t('collectionRunner.progress', { completed: run.counts.completed, total: run.counts.total }) }}
        </span>
        <n-space :size="12">
          <n-tag type="success" size="small">{{ t('collectionRunner.passed') }}: {{ run.counts.passed }}</n-tag>
          <n-tag type="error" size="small">{{ t('collectionRunner.failed') }}: {{ run.counts.failed }}</n-tag>
          <n-tag type="warning" size="small">{{ t('collectionRunner.skipped') }}: {{ run.counts.skipped }}</n-tag>
        </n-space>
      </n-space>

      <n-progress
        type="line"
        :percentage="run.percentage"
        :status="run.status"
        :show-indicator="false"
        class="runner-progress-bar"
      />
    </div>

    <n-scrollbar class="runner-results-scroll">
      <n-data-table
        :columns="columns"
        :data="run.rows"
        :bordered="false"
        size="small"
        :row-class-name="rowClassName"
        :row-key="(row: ResultRow) => row.key"
      />
    </n-scrollbar>

    <div class="runner-footer">
      <n-space justify="space-between" align="center">
        <span v-if="run.totalDurationMs > 0" class="duration-label">
          {{ t('collectionRunner.duration') }}: {{ formatDuration(run.totalDurationMs) }}
        </span>
        <span v-else />
        <n-space>
          <n-button v-if="run.finished" size="small" secondary @click="analyseRun">
            <template #icon><n-icon :component="SparkleIcon" /></template>
            {{ t('assistantActions.analyseRun') }}
          </n-button>
          <n-button size="small" :disabled="!run.finished" @click="exportReport('json')">
            {{ t('collectionRunner.exportJson') }}
          </n-button>
          <n-button size="small" :disabled="!run.finished" @click="exportReport('html')">
            {{ t('collectionRunner.exportHtml') }}
          </n-button>
          <n-button size="small" :disabled="!run.finished" @click="exportReport('junit')">
            {{ t('collectionRunner.exportJunit') }}
          </n-button>
          <slot name="actions" />
        </n-space>
      </n-space>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * A run's progress and results: the counts, a row per request that can expand
 * to its assertions once the run finishes, and the report export.
 */
import { computed, h } from 'vue'
import {
  NProgress, NDataTable, NScrollbar, NSpace, NTag, NButton, NIcon, NText, useThemeVars, useMessage,
  type DataTableColumns
} from 'naive-ui'
import { SuccessIcon, ErrorIcon, SkippedIcon, SparkleIcon } from '../icons'
import { useI18n } from 'vue-i18n'
import { IpcChannel } from '@shared/types/ipc'
import type { CollectionRunResult } from '@shared/types/collectionRunTypes'
import { RunResults, type ReportFormat, type ResultRow } from '../workspace/runResults'

const { t } = useI18n()
const themeVars = useThemeVars()
const message = useMessage()

const props = defineProps<{
  run: RunResults
}>()

const emit = defineEmits<{
  (e: 'analyse', result: CollectionRunResult): void
}>()

const formatDuration = RunResults.formatDuration

const columns = computed<DataTableColumns<ResultRow>>(() => {
  const base: DataTableColumns<ResultRow> = [
    {
      title: '#',
      key: 'index',
      width: 50,
      render(row) {
        return row.index + 1
      }
    },
    {
      title: t('collectionRunner.status'),
      key: 'status',
      width: 70,
      render(row) {
        if (row.skipped) {
          return h(NIcon, { component: SkippedIcon, color: themeVars.value.warningColor, size: 18 })
        }
        if (row.success) {
          return h(NIcon, { component: SuccessIcon, color: themeVars.value.successColor, size: 18 })
        }
        return h(NIcon, { component: ErrorIcon, color: themeVars.value.errorColor, size: 18 })
      }
    },
    {
      title: t('collectionRunner.request'),
      key: 'requestName',
      ellipsis: { tooltip: true }
    },
    {
      title: t('collectionRunner.folder'),
      key: 'folderPath',
      width: 160,
      ellipsis: { tooltip: true },
      render(row) {
        return row.folderPath || '—'
      }
    },
    {
      title: 'HTTP',
      key: 'statusCode',
      width: 70,
      render(row) {
        if (row.skipped) return '—'
        return row.status || '—'
      }
    },
    {
      title: t('collectionRunner.duration'),
      key: 'durationMs',
      width: 90,
      render(row) {
        if (row.skipped) return '—'
        return formatDuration(row.durationMs)
      }
    }
  ]

  if (props.run.rows.some(row => row.stepIndex !== undefined)) {
    base.splice(1, 0, {
      title: t('collectionRunner.step'),
      key: 'step',
      width: 110,
      render: row => stepOf(row)
    })
  }

  // The iteration column only earns its width in a repeated or data-driven run.
  if ((props.run.finished?.iterations ?? 1) > 1) {
    base.splice(1, 0, {
      title: t('collectionRunner.iteration'),
      key: 'iteration',
      width: 80,
      render: row => row.iteration + 1
    })
  }

  if (props.run.hasDetail) {
    base.unshift({ type: 'expand', renderExpand: renderDetail })
  }

  return base
})

function stepOf(row: ResultRow): string {
  if (row.stepIndex === undefined) return '—'
  const step = row.stepIndex + 1
  return row.repeat && row.repeat > 1 ? t('collectionRunner.stepRepeat', { step, repeat: row.repeat }) : String(step)
}

function renderDetail(row: ResultRow) {
  const detail = row.detail
  if (!detail) return h(NText, { depth: 3 }, { default: () => t('collectionRunner.noDetail') })

  const children = []

  const sent = detail.response.resolvedRequest
  if (sent) {
    children.push(
      h('div', { class: 'detail-line' }, `${sent.method} ${sent.url}`)
    )
  }

  if (detail.response.error) {
    children.push(
      h('div', { class: 'detail-error' }, detail.response.error)
    )
  }

  if (detail.skipReason) {
    children.push(h(NText, { depth: 3 }, { default: () => detail.skipReason }))
  }

  const tests = detail.response.testScriptResult?.tests ?? []
  if (tests.length > 0) {
    children.push(
      h('div', { class: 'detail-tests' }, [
        h(NText, { depth: 3, style: 'font-size: 11px; text-transform: uppercase; letter-spacing: .04em' },
          { default: () => t('collectionRunner.tests') }),
        ...tests.map(test =>
          h('div', { class: test.passed ? 'test-pass' : 'test-fail' }, [
            h(NIcon, {
              component: test.passed ? SuccessIcon : ErrorIcon,
              size: 12,
              style: 'vertical-align: -2px; margin-right: 6px'
            }),
            test.name,
            test.error ? h('span', { class: 'detail-error' }, ` — ${test.error}`) : null
          ])
        )
      ])
    )
  }

  if (children.length === 0) {
    return h(NText, { depth: 3 }, { default: () => t('collectionRunner.noDetail') })
  }

  return h('div', { class: 'detail' }, children)
}

function rowClassName(row: ResultRow): string {
  if (row.skipped) return 'row-skipped'
  if (!row.success) return 'row-failed'
  return ''
}

async function exportReport(format: ReportFormat) {
  const finished = props.run.finished
  if (!finished) return
  const report = RunResults.reportFile(finished, format, new Date())

  try {
    const path = await window.orpheus.ipc.invoke(
      IpcChannel.EXPORT_RUN_REPORT,
      report.fileName,
      report.content,
      format
    ) as string | null

    if (path) message.success(t('collectionRunner.exportSuccess', { path }))
  } catch {
    message.error(t('collectionRunner.exportFailed'))
  }
}

function analyseRun(): void {
  if (props.run.finished) emit('analyse', props.run.finished)
}
</script>

<style scoped>
.run-results {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.runner-summary {
  margin-bottom: 12px;
}

.runner-progress-bar {
  margin-top: 8px;
}

.progress-text {
  font-size: 13px;
  opacity: 0.85;
}

.duration-label {
  font-size: 13px;
  opacity: 0.7;
}

.runner-results-scroll {
  flex: 1;
}

.runner-footer {
  padding-top: 12px;
}

:deep(.row-failed) {
  background-color: rgba(255, 69, 58, 0.06);
}

:deep(.row-skipped) {
  opacity: 0.55;
}

:deep(.detail) {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 0;
  font-size: 12px;
}

/* A long URL scrolls inside the row rather than widening the table. */
:deep(.detail-line) {
  font-family: 'Cascadia Code', Consolas, monospace;
  overflow-x: auto;
  white-space: nowrap;
}

:deep(.detail-error) {
  color: v-bind('themeVars.errorColor');
}

:deep(.detail-tests) {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

:deep(.test-pass) {
  color: v-bind('themeVars.successColor');
}

:deep(.test-fail) {
  color: v-bind('themeVars.errorColor');
}
</style>
