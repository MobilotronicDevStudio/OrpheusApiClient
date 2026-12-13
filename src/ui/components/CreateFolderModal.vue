<template>
  <n-modal
    v-model:show="showModal"
    preset="dialog"
    :title="t('folders.create')"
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
    </n-form>
  </n-modal>
</template>

<script setup lang="ts">
import { ref, reactive } from 'vue'
import { NModal, NForm, NFormItem, NInput, type FormInst, type FormRules } from 'naive-ui'
import { ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const emit = defineEmits<{
  (e: 'created', folder: ApiCollectionFolder): void
}>()

const showModal = defineModel<boolean>('show', { required: true })
const formRef = ref<FormInst | null>(null)

const formData = reactive({
  name: ''
})

const rules: FormRules = {
  name: [
    { required: true, message: () => t('validation.required', { field: t('common.name') }), trigger: 'blur' }
  ]
}

const handleCreate = async () => {
  await formRef.value?.validate()
  const folder = new ApiCollectionFolder(formData.name)
  emit('created', folder)
  
  formData.name = ''
}
</script>
