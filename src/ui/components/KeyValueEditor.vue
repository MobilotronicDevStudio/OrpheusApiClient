<template>
  <div class="key-value-editor">
    <div v-if="rows.length === 0" class="empty-state">
      <n-text depth="3">{{ t('keyValue.noEntries') }}</n-text>
    </div>
    <div
      v-for="(row, index) in rows"
      :key="index"
      class="kv-row"
    >
      <!--
        Autocomplete listens on a wrapper rather than on n-input: the component
        re-emits `input` as the value string, so the native event (and the caret
        that comes with it) is only reachable by letting it bubble.
      -->
      <span
        class="kv-input"
        @focusin="onFieldFocus($event, index, 'key')"
        @keydown="onFieldKeydown"
        @focusout="autocomplete.close()"
      >
        <n-input
          v-model:value="row.key"
          :placeholder="t('keyValue.key')"
          size="small"
          :readonly="readonly"
          @update:value="onFieldChange"
        />
      </span>
      <span
        class="kv-input"
        @focusin="onFieldFocus($event, index, 'value')"
        @keydown="onFieldKeydown"
        @focusout="autocomplete.close()"
      >
        <n-input
          v-model:value="row.value"
          :placeholder="t('keyValue.value')"
          size="small"
          :readonly="readonly"
          :type="secrets && row.secret ? 'password' : 'text'"
          show-password-on="click"
          @update:value="onFieldChange"
        />
      </span>
      <n-tooltip v-if="secrets" trigger="hover" :delay="500">
        <template #trigger>
          <n-checkbox
            :checked="!!row.secret"
            :disabled="readonly"
            :aria-label="`${t('environments.secret')} ${row.key}`"
            @update:checked="(checked: boolean) => { row.secret = checked; emitUpdate() }"
          >{{ t('environments.secret') }}</n-checkbox>
        </template>
        {{ t('environments.secretHint') }}
      </n-tooltip>
      <n-tooltip v-if="!readonly" trigger="hover">
        <template #trigger>
          <n-button text size="small" type="error" @click="removeRow(index)">
            <template #icon>
              <n-icon :component="DeleteIcon" size="16" />
            </template>
          </n-button>
        </template>
        {{ t('tooltips.removeKeyValueRow') }}
      </n-tooltip>
    </div>
    <n-tooltip v-if="!readonly" trigger="hover">
      <template #trigger>
        <n-button size="small" dashed @click="addRow" style="margin-top: 4px; width: 100%;">
          <template #icon>
            <n-icon :component="AddIcon" size="14" />
          </template>
          {{ t('keyValue.addRow') }}
        </n-button>
      </template>
      {{ t('tooltips.addKeyValueRow') }}
    </n-tooltip>

    <VariableSuggestions
      :show="autocomplete.open.value"
      :matches="autocomplete.matches.value"
      :active-index="autocomplete.activeIndex.value"
      :anchor="activeField"
      @select="autocomplete.apply(activeField, $event)"
    />
  </div>
</template>

<script setup lang="ts">
// `withDefaults` is a compile-time macro: importing it shadows the macro with
// a runtime binding and breaks type-checking (TS2440).
import { ref, watch, nextTick, toRef } from 'vue'
import { NInput, NButton, NIcon, NText, NTooltip, NCheckbox } from 'naive-ui'
import { DeleteIcon, AddIcon } from '../icons'
import { useI18n } from 'vue-i18n'
import VariableSuggestions from './VariableSuggestions.vue'
import { useVariableAutocomplete } from '../composables/useVariableAutocomplete'
import type { VariableSuggestion } from '@shared/api/variableScopes'

const { t } = useI18n()

export interface KeyValueRow {
  key: string
  value: string
  /** Marked secret; only meaningful where the editor is given `secrets`. */
  secret?: boolean
}

const props = withDefaults(defineProps<{
  modelValue: KeyValueRow[]
  readonly?: boolean
  suggestions?: VariableSuggestion[]
  /**
   * Shows a per-row secret toggle and masks secret values. Only variable
   * stores opt in: headers and query params are covered by name-based rules.
   */
  secrets?: boolean
}>(), {
  readonly: false,
  suggestions: () => [],
  secrets: false
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: KeyValueRow[]): void
}>()

const rows = ref<KeyValueRow[]>([...props.modelValue])

watch(() => props.modelValue, (newVal) => {
  rows.value = [...newVal]
}, { deep: true })

function addRow() {
  rows.value.push({ key: '', value: '' })
  emitUpdate()
}

function removeRow(index: number) {
  rows.value.splice(index, 1)
  emitUpdate()
}

function emitUpdate() {
  emit('update:modelValue', [...rows.value])
}

// --- Variable autocomplete ---

const activeField = ref<HTMLInputElement | null>(null)
/** Which row and column that input edits, so a completion lands in the right cell. */
let activeCell: { index: number; column: 'key' | 'value' } | null = null

const autocomplete = useVariableAutocomplete(toRef(props, 'suggestions'), (value, caret) => {
  if (!activeCell) return
  rows.value[activeCell.index][activeCell.column] = value
  emitUpdate()

  // The model round-trip means the DOM value only settles next tick.
  const field = activeField.value
  nextTick(() => {
    field?.focus()
    field?.setSelectionRange(caret, caret)
  })
})

function onFieldFocus(event: FocusEvent, index: number, column: 'key' | 'value') {
  const target = event.target as HTMLInputElement | null
  if (!target || target.tagName !== 'INPUT') return
  activeField.value = target
  activeCell = { index, column }
}

/** Re-evaluates the dropdown after the inner input has already updated. */
function onFieldChange() {
  emitUpdate()
  autocomplete.refresh(activeField.value)
}

function onFieldKeydown(event: KeyboardEvent) {
  autocomplete.handleKeydown(event, activeField.value)
}
</script>

<style scoped>
.key-value-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.kv-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

/*
 * The autocomplete wrapper, not the input itself, is the flex child now, so it
 * has to pass its width through, or the input would shrink to its intrinsic
 * size and the row would look half-empty.
 */
.kv-input {
  flex: 1;
  min-width: 0;
  display: flex;
}

.kv-input :deep(.n-input) {
  width: 100%;
}

.empty-state {
  text-align: center;
  padding: 8px 0;
}
</style>
