<template>
  <n-modal
    v-model:show="visible"
    :title="t('importExport.exportTitle')"
    preset="card"
    style="width: 420px"
    :mask-closable="false"
  >
    <n-form-item :label="t('importExport.selectFormat')">
      <n-radio-group v-model:value="selectedFormat" name="export-format">
        <n-space vertical>
          <n-radio value="orpheus-json">{{ t('importExport.formatOrpheusJson') }}</n-radio>
          <n-radio value="orpheus-yaml">{{ t('importExport.formatOrpheusYaml') }}</n-radio>
          <n-radio value="postman-json">{{ t('importExport.formatPostmanJson') }}</n-radio>
          <n-radio value="postman-yaml">{{ t('importExport.formatPostmanYaml') }}</n-radio>
        </n-space>
      </n-radio-group>
    </n-form-item>

    <!-- Error message -->
    <n-alert v-if="errorMsg" type="error" :title="errorMsg" closable @close="errorMsg = ''" style="margin-bottom: 12px" />

    <template #footer>
      <n-space justify="end">
        <n-button @click="cancel">{{ t('common.cancel') }}</n-button>
        <n-button
          type="primary"
          :loading="isExporting"
          @click="doExport"
        >
          {{ t('importExport.exportButton') }}
        </n-button>
      </n-space>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import {
  NModal,
  NFormItem,
  NRadioGroup,
  NRadio,
  NSpace,
  NButton,
  NAlert,
} from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { dump as yamlDump } from 'js-yaml'
import { IpcChannel } from '@shared/types/ipc'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { PostmanExporter } from '@shared/importExport/postmanConverter'
import { ErrorCommon } from '@shared/common/errorCommon'

const { t } = useI18n()

type ExportFormat = 'orpheus-json' | 'orpheus-yaml' | 'postman-json' | 'postman-yaml'

interface Props {
  show: boolean
  collection: ApiCollection | null
}

const props = defineProps<Props>()
const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
}>()

const visible = computed({
  get: () => props.show,
  set: (val) => emit('update:show', val),
})

const selectedFormat = ref<ExportFormat>('orpheus-json')
const errorMsg = ref('')
const isExporting = ref(false)

watch(() => props.show, (newVal) => {
  if (newVal) {
    selectedFormat.value = 'orpheus-json'
    errorMsg.value = ''
  }
})

async function doExport() {
  if (!props.collection) {
    errorMsg.value = t('importExport.noCollection')
    return
  }

  isExporting.value = true
  errorMsg.value = ''

  try {
    let content: string
    let fileName: string

    switch (selectedFormat.value) {
      case 'orpheus-json':
        content = props.collection.toJSONString()
        fileName = `${props.collection.Name}.json`
        break
      case 'orpheus-yaml':
        content = yamlDump(props.collection.toJSON(), { noRefs: true, lineWidth: -1 })
        fileName = `${props.collection.Name}.yaml`
        break
      case 'postman-json':
        content = PostmanExporter.toJson(props.collection)
        fileName = `${props.collection.Name}.postman_collection.json`
        break
      case 'postman-yaml':
        content = PostmanExporter.toYaml(props.collection)
        fileName = `${props.collection.Name}.postman_collection.yaml`
        break
    }

    const result = await window.orpheus.ipc.invoke(
      IpcChannel.EXPORT_COLLECTION_FILE,
      fileName,
      content,
      selectedFormat.value,
    )

    if (result) {
      visible.value = false
    }
  } catch (err: any) {
    errorMsg.value = t('importExport.exportError', { error: ErrorCommon.messageOf(err) })
  } finally {
    isExporting.value = false
  }
}

function cancel() {
  visible.value = false
}
</script>
