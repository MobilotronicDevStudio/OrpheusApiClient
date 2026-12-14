<template>
  <n-modal
    v-model:show="visible"
    :title="dialogTitle"
    preset="card"
    style="width: 900px; height: 660px"
    content-style="display: flex; flex-direction: column; overflow: hidden"
    :mask-closable="false"
    :closable="!run.running"
  >
    <!-- Toolbar -->
    <div class="runner-toolbar">
      <n-space align="center" :size="12" :wrap="true">
        <n-button-group size="small">
          <n-tooltip trigger="hover" :delay="300">
            <template #trigger>
              <n-button
                :type="selectedMode === 'serial' ? 'primary' : 'default'"
                :disabled="run.running"
                @click="selectedMode = 'serial'"
              >
                {{ t('collectionRunner.serial') }}
              </n-button>
            </template>
            {{ t('collectionRunner.runSerialTooltip') }}
          </n-tooltip>
          <n-tooltip trigger="hover" :delay="300">
            <template #trigger>
              <n-button
                :type="selectedMode === 'parallel' ? 'primary' : 'default'"
                :disabled="run.running"
                @click="selectedMode = 'parallel'"
              >
                {{ t('collectionRunner.parallel') }}
              </n-button>
            </template>
            {{ t('collectionRunner.runParallelTooltip') }}
          </n-tooltip>
        </n-button-group>

        <n-select
          v-model:value="selectedEnvironmentId"
          :options="environmentOptions"
          :placeholder="t('collectionRunner.noEnvironment')"
          :disabled="run.running"
          clearable
          size="small"
          style="min-width: 180px"
        ><template #arrow><ChevronDownIcon /></template></n-select>

        <n-tooltip trigger="hover" :delay="300">
          <template #trigger>
            <n-input-number
              v-model:value="iterations"
              :min="1"
              :max="1000"
              :disabled="run.running || dataRows.length > 0"
              size="small"
              style="width: 110px"
            >
              <template #prefix>{{ t('collectionRunner.iterations') }}</template>
            </n-input-number>
          </template>
          {{ dataRows.length > 0 ? t('collectionRunner.dataRows', { count: dataRows.length }) : t('collectionRunner.iterations') }}
        </n-tooltip>

        <n-button size="small" :disabled="run.running" @click="chooseDataFile">
          <template #icon><n-icon :component="FileDataIcon" /></template>
          {{ dataRows.length > 0 ? t('collectionRunner.dataRows', { count: dataRows.length }) : t('collectionRunner.chooseDataFile') }}
        </n-button>
        <n-button
          v-if="dataRows.length > 0"
          size="small"
          quaternary
          :disabled="run.running"
          @click="clearDataFile"
        >
          {{ t('collectionRunner.clearDataFile') }}
        </n-button>

        <n-checkbox v-model:checked="stopOnFirstFailure" :disabled="run.running" size="small">
          {{ t('collectionRunner.stopOnFailure') }}
        </n-checkbox>

        <n-button
          type="primary"
          size="small"
          :disabled="run.running"
          @click="handleStart"
        >
          <template #icon>
            <n-icon :component="RunIcon" />
          </template>
          {{ t('collectionRunner.start') }}
        </n-button>
      </n-space>
    </div>

    <RunResultsPanel :run="run" @analyse="analyseRun">
      <template #actions>
        <n-button :disabled="run.running" type="primary" @click="visible = false">
          {{ t('common.close') }}
        </n-button>
      </template>
    </RunResultsPanel>
  </n-modal>
</template>

<script setup lang="ts">
/**
 * Modal dialog for configuring and executing a collection run.
 *
 * Rows stream in from the progress channel while the run is in flight; when it
 * finishes, the full result replaces them so each row can expand to show its
 * assertions and the report export has something to serialize.
 */
import { ref, computed, watch, onUnmounted } from 'vue'
import {
  NModal, NSpace, NButton, NButtonGroup, NIcon, NSelect, NTooltip, NInputNumber, NCheckbox, useMessage
} from 'naive-ui'
import { RunIcon, FileDataIcon, ChevronDownIcon } from '../icons'
import { useI18n } from 'vue-i18n'
import { IpcChannel } from '@shared/types/ipc'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { DataRows, type DataRow } from '@shared/importExport/dataFile'
import type { CollectionRunMode, CollectionRunResult } from '@shared/types/collectionRunTypes'
import { ErrorCommon } from '@shared/common/errorCommon'
import { RunResults } from '../workspace/runResults'
import { RunProgressFeed } from '../workspace/runProgressFeed'
import RunResultsPanel from './RunResultsPanel.vue'

const { t } = useI18n()
const message = useMessage()

const visible = defineModel<boolean>('show', { required: true })

const props = defineProps<{
  collectionName: string
  environments: ApiEnvironment[]
  currentEnvironment: ApiEnvironment | null
  /** Folder the run is scoped to, or null for the whole collection. */
  folderPath?: string[] | null
}>()

const emit = defineEmits<{
  (e: 'analyse', result: CollectionRunResult): void
  (e: 'run', options: {
    mode: CollectionRunMode
    environment: ApiEnvironment | null
    iterations: number
    dataRows: DataRow[]
    stopOnFirstFailure: boolean
  }): void
}>()

const run = new RunResults()
const feed = new RunProgressFeed({ listen: (channel, handler) => window.orpheus.ipc.on(channel, handler) })

// --- Toolbar ---

const selectedMode = ref<CollectionRunMode>('serial')
const selectedEnvironmentId = ref<string | null>(null)
const iterations = ref(1)
const dataRows = ref<DataRow[]>([])
const stopOnFirstFailure = ref(false)

const environmentOptions = computed(() =>
  props.environments.map(env => ({ label: env.Name, value: env.Id }))
)

// Each opening starts from the defaults and the current environment.
watch(visible, (show) => {
  if (show) {
    selectedEnvironmentId.value = props.currentEnvironment?.Id ?? null
    selectedMode.value = 'serial'
    iterations.value = 1
    dataRows.value = []
    stopOnFirstFailure.value = false
    run.reset()
  } else {
    feed.stop()
  }
})

async function chooseDataFile() {
  try {
    const file = await window.orpheus.ipc.invoke(IpcChannel.OPEN_DATA_FILE) as
      { content: string; extension: string } | null
    if (!file) return

    dataRows.value = DataRows.parse(file.content, file.extension)
    if (dataRows.value.length === 0) {
      message.warning(t('collectionRunner.dataRows', { count: 0 }))
    }
  } catch (error) {
    message.error(t('collectionRunner.dataFileError', {
      error: ErrorCommon.messageOf(error)
    }))
  }
}

function clearDataFile() {
  dataRows.value = []
}

function handleStart() {
  const env = selectedEnvironmentId.value
    ? props.environments.find(e => e.Id === selectedEnvironmentId.value) ?? null
    : null

  emit('run', {
    mode: selectedMode.value,
    environment: env,
    iterations: iterations.value,
    dataRows: dataRows.value,
    stopOnFirstFailure: stopOnFirstFailure.value
  })
}

// --- Title and progress ---

const dialogTitle = computed(() => {
  const scope = props.folderPath?.length
    ? `${props.collectionName} / ${props.folderPath.join(' / ')}`
    : props.collectionName
  const base = `${t('collectionRunner.title')} — ${scope}`
  if (run.running) return `${base} — ${t('collectionRunner.running')}`
  if (run.errored) return `${base} — ${t('collectionRunner.runFailed')}`
  if (run.started) return `${base} — ${t('collectionRunner.complete')}`
  return base
})

// --- Finished run ---

function analyseRun(result: CollectionRunResult): void {
  emit('analyse', result)
  visible.value = false
}


onUnmounted(() => {
  feed.stop()
})

// --- Public API (called by parent) ---

/** Starts showing a run; the run must be started with the id this returns, which its progress carries. */
function beginRun(totalRequests: number): string {
  const runId = RunProgressFeed.newRunId()
  run.begin(totalRequests)
  feed.start(runId, progress => run.add(progress))
  return runId
}

/**
 * Marks the run complete and swaps the streamed rows for the full result,
 * which carries the per-request detail the streamed events could not.
 */
function endRun(result: CollectionRunResult) {
  run.end(result)
  feed.stop()
}

function endRunWithError() {
  run.fail()
  feed.stop()
}

defineExpose({ beginRun, endRun, endRunWithError })
</script>

<style scoped>
.runner-toolbar {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--n-border-color);
  margin-bottom: 12px;
}
</style>
