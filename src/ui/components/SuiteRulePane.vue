<template>
  <div v-if="rule" class="pane">
    <n-input
      ref="titleRef"
      v-model:value="rule.Name"
      :placeholder="t('suites.tree.ruleName')"
      :status="problem ? 'error' : undefined"
      class="title"
      size="large"
    />
    <n-text v-if="problem" type="error" class="hint">{{ t(`suites.tree.ruleNameProblem.${problem}`) }}</n-text>

    <SuiteRequestList
      class="reads"
      :views="draft.readViews(rule.Id)"
      :title="t('suites.tree.reads')"
      :hint="t('suites.tree.readsHint')"
      :empty="t('suites.tree.readsEmpty')"
      @add="emit('add-reads', rule.Id)"
      @remove="index => draft.removeRead(rule!.Id, index)"
      @move="(from, to) => draft.moveRead(rule!.Id, from, to)"
    />

    <div class="code-header">
      <span class="code-title">{{ t('suites.tree.code') }}</span>
      <n-text depth="3" class="hint">{{ t('suites.tree.codeHint') }}</n-text>
    </div>
    <div class="code">
      <ScriptEditor v-model="rule.Code" fill />
    </div>
  </div>
</template>

<script setup lang="ts">
/** One rule of a suite: what must always be true, what it reads after every step, and the code that checks it. */
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NInput, NText } from 'naive-ui'
import type { SuiteDraft } from '../workspace/suiteDraft'
import SuiteRequestList from './SuiteRequestList.vue'
import ScriptEditor from './ScriptEditor.vue'

const props = defineProps<{
  draft: SuiteDraft
  ruleId: string
  /** Puts the cursor in the title, for a rule just added. */
  focusTitle?: boolean
}>()

const emit = defineEmits<{
  (e: 'add-reads', ruleId: string): void
}>()

const { t } = useI18n()
const titleRef = ref<InstanceType<typeof NInput> | null>(null)

const rule = computed(() => props.draft.ruleOf(props.ruleId))
const problem = computed(() => rule.value ? props.draft.ruleProblem(rule.value.Name, rule.value.Id) : null)

watch(() => [props.ruleId, props.focusTitle], async () => {
  if (!props.focusTitle) return
  await nextTick()
  titleRef.value?.select()
}, { immediate: true })
</script>

<style scoped>
.pane {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 16px 12px;
}

.title :deep(.n-input__input-el) {
  font-size: 16px;
  font-weight: 600;
}

.hint {
  font-size: 12px;
}

.reads {
  margin-top: 10px;
  margin-bottom: 8px;
}

.code-header {
  display: flex;
  flex-direction: column;
}

.code-title {
  font-weight: 600;
  font-size: 13px;
}

.code {
  flex: 1;
  min-height: 160px;
  display: flex;
  flex-direction: column;
}
</style>
