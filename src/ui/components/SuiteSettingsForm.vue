<template>
  <n-form label-placement="left" label-width="auto" size="small" class="suite-settings">
    <n-form-item :label="t('suites.preset')" :feedback="presetHint">
      <n-radio-group :value="settings.Preset" size="small" @update:value="setPreset">
        <n-radio-button v-for="preset in presets" :key="preset" :value="preset">{{ t(`suites.presets.${preset}`) }}</n-radio-button>
      </n-radio-group>
    </n-form-item>
    <n-form-item :label="t('suites.budget')" :feedback="estimate">
      <n-input-number
        :value="budget"
        :min="SUITE_LIMITS.budget.min"
        :max="SUITE_LIMITS.budget.max"
        :precision="0"
        :step="100"
        :disabled="settings.Preset !== 'custom'"
        style="width: 160px"
        @update:value="setBudget"
      >
        <template #suffix>{{ t('suites.calls') }}</template>
      </n-input-number>
    </n-form-item>
    <n-form-item :label="t('suites.stepsPerSequence')" :feedback="t('suites.stepsPerSequenceHint')">
      <n-input-number
        :value="settings.StepsPerSequence"
        :min="SUITE_LIMITS.stepsPerSequence.min"
        :max="SUITE_LIMITS.stepsPerSequence.max"
        :precision="0"
        style="width: 160px"
        @update:value="setSteps"
      />
    </n-form-item>
    <n-form-item :label="t('suites.seed')" :feedback="seedHint">
      <n-input-number
        :value="settings.Seed ?? null"
        :min="0"
        :max="4294967295"
        :precision="0"
        clearable
        :placeholder="t('suites.seedRandom')"
        style="width: 160px"
        @update:value="setSeed"
      />
    </n-form-item>
    <n-form-item :label="t('suites.inRangeOnly')" :feedback="t('suites.inRangeOnlyHint')">
      <n-switch :value="settings.InRangeOnly === true" @update:value="setInRangeOnly" />
    </n-form-item>
    <n-form-item :label="t('plans.description')">
      <n-input v-model:value="form.description" type="textarea" :placeholder="t('suites.descriptionPlaceholder')" :autosize="{ minRows: 2, maxRows: 6 }" />
    </n-form-item>
  </n-form>
</template>

<script setup lang="ts">
/** A suite's exploration settings and description, edited on its draft. */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NForm, NFormItem, NInput, NInputNumber, NRadioButton, NRadioGroup, NSwitch } from 'naive-ui'
import { SUITE_LIMITS, type ExplorationPreset } from '@shared/models/api/invariantSuite'
import { DEFAULT_CI_SEED, EXPLORATION_PRESETS } from '@shared/invariants/invariantCommon'
import type { SuiteDraft } from '../workspace/suiteDraft'
import { ExplorationView } from '../workspace/explorationView'

const props = defineProps<{
  draft: SuiteDraft
  /** Requests a second the last exploration managed, for the estimate; null before one ran. */
  rate: number | null
}>()

const { t } = useI18n()

const presets: ExplorationPreset[] = ['quick', 'ci', 'deep', 'custom']
const form = computed(() => props.draft.form)
const settings = computed(() => form.value.settings)

const budget = computed(() => settings.value.Preset === 'custom' ? settings.value.Budget : EXPLORATION_PRESETS[settings.value.Preset].budget)

const presetHint = computed(() => t(`suites.presetHints.${settings.value.Preset}`))

const estimate = computed(() => props.rate
  ? t('suites.estimate', { time: ExplorationView.formatDuration(budget.value / props.rate * 1000), rate: Math.round(props.rate) })
  : t('suites.noEstimate'))

const seedHint = computed(() => settings.value.Preset === 'ci' && settings.value.Seed === undefined
  ? t('suites.seedCi', { seed: DEFAULT_CI_SEED })
  : t('suites.seedHint'))

function setPreset(preset: ExplorationPreset): void {
  // Custom starts from the budget the preset had, rather than an unrelated old one.
  if (preset === 'custom' && settings.value.Preset !== 'custom') settings.value.Budget = budget.value
  settings.value.Preset = preset
}

/** A cleared number input gives null; the setting takes its least value instead. */
function setBudget(value: number | null): void {
  settings.value.Budget = value ?? SUITE_LIMITS.budget.min
}

function setSteps(value: number | null): void {
  settings.value.StepsPerSequence = value ?? SUITE_LIMITS.stepsPerSequence.min
}

/** Off is left out of the file, as suites saved before the setting read. */
function setInRangeOnly(value: boolean): void {
  if (value) settings.value.InRangeOnly = true
  else delete settings.value.InRangeOnly
}

function setSeed(value: number | null): void {
  if (value === null) delete settings.value.Seed
  else settings.value.Seed = value
}
</script>

<style scoped>
.suite-settings {
  max-width: 620px;
}
</style>
