<template>
  <div class="plan-data">
    <n-space align="center" :size="8">
      <n-button size="small" @click="chooseFile">
        <template #icon><n-icon :component="FileDataIcon" /></template>
        {{ t('plans.importData') }}
      </n-button>
      <n-button v-if="form.dataRows.length" size="small" quaternary @click="draft.clearData()">
        {{ t('collectionRunner.clearDataFile') }}
      </n-button>
      <n-text depth="3" class="data-summary">
        {{ form.dataRows.length
          ? t('plans.dataRows', { count: form.dataRows.length, file: form.dataFileName ?? '—' })
          : t('plans.noData') }}
      </n-text>
    </n-space>

    <n-alert v-if="draft.hasLargeData" type="warning" :show-icon="true" class="data-warning">
      {{ t('plans.largeData') }}
    </n-alert>

    <template v-if="form.dataRows.length">
      <n-text depth="3" class="data-preview-label">{{ t('plans.dataPreview', { count: preview.length }) }}</n-text>
      <n-data-table :columns="columns" :data="preview" size="small" :bordered="false" :max-height="320" :scroll-x="columns.length * 140" />
    </template>
  </div>
</template>

<script setup lang="ts">
/** A plan's data rows: each one runs the plan once, its values in the request scope. */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NDataTable, NIcon, NSpace, NText, useMessage, type DataTableColumns } from 'naive-ui'
import { FileDataIcon } from '../icons'
import { IpcChannel } from '@shared/types/ipc'
import { ErrorCommon } from '@shared/common/errorCommon'
import type { DataRow } from '@shared/importExport/dataFile'
import type { PlanDraft } from '../workspace/planDraft'

const PREVIEW_ROWS = 20

const props = defineProps<{
  draft: PlanDraft
}>()

const { t } = useI18n()
const message = useMessage()

const form = computed(() => props.draft.form)
const preview = computed(() => form.value.dataRows.slice(0, PREVIEW_ROWS))

const columns = computed<DataTableColumns<DataRow>>(() => {
  const keys = [...new Set(preview.value.flatMap(row => Object.keys(row)))]
  return keys.map(key => ({
    title: key,
    key,
    ellipsis: { tooltip: true },
    render: row => {
      const value = row[key]
      return value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)
    },
  }))
})

async function chooseFile(): Promise<void> {
  try {
    const file = await window.orpheus.ipc.invoke(IpcChannel.OPEN_DATA_FILE) as
      { content: string; extension: string; fileName: string } | null
    if (!file) return
    if (props.draft.importData(file.content, file.extension, file.fileName) === 0) {
      message.warning(t('collectionRunner.dataRows', { count: 0 }))
    }
  } catch (error) {
    message.error(t('collectionRunner.dataFileError', { error: ErrorCommon.messageOf(error) }))
  }
}
</script>

<style scoped>
.plan-data {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.data-summary,
.data-preview-label {
  font-size: 12px;
}
</style>
