<template>
  <n-modal
    v-model:show="visible"
    :title="t('importExport.importTitle')"
    preset="card"
    style="width: 560px"
    :mask-closable="false"
  >
    <!-- Format selector -->
    <n-form-item :label="t('importExport.selectFormat')">
      <n-radio-group v-model:value="selectedFormat" name="import-format">
        <n-space>
          <n-radio value="postman">{{ t('importExport.formatPostman') }}</n-radio>
          <n-radio value="openapi">{{ t('importExport.formatOpenApi') }}</n-radio>
          <n-radio value="curl">{{ t('importExport.formatCurl') }}</n-radio>
        </n-space>
      </n-radio-group>
    </n-form-item>

    <!-- File-based formats (Postman / OpenAPI) -->
    <template v-if="selectedFormat !== 'curl'">
      <n-form-item :label="t('importExport.selectFile')">
        <n-space align="center">
          <n-button @click="pickFile" :loading="isPickingFile">
            <template #icon>
              <n-icon :component="FolderOpenIcon" />
            </template>
            {{ t('importExport.selectFile') }}
          </n-button>
          <span class="file-name">{{ fileName || t('importExport.noFileSelected') }}</span>
        </n-space>
      </n-form-item>
    </template>

    <!-- cURL text input -->
    <template v-else>
      <n-form-item :label="t('importExport.formatCurl')">
        <n-input
          v-model:value="curlText"
          type="textarea"
          :placeholder="t('importExport.curlPlaceholder')"
          :autosize="{ minRows: 6, maxRows: 14 }"
          style="font-family: monospace; font-size: 13px"
        />
      </n-form-item>
    </template>

    <!-- Error message -->
    <n-alert v-if="errorMsg" type="error" :title="errorMsg" closable @close="errorMsg = ''" style="margin-bottom: 12px" />

    <!-- Footer actions -->
    <template #footer>
      <n-space justify="end">
        <n-button @click="cancel">{{ t('common.cancel') }}</n-button>
        <n-button
          type="primary"
          :disabled="!canImport"
          :loading="isImporting"
          @click="doImport"
        >
          {{ t('importExport.importButton') }}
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
  NInput,
  NAlert,
  NIcon,
} from 'naive-ui'
import { FolderOpenIcon } from '../icons'
import { load as yamlLoad } from 'js-yaml'
import { useI18n } from 'vue-i18n'
import { IpcChannel } from '@shared/types/ipc'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { PostmanImporter } from '@shared/importExport/postmanConverter'
import { OpenApiImporter } from '@shared/importExport/openApiConverter'
import { CurlImporter } from '@shared/importExport/curlConverter'
import { ErrorCommon } from '@shared/common/errorCommon'

const { t } = useI18n()

interface Props {
  show: boolean
}

const props = defineProps<Props>()
const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'imported', collection: ApiCollection): void
}>()

const visible = computed({
  get: () => props.show,
  set: (val) => emit('update:show', val),
})

const selectedFormat = ref<'postman' | 'openapi' | 'curl'>('postman')
const fileName = ref('')
const fileContent = ref('')
const curlText = ref('')
const errorMsg = ref('')
const isPickingFile = ref(false)
const isImporting = ref(false)

watch(() => props.show, (newVal) => {
  if (newVal) {
    selectedFormat.value = 'postman'
    fileName.value = ''
    fileContent.value = ''
    curlText.value = ''
    errorMsg.value = ''
  }
})

watch(selectedFormat, () => {
  fileName.value = ''
  fileContent.value = ''
  errorMsg.value = ''
})

const canImport = computed(() => {
  if (selectedFormat.value === 'curl') return curlText.value.trim().length > 0
  return fileContent.value.length > 0
})

async function pickFile() {
  isPickingFile.value = true
  errorMsg.value = ''
  try {
    const result = await window.orpheus.ipc.invoke(IpcChannel.OPEN_IMPORT_FILE, selectedFormat.value)
    if (result) {
      fileContent.value = result.content
      const ext = result.extension ?? ''
      fileName.value = `file${ext}`
      try {
        let parsed: any
        const trimmed = result.content.trimStart()
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          parsed = JSON.parse(result.content)
        } else {
          parsed = yamlLoad(result.content)
        }
        if (parsed?.info?.name) fileName.value = `${parsed.info.name}${ext}`
        else if (parsed?.info?.title) fileName.value = `${parsed.info.title}${ext}`
      } catch {
        // Not parseable or no name field; keep default
      }
    }
  } catch (err: any) {
    errorMsg.value = ErrorCommon.messageOf(err)
  } finally {
    isPickingFile.value = false
  }
}

async function doImport() {
  isImporting.value = true
  errorMsg.value = ''
  try {
    let collection: ApiCollection

    switch (selectedFormat.value) {
      case 'postman': {
        collection = PostmanImporter.importCollectionText(fileContent.value)
        break
      }
      case 'openapi': {
        collection = OpenApiImporter.importCollection(fileContent.value)
        break
      }
      case 'curl': {
        collection = CurlImporter.importCollection(curlText.value)
        break
      }
      default:
        throw new Error(`Unknown import format: ${selectedFormat.value}`)
    }

    emit('imported', collection)
    visible.value = false
  } catch (err: any) {
    errorMsg.value = t('importExport.importError', { error: ErrorCommon.messageOf(err) })
  } finally {
    isImporting.value = false
  }
}

function cancel() {
  visible.value = false
}
</script>

<style scoped>
.file-name {
  font-size: 13px;
  opacity: 0.75;
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
