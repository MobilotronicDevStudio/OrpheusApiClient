<template>
  <div class="plan-tab">
    <div class="plan-toolbar">
      <div class="plan-title">
        <span class="plan-name">{{ tab.plan.Name }}</span>
        <span class="plan-collection">{{ tab.collection.Name }}</span>
      </div>
      <n-select
        :value="draft.form.environmentId"
        :options="environmentOptions"
        :placeholder="t('plans.collectionEnvironment')"
        clearable
        size="small"
        class="plan-environment"
        :status="environmentMissing ? 'warning' : undefined"
        @update:value="(id: string | null) => (draft.form.environmentId = id)"
      ><template #arrow><ChevronDownIcon /></template></n-select>
      <n-button size="small" :disabled="!draft.isDirty" @click="emit('save')">
        <template #icon><n-icon :component="SaveIcon" /></template>
        {{ t('common.save') }}
      </n-button>
      <n-button type="primary" size="small" :loading="running" :disabled="running || runnableSteps === 0" @click="emit('run')">
        <template #icon><n-icon :component="RunIcon" /></template>
        {{ running ? t('plans.running') : t('plans.run') }}
      </n-button>
    </div>

    <n-alert v-if="tab.plan.AssistantEdited" type="warning" :show-icon="true" class="plan-alert">
      {{ t('assistant.review.planBanner') }}
      <n-button size="tiny" secondary type="warning" class="alert-action" @click="emit('reviewed')">
        {{ t('assistant.review.markReviewed') }}
      </n-button>
    </n-alert>
    <n-alert v-if="environmentMissing" type="warning" :show-icon="true" class="plan-alert">
      {{ t('plans.environmentMissing') }}
    </n-alert>

    <n-tabs v-model:value="section" type="line" size="small" class="plan-sections" animated>
      <n-tab-pane name="steps" :tab="t('plans.steps') + (draft.form.steps.length ? ` (${draft.form.steps.length})` : '')">
        <n-scrollbar class="plan-pane">
          <div class="plan-pane-body">
            <n-space align="center" justify="space-between" class="steps-header">
              <n-text depth="3" class="steps-summary">
                {{ brokenSteps ? t('plans.stepsBroken', { count: brokenSteps }) : t('plans.stepsHint') }}
              </n-text>
              <n-button size="small" @click="showPicker = true">
                <template #icon><n-icon :component="AddIcon" /></template>
                {{ t('plans.addSteps') }}
              </n-button>
            </n-space>
            <PlanStepList :draft="draft" :known="knownVariables" />
          </div>
        </n-scrollbar>
      </n-tab-pane>
      <n-tab-pane name="settings" :tab="t('plans.settings')">
        <n-scrollbar class="plan-pane">
          <div class="plan-pane-body"><PlanSettingsForm :draft="draft" /></div>
        </n-scrollbar>
      </n-tab-pane>
      <n-tab-pane name="variables" :tab="t('plans.variables') + (variableCount ? ` (${variableCount})` : '')">
        <n-scrollbar class="plan-pane">
          <div class="plan-pane-body">
            <n-text depth="3" class="variables-hint">{{ t('plans.variablesHint') }}</n-text>
            <KeyValueEditor
              :model-value="draft.form.variables"
              :suggestions="suggestions"
              @update:model-value="(rows: KeyValueRow[]) => (draft.form.variables = rows)"
            />
          </div>
        </n-scrollbar>
      </n-tab-pane>
      <n-tab-pane name="data" :tab="t('plans.data') + (draft.form.dataRows.length ? ` (${draft.form.dataRows.length})` : '')">
        <n-scrollbar class="plan-pane">
          <div class="plan-pane-body"><PlanDataRows :draft="draft" /></div>
        </n-scrollbar>
      </n-tab-pane>
      <n-tab-pane name="results" :tab="t('plans.results')">
        <div class="plan-pane plan-results">
          <n-empty v-if="!tab.results.started" size="small" :description="t('plans.noResults')" class="results-empty" />
          <RunResultsPanel v-else :run="tab.results" @analyse="result => emit('analyse', result)" />
        </div>
      </n-tab-pane>
    </n-tabs>

    <PlanStepPicker v-model:show="showPicker" :collection="tab.collection" @add="targets => draft.addTargets(targets)" />
  </div>
</template>

<script setup lang="ts">
/**
 * The editor of one execution plan: its steps, settings, variables and data,
 * and the results of its latest run from this tab. Edits stay in the tab's
 * draft until saved; a run takes them as they are.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NAlert, NButton, NEmpty, NIcon, NScrollbar, NSelect, NSpace, NTabPane, NTabs, NText, useThemeVars
} from 'naive-ui'
import { AddIcon, ChevronDownIcon, RunIcon, SaveIcon } from '../icons'
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { normalizeVariableName, type VariableSuggestion } from '@shared/api/variableScopes'
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon'
import type { CollectionRunResult } from '@shared/types/collectionRunTypes'
import type { PlanTab } from '../workspace/workspaceTabs'
import KeyValueEditor, { type KeyValueRow } from './KeyValueEditor.vue'
import PlanStepList from './PlanStepList.vue'
import PlanStepPicker from './PlanStepPicker.vue'
import PlanSettingsForm from './PlanSettingsForm.vue'
import PlanDataRows from './PlanDataRows.vue'
import RunResultsPanel from './RunResultsPanel.vue'

const props = defineProps<{
  tab: PlanTab
  environments: ApiEnvironment[]
  running: boolean
  suggestions?: VariableSuggestion[]
}>()

const emit = defineEmits<{
  (e: 'run'): void
  (e: 'save'): void
  (e: 'analyse', result: CollectionRunResult): void
  (e: 'reviewed'): void
}>()

const { t } = useI18n()
const themeVars = useThemeVars()

const section = ref<'steps' | 'settings' | 'variables' | 'data' | 'results'>('steps')
const showPicker = ref(false)

const draft = computed(() => props.tab.draft)

const environmentOptions = computed(() =>
  props.environments.map(environment => ({ label: environment.Name, value: environment.Id }))
)

const environmentMissing = computed(() => {
  const id = draft.value.form.environmentId
  return !!id && !props.environments.some(environment => environment.Id === id)
})

/** Names the scopes define, the plan's own environment included when it picks one. */
const knownVariables = computed(() => {
  const id = draft.value.form.environmentId
  const environment = id ? props.environments.find(candidate => candidate.Id === id) : undefined
  return [
    ...(props.suggestions ?? []).map(suggestion => suggestion.name),
    ...(environment?.Variables.entries() ?? []).map(([key]) => normalizeVariableName(key)),
  ]
})

const resolved = computed(() => ExecutionPlanCommon.resolve(props.tab.collection, draft.value.form.steps))
const brokenSteps = computed(() => resolved.value.filter(step => step.state === 'missing').length)
const runnableSteps = computed(() => resolved.value.filter(step => step.state === 'ready').length)
const variableCount = computed(() => draft.value.form.variables.filter(row => row.key.trim()).length)

// A run shows its rows as they come in.
watch(() => props.running, running => { if (running) section.value = 'results' })
</script>

<style scoped>
.plan-tab {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding-top: 8px;
}

.plan-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 8px;
}

.plan-title {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.plan-name {
  font-size: 15px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plan-collection {
  font-size: 12px;
  color: v-bind('themeVars.textColor3');
  white-space: nowrap;
}

.plan-environment {
  width: 220px;
}

.plan-alert {
  margin-bottom: 8px;
}

.alert-action {
  margin-left: 8px;
}

.plan-sections {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.plan-sections :deep(.n-tabs-pane-wrapper) {
  flex: 1;
  min-height: 0;
}

.plan-sections :deep(.n-tab-pane) {
  height: 100%;
}

.plan-pane {
  height: 100%;
}

.plan-pane-body {
  padding: 8px 2px 16px;
}

.plan-results {
  display: flex;
  flex-direction: column;
  padding-top: 8px;
}

.results-empty {
  padding: 32px 0;
}

.steps-header {
  margin-bottom: 8px;
}

.steps-summary,
.variables-hint {
  font-size: 12px;
}

.variables-hint {
  display: block;
  margin-bottom: 8px;
}
</style>
