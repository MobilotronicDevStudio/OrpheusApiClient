<script setup lang="ts">
/**
 * Editor for the application-wide variable store.
 *
 * Globals sit at the bottom of the resolution order, so this panel is the place
 * for values that should survive switching environment or collection.
 */
import { ref, watch } from 'vue'
import { NModal, NSpace, NButton, NEmpty, NAlert } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import KeyValueEditor, { type KeyValueRow } from './KeyValueEditor.vue'
import { VariablesIllustration } from '../icons'
import { ApiGlobals } from '@shared/models/api/apiGlobals'
import { normalizeVariableName } from '@shared/api/variableScopes'

const { t } = useI18n()

const visible = defineModel<boolean>('show', { required: true })

const props = defineProps<{
  globals: ApiGlobals
}>()

const emit = defineEmits<{
  (e: 'save', globals: ApiGlobals): void
}>()

const rows = ref<KeyValueRow[]>([])

// Editing works on a copy so closing without saving discards the changes.
watch(visible, show => {
  if (!show) return
  rows.value = props.globals.Variables.entries().map(([key, value]) => ({
    key,
    value: String(value ?? ''),
    secret: props.globals.isSecret(key)
  }))
})

function handleSave() {
  const next = new ApiGlobals()
  for (const row of rows.value) {
    const name = normalizeVariableName(row.key)
    if (!name) continue
    next.Variables.set(name, row.value)
    if (row.secret) next.Secrets.push(name)
  }
  emit('save', next)
  visible.value = false
}
</script>

<template>
  <n-modal
    v-model:show="visible"
    :title="t('globals.title')"
    preset="card"
    style="width: 640px"
  >
    <n-alert type="info" :bordered="false" :show-icon="false" style="margin-bottom: 12px">
      {{ t('globals.hint') }}
    </n-alert>

    <n-empty v-if="rows.length === 0" :description="t('globals.empty')" size="small" style="padding: 16px 0">
      <template #icon><VariablesIllustration /></template>
    </n-empty>

    <KeyValueEditor v-model:model-value="rows" secrets />

    <template #footer>
      <n-space justify="end">
        <n-button @click="visible = false">{{ t('common.cancel') }}</n-button>
        <n-button type="primary" @click="handleSave">{{ t('common.save') }}</n-button>
      </n-space>
    </template>
  </n-modal>
</template>
