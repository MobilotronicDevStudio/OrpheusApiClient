<template>
  <n-modal
    v-model:show="showModal"
    preset="dialog"
    :title="title"
    :positive-text="t('common.save')"
    :negative-text="t('common.cancel')"
    @positive-click="handleSubmit"
  >
    <n-form ref="formRef" :model="formData" :rules="rules" @submit.prevent>
      <n-form-item :label="t('common.name')" path="name">
        <n-input
          v-model:value="formData.name"
          :placeholder="t('common.name')"
          @keyup.enter="handleSubmit"
        />
      </n-form-item>
    </n-form>
  </n-modal>
</template>

<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { NModal, NForm, NFormItem, NInput, type FormInst, type FormRules } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import type { PlanNameProblem } from '../workspace/executionPlans'

const props = defineProps<{
  title: string
  initialName: string
  /** Why a name cannot be used, or null when it can. */
  problemOf: (name: string) => PlanNameProblem | null
  /** Shown for a taken name, instead of the plan one. */
  takenMessage?: string
}>()

const emit = defineEmits<{
  (e: 'submit', name: string): void
}>()

const { t } = useI18n()
const showModal = defineModel<boolean>('show', { required: true })
const formRef = ref<FormInst | null>(null)
const formData = reactive({ name: '' })

watch(showModal, show => {
  if (show) formData.name = props.initialName
})

const rules: FormRules = {
  name: [{
    trigger: ['blur', 'input'],
    validator: (_rule, value: string) => {
      const problem = props.problemOf(value ?? '')
      if (problem === 'empty') return new Error(t('validation.required', { field: t('common.name') }))
      if (problem === 'taken') return new Error(props.takenMessage ?? t('plans.nameTaken'))
      return true
    },
  }],
}

/** Keeps the dialog open while the name is unusable. */
async function handleSubmit(): Promise<boolean> {
  try {
    await formRef.value?.validate()
  } catch {
    return false
  }
  emit('submit', formData.name.trim())
  showModal.value = false
  return true
}
</script>
