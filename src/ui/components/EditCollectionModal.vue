<template>
  <n-modal
    v-model:show="showModal"
    preset="dialog"
    :title="t('collections.edit')"
    :positive-text="t('common.save')"
    :negative-text="t('common.cancel')"
    style="width: 620px"
    @positive-click="handleSave"
  >
    <n-form ref="formRef" :model="formData" :rules="rules">
      <n-form-item :label="t('common.name')" path="name">
        <n-input
          v-model:value="formData.name"
          :placeholder="t('common.name')"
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
      <n-form-item :label="t('collections.color')">
        <div class="swatches" role="radiogroup" :aria-label="t('collections.color')">
          <button
            v-for="color in COLLECTION_COLORS"
            :key="color"
            type="button"
            role="radio"
            class="swatch"
            :class="{ selected: color === shownColor }"
            :style="{ backgroundColor: color }"
            :aria-checked="color === shownColor"
            :aria-label="color"
            @click="formData.color = color"
          >
            <n-icon v-if="color === shownColor" :component="CheckIcon" size="14" />
          </button>
        </div>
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

    <n-tabs type="line" size="small" animated>
      <n-tab-pane name="variables" :tab="t('collections.variables')">
        <n-alert type="info" :bordered="false" :show-icon="false" style="margin-bottom: 10px">
          {{ t('collections.variablesHint') }}
        </n-alert>
        <KeyValueEditor v-model:model-value="variableRows" secrets />
      </n-tab-pane>
      <n-tab-pane name="auth" :tab="t('requests.tabs.auth')">
        <n-alert type="info" :bordered="false" :show-icon="false" style="margin-bottom: 10px">
          {{ t('collections.authHint') }}
        </n-alert>
        <!-- The collection root has no parent, so inheriting would mean nothing. -->
        <AuthEditor
          :config="auth"
          :allow-inherit="false"
          @update:config="(next: AuthConfig) => auth = next"
        />
      </n-tab-pane>
    </n-tabs>
  </n-modal>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch } from 'vue'
import {
  NModal, NForm, NFormItem, NInput, NButton, NTabs, NTabPane, NAlert, NIcon,
  useMessage, useThemeVars, type FormInst, type FormRules
} from 'naive-ui'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { COLLECTION_COLORS, collectionColor } from '@shared/models/api/collectionColor'
import { CheckIcon } from '../icons'
import { IpcChannel } from '@shared/types/ipc'
import { normalizeVariableName } from '@shared/api/variableScopes'
import { useI18n } from 'vue-i18n'
import AuthEditor from './AuthEditor.vue'
import KeyValueEditor, { type KeyValueRow } from './KeyValueEditor.vue'
import {
  NoneAuthConfig, authConfigFromObject, type AuthConfig
} from '@shared/authentication/authConfig'
import { ErrorCommon } from '@shared/common/errorCommon'

const { t } = useI18n()
const message = useMessage()
const themeVars = useThemeVars()

const props = defineProps<{
  collection: ApiCollection | null
}>()

const emit = defineEmits<{
  /**
   * Raised after a successful save. `oldPath` lets the parent drop the stale
   * index entry and delete the orphaned file.
   */
  (e: 'updated', collection: ApiCollection, oldPath?: string): void
}>()

const showModal = defineModel<boolean>('show', { required: true })
const formRef = ref<FormInst | null>(null)

const formData = reactive({
  name: '',
  description: '',
  filePath: '',
  /** The colour picked here; empty keeps the one derived from the id. */
  color: ''
})

const shownColor = computed(() => formData.color || (props.collection ? collectionColor(props.collection) : ''))

const rules: FormRules = {
  name: [
    { required: true, message: () => t('validation.required', { field: t('common.name') }), trigger: 'blur' }
  ],
  filePath: [
    { required: true, message: () => t('validation.required', { field: t('collections.saveLocation') }), trigger: 'blur' }
  ]
}

const variableRows = ref<KeyValueRow[]>([])
/** Collection-level auth, edited on a copy until save. */
const auth = ref<AuthConfig>(new NoneAuthConfig())

watch([() => props.collection, showModal], ([collection]) => {
  if (collection) {
    formData.name = collection.Name
    formData.description = collection.Description
    formData.filePath = collection.Path || ''
    formData.color = collection.Color ?? ''
    variableRows.value = collection.Variables.entries().map(([key, value]) => ({
      key,
      value: String(value ?? ''),
      secret: collection.isSecret(key)
    }))
    auth.value = authConfigFromObject(
      JSON.parse(JSON.stringify(collection.Auth ?? new NoneAuthConfig())),
      new NoneAuthConfig()
    )
  }
}, { immediate: true })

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

const handleSave = async () => {
  try {
    await formRef.value?.validate()
    
    if (!props.collection) return false

    props.collection.Name = formData.name
    props.collection.Description = formData.description
    props.collection.Color = formData.color || undefined
    props.collection.Auth = auth.value
    props.collection.Variables.clear()
    const secrets: string[] = []
    for (const row of variableRows.value) {
      const key = normalizeVariableName(row.key)
      if (!key) continue
      props.collection.Variables.set(key, row.value)
      if (row.secret) secrets.push(key)
    }
    props.collection.Secrets = secrets
    const oldPath = props.collection.Path
    const newPath = formData.filePath
    props.collection.Path = newPath

    // `toJSON()` is the single serializer the loader mirrors in `fromJSON()`.
    // Hand-rolling a second one here silently dropped headers, query params,
    // variables, bodies and test scripts on every edit.
    const collectionData = JSON.parse(props.collection.toJSONString())

    const result = await window.orpheus.ipc.invoke(
      IpcChannel.SAVE_JSON_FILE,
      collectionData,
      newPath
    )

    if (result.success) {
      // The parent owns the index and the old file: it needs to know about
      // every save, not just relocations, because the name may have changed.
      emit('updated', props.collection, oldPath)
      return true
    }
    message.error(t('collections.saveError', { error: t('scripts.unknownError') }))
    return false
  } catch (error) {
    console.error('Failed to update collection:', error)
    message.error(t('collections.saveError', { error: ErrorCommon.messageOf(error) }))
    return false
  }
}
</script>

<style scoped>
.swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.swatch {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 2px solid transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #141418;
  cursor: pointer;
}

.swatch.selected {
  border-color: v-bind('themeVars.textColor1');
}

.swatch:focus-visible {
  outline: 2px solid v-bind('themeVars.primaryColor');
  outline-offset: 2px;
}
</style>
