<template>
  <n-modal
    v-model:show="showModal"
    preset="dialog"
    :title="t('collections.create')"
    :positive-text="t('common.save')"
    :negative-text="t('common.cancel')"
    @positive-click="handleCreate"
  >
    <n-form ref="formRef" :model="formData" :rules="rules">
      <n-form-item :label="t('common.name')" path="name">
        <n-input
          v-model:value="formData.name"
          :placeholder="t('common.name')"
          @keyup.enter="handleCreate"
        />
      </n-form-item>
      <n-form-item :label="t('common.description')" path="description">
        <n-input
          v-model:value="formData.description"
          type="textarea"
          :placeholder="t('common.description')"
          :autosize="{ minRows: 3, maxRows: 5 }"
        />
      </n-form-item>
      <n-form-item :label="t('collections.saveLocation')" path="filePath">
        <n-input
          v-model:value="formData.filePath"
          :placeholder="t('collections.chooseLocation')"
          readonly
        >
          <template #suffix>
            <n-button text @click="handleBrowse">
              {{ t('common.browse') }}
            </n-button>
          </template>
        </n-input>
      </n-form-item>
    </n-form>
  </n-modal>
</template>

<script setup lang="ts">
import { ref, reactive } from 'vue'
import { NModal, NForm, NFormItem, NInput, NButton, type FormInst, type FormRules } from 'naive-ui'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { IpcChannel } from '@shared/types/ipc'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const emit = defineEmits<{
  (e: 'created', collection: ApiCollection): void
}>()

const showModal = defineModel<boolean>('show', { required: true })
const formRef = ref<FormInst | null>(null)

const formData = reactive({
  name: '',
  description: '',
  filePath: ''
})

const rules: FormRules = {
  name: [
    { required: true, message: () => t('validation.required', { field: t('common.name') }), trigger: 'blur' }
  ],
  filePath: [
    { required: true, message: () => t('validation.required', { field: t('collections.saveLocation') }), trigger: 'blur' }
  ]
}

const handleBrowse = async () => {
  try {
    const result = await window.orpheus.ipc.invoke(IpcChannel.CHOOSE_SAVE_PATH)
    if (result.success) {
      formData.filePath = result.filePath
    }
  } catch (error) {
    console.error('Failed to choose a save path:', error)
  }
}

const handleCreate = async () => {
  try {
    await formRef.value?.validate()
    const collection = new ApiCollection(formData.name, formData.description)

    const collectionData = {
      Name: collection.Name,
      Description: collection.Description,
      Folders: collection.Folders,
      Requests: collection.Requests
    }
    
    const result = await window.orpheus.ipc.invoke(
      IpcChannel.SAVE_JSON_FILE,
      collectionData,
      formData.filePath
    )

    if (result.success) {
      collection.Path = result.filePath
      emit('created', collection)

      formData.name = ''
      formData.description = ''
      formData.filePath = ''
      return true
    }
    return false
  } catch (error) {
    console.error('Failed to create collection:', error)
    return false
  }
}
</script>
