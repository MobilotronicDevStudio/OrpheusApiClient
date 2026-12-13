<template>
  <n-modal
    v-model:show="showModal"
    preset="card"
    :title="isEditMode ? t('requests.edit') : t('requests.create')"
    style="width: 560px; max-width: 90vw;"
    :bordered="false"
    :segmented="{ content: true, footer: 'soft' }"
  >
    <n-form ref="formRef" :model="formData" :rules="rules" label-placement="top" size="small">
      <n-form-item :label="t('common.name')" path="name">
        <n-input v-model:value="formData.name" :placeholder="t('common.name')" @keyup.enter="handleSave" />
      </n-form-item>
      <!-- Only offered when creating. While editing, the workspace tab owns
           the URL and method, and a second field here could silently fight
           with edits the user has open. -->
      <n-form-item v-if="!isEditMode" :label="t('common.url')" path="url">
        <n-input-group>
          <n-select
            v-model:value="formData.verb"
            :options="methodOptions"
            style="width: 130px; flex-shrink: 0;"
          ><template #arrow><ChevronDownIcon /></template></n-select>
          <n-input
            v-model:value="formData.url"
            placeholder="https://api.example.com/users"
            @keyup.enter="handleSave"
          />
        </n-input-group>
      </n-form-item>
      <n-form-item :label="t('common.description')" path="description">
        <n-input
          v-model:value="formData.description"
          type="textarea"
          :placeholder="t('common.description')"
          :autosize="{ minRows: 2, maxRows: 4 }"
        />
      </n-form-item>
    </n-form>

    <template #footer>
      <div style="display: flex; justify-content: flex-end; gap: 8px;">
        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button @click="showModal = false">{{ t('common.cancel') }}</n-button>
          </template>
          {{ t('tooltips.cancelAction') }}
        </n-tooltip>
        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button type="primary" @click="handleSave">{{ t('common.save') }}</n-button>
          </template>
          {{ t('tooltips.saveAction') }}
        </n-tooltip>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { ChevronDownIcon } from '../icons'
/**
 * Creates or renames a request.
 *
 * Only the request's identity lives here: name, method, URL, description.
 * Headers, auth, body, scripts and options are edited in the workspace, which
 * is the single request editor. A second full editor in this dialog drifted
 * out of sync with the workspace and silently dropped fields on save.
 */
import { ref, reactive, computed, watch } from 'vue'
import {
  NModal, NButton, NTooltip, NForm, NFormItem, NInput, NInputGroup, NSelect,
  type FormInst, type FormRules
} from 'naive-ui'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ApiHttpVerb } from '@shared/models/api/apiHttpVerb'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

interface Props {
  request?: ApiRequest | null
}

const props = withDefaults(defineProps<Props>(), {
  request: null
})

const emit = defineEmits<{
  (e: 'created', request: ApiRequest): void
  (e: 'updated', request: ApiRequest): void
}>()

const showModal = defineModel<boolean>('show', { required: true })
const formRef = ref<FormInst | null>(null)
const isEditMode = computed(() => !!props.request)

const formData = reactive({
  name: '',
  verb: ApiHttpVerb.GET as ApiHttpVerb,
  url: '',
  description: ''
})

const rules: FormRules = {
  name: [
    { required: true, message: () => t('validation.required', { field: t('common.name') }), trigger: 'blur' }
  ]
}

const methodOptions = computed(() => [
  { label: t('httpMethods.GET'), value: ApiHttpVerb.GET },
  { label: t('httpMethods.POST'), value: ApiHttpVerb.POST },
  { label: t('httpMethods.PUT'), value: ApiHttpVerb.PUT },
  { label: t('httpMethods.PATCH'), value: ApiHttpVerb.PATCH },
  { label: t('httpMethods.DELETE'), value: ApiHttpVerb.DELETE },
  { label: t('httpMethods.HEAD'), value: ApiHttpVerb.HEAD },
  { label: t('httpMethods.OPTIONS'), value: ApiHttpVerb.OPTIONS }
])

function resetForm(): void {
  formData.name = ''
  formData.verb = ApiHttpVerb.GET
  formData.url = ''
  formData.description = ''
}

// Populate from the request being edited; clear when creating a new one.
watch([() => props.request, showModal], ([request, visible]) => {
  if (!visible) return
  if (request) {
    formData.name = request.Name
    formData.verb = request.Verb
    formData.url = request.URL
    formData.description = request.Description
  } else {
    resetForm()
  }
}, { immediate: true })

const handleSave = async () => {
  try {
    await formRef.value?.validate()
  } catch {
    return
  }

  const target = props.request ?? new ApiRequest()
  target.Name = formData.name
  target.Description = formData.description
  if (!props.request) {
    target.Verb = formData.verb
    target.URL = formData.url
  }

  if (props.request) {
    emit('updated', target)
  } else {
    emit('created', target)
  }
  showModal.value = false
  resetForm()
}
</script>
