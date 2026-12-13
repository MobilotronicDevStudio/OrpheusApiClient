<script setup lang="ts">
/**
 * Folder-level settings: currently the auth every request beneath the folder
 * inherits unless it overrides.
 */
import { ref, watch } from 'vue'
import { NModal, NSpace, NButton, NInput, NFormItem, NAlert } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import AuthEditor from './AuthEditor.vue'
import { ApiCollectionFolder } from '@shared/models/api/apiCollection'
import {
  InheritAuthConfig, authConfigFromObject, type AuthConfig
} from '@shared/authentication/authConfig'

const { t } = useI18n()

const visible = defineModel<boolean>('show', { required: true })

const props = defineProps<{
  folder: ApiCollectionFolder | null
  /** What this folder itself would inherit, for the Inherit hint. */
  inheritedAuthSource?: string | null
}>()

const emit = defineEmits<{
  (e: 'save', folder: ApiCollectionFolder, name: string, auth: AuthConfig): void
}>()

const name = ref('')
const auth = ref<AuthConfig>(new InheritAuthConfig())

// Edit a copy so closing without saving leaves the folder untouched.
watch(visible, show => {
  if (!show || !props.folder) return
  name.value = props.folder.Name
  auth.value = authConfigFromObject(
    JSON.parse(JSON.stringify(props.folder.Auth ?? new InheritAuthConfig())),
    new InheritAuthConfig()
  )
})

function handleSave() {
  if (!props.folder) return
  emit('save', props.folder, name.value.trim() || props.folder.Name, auth.value)
  visible.value = false
}
</script>

<template>
  <n-modal
    v-model:show="visible"
    :title="t('folders.settingsTitle')"
    preset="card"
    style="width: 560px"
  >
    <n-form-item :label="t('common.name')" label-placement="top">
      <n-input v-model:value="name" :placeholder="t('common.name')" />
    </n-form-item>

    <n-alert type="info" :bordered="false" :show-icon="false" style="margin-bottom: 12px">
      {{ t('folders.authHint') }}
    </n-alert>

    <AuthEditor
      :config="auth"
      :inherited-from="inheritedAuthSource"
      @update:config="(next: AuthConfig) => auth = next"
    />

    <template #footer>
      <n-space justify="end">
        <n-button @click="visible = false">{{ t('common.cancel') }}</n-button>
        <n-button type="primary" @click="handleSave">{{ t('common.save') }}</n-button>
      </n-space>
    </template>
  </n-modal>
</template>
