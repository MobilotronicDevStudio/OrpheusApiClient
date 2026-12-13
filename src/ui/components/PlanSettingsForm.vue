<template>
  <n-form label-placement="left" label-width="auto" size="small" class="plan-settings">
    <n-form-item :label="t('collectionRunner.mode')">
      <n-radio-group v-model:value="settings.Mode" size="small">
        <n-radio-button value="serial">{{ t('collectionRunner.serial') }}</n-radio-button>
        <n-radio-button value="parallel">{{ t('collectionRunner.parallel') }}</n-radio-button>
      </n-radio-group>
    </n-form-item>
    <n-form-item v-if="settings.Mode === 'parallel'" :label="t('plans.concurrency')">
      <n-input-number
        :value="settings.Concurrency"
        @update:value="setNumber('Concurrency', $event, PLAN_LIMITS.concurrency.min)"
        :min="PLAN_LIMITS.concurrency.min"
        :max="PLAN_LIMITS.concurrency.max"
        :precision="0"
        style="width: 140px"
      />
    </n-form-item>
    <n-form-item :label="t('collectionRunner.iterations')" :feedback="form.dataRows.length ? t('plans.iterationsWithData') : undefined">
      <n-input-number
        :value="settings.Iterations"
        @update:value="setNumber('Iterations', $event, PLAN_LIMITS.iterations.min)"
        :min="PLAN_LIMITS.iterations.min"
        :max="PLAN_LIMITS.iterations.max"
        :precision="0"
        :disabled="form.dataRows.length > 0"
        style="width: 140px"
      />
    </n-form-item>
    <n-form-item :label="t('plans.delay')" :feedback="t(settings.Mode === 'parallel' ? 'plans.delayParallelHint' : 'plans.delaySerialHint')">
      <n-input-number
        :value="settings.DelayMs"
        @update:value="setNumber('DelayMs', $event, PLAN_LIMITS.delayMs.min)"
        :min="PLAN_LIMITS.delayMs.min"
        :max="PLAN_LIMITS.delayMs.max"
        :precision="0"
        :step="100"
        style="width: 140px"
      >
        <template #suffix>ms</template>
      </n-input-number>
    </n-form-item>
    <n-form-item :label="t('collectionRunner.stopOnFailure')">
      <n-switch v-model:value="settings.StopOnFirstFailure" />
    </n-form-item>
    <n-form-item :label="t('plans.description')">
      <n-input v-model:value="form.description" type="textarea" :placeholder="t('plans.descriptionPlaceholder')" :autosize="{ minRows: 2, maxRows: 6 }" />
    </n-form-item>
  </n-form>
</template>

<script setup lang="ts">
/** A plan's run settings and description, edited on its draft. */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NForm, NFormItem, NInput, NInputNumber, NRadioButton, NRadioGroup, NSwitch } from 'naive-ui'
import { PLAN_LIMITS } from '@shared/models/api/executionPlan'
import type { PlanDraft } from '../workspace/planDraft'

const props = defineProps<{
  draft: PlanDraft
}>()

const { t } = useI18n()

const form = computed(() => props.draft.form)
const settings = computed(() => form.value.settings)

/** A cleared number input gives null; the setting takes its least value instead. */
function setNumber(key: 'Concurrency' | 'Iterations' | 'DelayMs', value: number | null, fallback: number): void {
  settings.value[key] = value ?? fallback
}
</script>

<style scoped>
.plan-settings {
  max-width: 560px;
}
</style>
