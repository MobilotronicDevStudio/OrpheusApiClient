<template>
  <div class="row">
    <code class="row-name">{{ input.Name }}</code>
    <n-select
      :value="input.Generator.Kind"
      :options="kindOptions"
      size="small"
      class="kind"
      :aria-label="t('suites.generator')"
      @update:value="(kind: InputGeneratorKind) => draft.setGeneratorKind(index, kind)"
    ><template #arrow><ChevronDownIcon /></template></n-select>

    <template v-if="input.Generator.Kind === 'integer' || input.Generator.Kind === 'decimal'">
      <n-input-number v-model:value="input.Generator.Min" size="small" class="number" :precision="input.Generator.Kind === 'integer' ? 0 : undefined" :placeholder="t('suites.min')">
        <template #prefix>{{ t('suites.min') }}</template>
      </n-input-number>
      <n-input-number v-model:value="input.Generator.Max" size="small" class="number" :precision="input.Generator.Kind === 'integer' ? 0 : undefined" :placeholder="t('suites.max')">
        <template #prefix>{{ t('suites.max') }}</template>
      </n-input-number>
      <n-input-number
        v-if="input.Generator.Kind === 'decimal'"
        v-model:value="input.Generator.Places"
        :min="SUITE_LIMITS.places.min"
        :max="SUITE_LIMITS.places.max"
        :precision="0"
        size="small"
        class="number"
      >
        <template #prefix>{{ t('suites.places') }}</template>
      </n-input-number>
    </template>
    <n-input-number
      v-else-if="input.Generator.Kind === 'string'"
      v-model:value="input.Generator.MaxLength"
      :min="SUITE_LIMITS.stringLength.min"
      :max="SUITE_LIMITS.stringLength.max"
      :precision="0"
      size="small"
      class="number"
    >
      <template #prefix>{{ t('suites.maxLength') }}</template>
    </n-input-number>
    <n-dynamic-tags
      v-else-if="input.Generator.Kind === 'oneOf'"
      :value="input.Generator.Values.map(textOf)"
      size="small"
      class="values"
      @update:value="(texts: string[]) => setValues(index, texts)"
    />
    <template v-else-if="input.Generator.Kind === 'fromPool'">
      <n-text depth="3" class="collects">{{ t('suites.tree.setBy') }}</n-text>
      <n-select
        :value="draft.poolVariablesOf(index)[0] ?? null"
        :options="variableOptions"
        :placeholder="t('suites.tree.pickVariable')"
        filterable
        tag
        size="small"
        class="pool"
        :status="draft.poolVariablesOf(index).length ? undefined : 'warning'"
        @update:value="(variable: string) => draft.takeFromVariable(index, variable)"
      ><template #arrow><ChevronDownIcon /></template></n-select>
    </template>
    <span class="spacer" />
    <n-button text size="tiny" type="error" :aria-label="t('suites.removeInput')" @click="draft.removeInput(index)">
      <template #icon><n-icon :component="DeleteIcon" size="15" /></template>
    </n-button>
  </div>
</template>

<script setup lang="ts">
/** How one input of a suite makes up the value of its variable. */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NDynamicTags, NIcon, NInputNumber, NSelect, NText, useThemeVars } from 'naive-ui'
import { ChevronDownIcon, DeleteIcon } from '../icons'
import { SUITE_LIMITS, type InputGeneratorKind } from '@shared/models/api/invariantSuite'
import type { SuiteDraft } from '../workspace/suiteDraft'

const props = defineProps<{
  draft: SuiteDraft
  index: number
}>()

const { t } = useI18n()
const themeVars = useThemeVars()

const input = computed(() => props.draft.form.inputs[props.index])

const kindOptions = computed(() => (['integer', 'decimal', 'string', 'oneOf', 'boolean', 'fromPool'] as InputGeneratorKind[])
  .map(kind => ({ label: t(`suites.kinds.${kind}`), value: kind })))
const variableOptions = computed(() => props.draft.producedVariables.map(name => ({ label: name, value: name })))

/** A value as a tag shows it: text as it is, anything else as JSON. */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** Tags that read as JSON (numbers, true, null) are kept as those values, the rest as text. */
function setValues(index: number, texts: string[]): void {
  const generator = props.draft.form.inputs[index]?.Generator
  if (generator?.Kind !== 'oneOf') return
  generator.Values = texts.map(text => {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  })
}
</script>

<style scoped>
.collects {
  font-size: 12px;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  margin-bottom: 4px;
  border: 1px solid v-bind('themeVars.borderColor');
  border-radius: 6px;
  background: v-bind('themeVars.cardColor');
}

.row-name {
  min-width: 120px;
  font-size: 12px;
}

.kind {
  width: 150px;
}

.number {
  width: 150px;
}

.values {
  flex: 1;
  min-width: 160px;
}

.pool {
  width: 180px;
}

.spacer {
  flex: 1;
}
</style>
