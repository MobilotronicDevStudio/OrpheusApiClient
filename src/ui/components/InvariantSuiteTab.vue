<template>
  <div class="suite-tab">
    <div class="suite-toolbar">
      <div class="suite-title">
        <span class="suite-name">{{ tab.suite.Name }}</span>
        <span class="suite-collection">{{ tab.collection.Name }}</span>
      </div>
      <n-select
        :value="draft.form.settings.EnvironmentId ?? null"
        :options="environmentOptions"
        :placeholder="t('plans.collectionEnvironment')"
        clearable
        size="small"
        class="suite-environment"
        :status="environmentMissing || !allowed ? 'warning' : undefined"
        @update:value="setEnvironment"
      ><template #arrow><ChevronDownIcon /></template></n-select>
      <n-button size="small" :disabled="!draft.isDirty" @click="emit('save')">
        <template #icon><n-icon :component="SaveIcon" /></template>
        {{ t('common.save') }}
      </n-button>
      <n-button v-if="running" size="small" type="error" :disabled="tab.results.stopping" @click="emit('stop')">
        {{ t('suites.stop') }}
      </n-button>
      <n-button v-else type="primary" size="small" :disabled="!canRun" @click="emit('run')">
        <template #icon><n-icon :component="RunIcon" /></template>
        {{ t('suites.explore') }}
      </n-button>
    </div>

    <n-alert v-if="tab.suite.AssistantEdited" type="warning" :show-icon="true" class="suite-alert">
      {{ t('assistant.review.suiteBanner') }}
      <n-button size="tiny" secondary type="warning" class="alert-action" @click="emit('reviewed')">
        {{ t('assistant.review.markReviewed') }}
      </n-button>
    </n-alert>
    <n-alert v-if="environmentMissing" type="warning" :show-icon="true" class="suite-alert">
      {{ t('suites.environmentMissing') }}
    </n-alert>
    <n-alert v-if="!environment" type="warning" :show-icon="true" class="suite-alert">
      {{ t('suites.noEnvironment') }}
    </n-alert>
    <n-alert v-else-if="!allowed" type="warning" :show-icon="true" class="suite-alert">
      {{ t('suites.notAllowed', { name: environment.Name }) }}
      <n-button size="tiny" secondary type="warning" class="alert-action" @click="emit('manage-environments')">
        {{ t('suites.openEnvironments') }}
      </n-button>
    </n-alert>
    <n-alert v-if="problems.length" type="info" :show-icon="true" class="suite-alert">
      <div v-for="problem in problems" :key="problem">{{ problem }}</div>
    </n-alert>

    <n-tabs v-model:value="section" type="line" size="small" class="suite-sections" animated>
      <n-tab-pane name="test" :tab="t('suites.tree.tab')">
        <div class="suite-split">
          <div class="suite-tree-pane">
            <SuiteTree
              :draft="draft"
              :collection="tab.collection"
              :selected="selected"
              @select="key => select(key)"
              @add-requests="pick('actions')"
              @add-rule="addRule"
              @remove-action="removeAction"
              @remove-rule="removeRule"
            />
          </div>
          <div class="suite-detail">
            <SuiteRulePane
              v-if="selectedRule"
              :key="selectedRule"
              :draft="draft"
              :rule-id="selectedRule"
              :focus-title="justAdded === selectedRule"
              @add-reads="id => pick({ rule: id })"
            />
            <n-scrollbar v-else class="suite-pane">
              <SuiteRequestPane
                v-if="selectedAction"
                :draft="draft"
                :collection="tab.collection"
                :action-id="selectedAction"
                :known-variables="knownVariables"
              />
              <div v-else-if="selected === 'server'" class="detail-body">
                <div class="detail-title">{{ t('suites.tree.serverRule') }}</div>
                <n-text depth="3" class="detail-hint">{{ t('suites.tree.serverRuleHint') }}</n-text>
                <n-switch v-model:value="draft.form.noServerErrors" />
              </div>
              <div v-else-if="selected === 'settings'" class="detail-body">
                <div class="detail-title">{{ t('suites.tree.settings') }}</div>
                <SuiteRequestList
                  :views="draft.refViews('setup')"
                  :title="t('suites.tree.startWith')"
                  :hint="t('suites.tree.startWithHint')"
                  :empty="t('suites.tree.startWithEmpty')"
                  @add="pick('setup')"
                  @remove="index => draft.removeRef('setup', index)"
                  @move="(from, to) => draft.moveRef('setup', from, to)"
                />
                <div v-if="draft.otherInputs.length" class="other-values">
                  <div class="detail-subtitle">{{ t('suites.tree.otherValues') }}</div>
                  <n-text depth="3" class="detail-hint">{{ t('suites.tree.otherValuesHint') }}</n-text>
                  <SuiteInputRow v-for="index in draft.otherInputs" :key="draft.form.inputs[index].Name" :draft="draft" :index="index" />
                </div>
                <SuiteSettingsForm :draft="draft" :rate="tab.results.lastRate" />
              </div>
              <div v-else class="detail-body">
                <div class="detail-title">{{ selected === 'rules' ? t('suites.tree.rules') : t('suites.tree.requests') }}</div>
                <n-text depth="3" class="detail-hint">{{ selected === 'rules' ? t('suites.tree.rulesHint') : t('suites.tree.requestsHint') }}</n-text>
                <n-button size="small" @click="selected === 'rules' ? addRule() : pick('actions')">
                  <template #icon><n-icon :component="AddIcon" /></template>
                  {{ selected === 'rules' ? t('suites.tree.addRule') : t('suites.addRequests') }}
                </n-button>
              </div>
            </n-scrollbar>
          </div>
        </div>
      </n-tab-pane>
      <n-tab-pane name="failures" :tab="t('suites.savedFailures') + (tab.suite.SavedFailures.length ? ` (${tab.suite.SavedFailures.length})` : '')">
        <n-scrollbar class="suite-pane">
          <div class="suite-pane-body">
            <div class="failures-header">
              <n-text depth="3" class="failures-hint">{{ t('suites.savedFailuresHint') }}</n-text>
              <n-button size="small" :disabled="!tab.suite.SavedFailures.length || !canRun" @click="emit('replay')">
                <template #icon><n-icon :component="RetryIcon" /></template>
                {{ t('suites.replayAll') }}
              </n-button>
            </div>
            <n-empty v-if="!tab.suite.SavedFailures.length" size="small" :description="t('suites.noSavedFailures')" class="suite-empty" />
            <div v-for="failure in tab.suite.SavedFailures" :key="failure.Id" class="failure-row">
              <span class="failure-text">
                <span class="failure-rule">{{ failure.Rule }}</span>
                <n-text depth="3" class="failure-meta">
                  {{ t('suites.failureMeta', { steps: failure.Steps.filter(step => step.Kind === 'action').length, seed: failure.Seed, date: dateOf(failure.FoundAt) }) }}
                </n-text>
              </span>
              <n-button text size="tiny" :disabled="!canRun" :aria-label="t('suites.replay')" @click="emit('replay', [failure])">
                <template #icon><n-icon :component="RetryIcon" size="15" /></template>
              </n-button>
              <n-button text size="tiny" type="error" :aria-label="t('suites.removeFailure')" @click="emit('remove-failure', failure.Id)">
                <template #icon><n-icon :component="DeleteIcon" size="15" /></template>
              </n-button>
            </div>
          </div>
        </n-scrollbar>
      </n-tab-pane>
      <n-tab-pane name="results" :tab="t('plans.results')">
        <n-scrollbar class="suite-pane">
          <n-empty v-if="!tab.results.started" size="small" :description="t('suites.noResults')" class="suite-empty" />
          <ExplorationResultsPanel
            v-else
            :results="tab.results"
            :inputs="draft.form.inputs"
            :saved="shownFailureSaved"
            :running="running"
            @save="(failure, seed) => emit('save-failure', failure, seed)"
            @replay="failure => emit('replay', [unsavedFailure(failure)])"
          />
        </n-scrollbar>
      </n-tab-pane>
    </n-tabs>

    <PlanStepPicker
      v-model:show="showPicker"
      :collection="tab.collection"
      :title="t('suites.pickTitle')"
      :hint="t('suites.pickHint')"
      @add="addPicked"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * The editor of one invariant suite: its requests, rules and settings as a
 * tree beside the part picked, the failures it keeps, and its latest exploration.
 * Edits stay in the tab's draft until saved; an exploration takes them as they are.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NAlert, NButton, NEmpty, NIcon, NScrollbar, NSelect, NSwitch, NTabPane, NTabs, NText, useThemeVars
} from 'naive-ui'
import { AddIcon, ChevronDownIcon, DeleteIcon, RetryIcon, RunIcon, SaveIcon } from '../icons'
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import type { SavedFailure } from '@shared/models/api/invariantSuite'
import type { ExplorationFailure } from '@shared/types/explorationTypes'
import type { SuiteTab } from '../workspace/workspaceTabs'
import type { SuiteList } from '../workspace/suiteDraft'
import type { PlanTarget } from '../workspace/planDraft'
import { InvariantSuiteActions } from '../workspace/invariantSuites'
import SuiteTree from './SuiteTree.vue'
import SuiteRulePane from './SuiteRulePane.vue'
import SuiteRequestPane from './SuiteRequestPane.vue'
import SuiteRequestList from './SuiteRequestList.vue'
import SuiteInputRow from './SuiteInputRow.vue'
import SuiteSettingsForm from './SuiteSettingsForm.vue'
import ExplorationResultsPanel from './ExplorationResultsPanel.vue'
import PlanStepPicker from './PlanStepPicker.vue'

const props = defineProps<{
  tab: SuiteTab
  environments: ApiEnvironment[]
  /** The environment the collection's requests run against, for a suite bound to none. */
  collectionEnvironment: ApiEnvironment | null
  running: boolean
  /** Variable names the scopes define, so the editor doesn't ask for inputs they already fill. */
  knownVariables: string[]
}>()

const emit = defineEmits<{
  (e: 'run'): void
  (e: 'stop'): void
  (e: 'save'): void
  (e: 'replay', failures?: SavedFailure[]): void
  (e: 'save-failure', failure: ExplorationFailure, seed: number): void
  (e: 'remove-failure', id: string): void
  (e: 'manage-environments'): void
  (e: 'reviewed'): void
}>()

const { t } = useI18n()
const themeVars = useThemeVars()

const section = ref<'test' | 'failures' | 'results'>('test')
const showPicker = ref(false)
/** Where the picked requests go: a list of the suite, or what a rule reads. */
const picking = ref<SuiteList | { rule: string }>('actions')
const justAdded = ref<string | null>(null)

const draft = computed(() => props.tab.draft)

/** The tree node shown: requests, rules, settings, the built-in rule, or one action or rule by id. */
const selected = ref(props.tab.draft.form.rules[0] ? `rule:${props.tab.draft.form.rules[0].Id}` : 'requests')
const selectedRule = computed(() => selected.value.startsWith('rule:') && draft.value.ruleOf(selected.value.slice(5)) ? selected.value.slice(5) : null)
const selectedAction = computed(() => {
  const id = selected.value.startsWith('action:') ? selected.value.slice(7) : null
  return id && draft.value.form.actions.some(action => action.Id === id) ? id : null
})

function select(key: string): void {
  selected.value = key
  justAdded.value = null
}

function addRule(): void {
  const rule = draft.value.addRule(t('suites.tree.newRule'))
  select(`rule:${rule.Id}`)
  justAdded.value = rule.Id
}

function removeRule(id: string): void {
  draft.value.removeRule(id)
  if (selected.value === `rule:${id}`) select('rules')
}

function removeAction(index: number): void {
  const action = draft.value.form.actions[index]
  draft.value.removeRef('actions', index)
  if (action && selected.value === `action:${action.Id}`) select('requests')
}

function addPicked(targets: PlanTarget[]): void {
  const into = picking.value
  if (typeof into === 'object') {
    draft.value.addReads(into.rule, targets)
    return
  }
  const before = draft.value.form[into].length
  draft.value.addRequests(into, targets)
  const first = draft.value.form.actions[before]
  if (into === 'actions' && first) select(`action:${first.Id}`)
}

const environmentOptions = computed(() =>
  props.environments.map(environment => ({ label: environment.Name, value: environment.Id }))
)

const environmentMissing = computed(() => {
  const id = draft.value.form.settings.EnvironmentId
  return !!id && !props.environments.some(environment => environment.Id === id)
})

const environment = computed(() => {
  const id = draft.value.form.settings.EnvironmentId
  const bound = id ? props.environments.find(candidate => candidate.Id === id) : undefined
  return bound ?? props.collectionEnvironment
})

const allowed = computed(() => environment.value?.AllowExploration === true)
const problems = computed(() => draft.value.problems)
const canRun = computed(() => !props.running && allowed.value && !problems.value.length)

const shownFailureSaved = computed(() => {
  const failure = props.tab.results.result?.failure
  return !!failure && InvariantSuiteActions.isSaved(props.tab.suite, failure)
})

function setEnvironment(id: string | null): void {
  const settings = draft.value.form.settings
  if (id) settings.EnvironmentId = id
  else delete settings.EnvironmentId
}

function pick(into: SuiteList | { rule: string }): void {
  picking.value = into
  showPicker.value = true
}

/** A failure shown but not saved, in the shape a replay takes. */
function unsavedFailure(failure: ExplorationFailure): SavedFailure {
  return { Id: 'unsaved', Rule: failure.rule, Steps: failure.steps, Seed: props.tab.results.result?.seed ?? 0, FoundAt: '' }
}

function dateOf(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
}

// An exploration shows its progress as it goes.
watch(() => props.running, running => { if (running) section.value = 'results' })
</script>

<style scoped>
.suite-tab {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding-top: 8px;
}

.suite-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 8px;
}

.suite-title {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.suite-name {
  font-size: 15px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suite-collection {
  font-size: 12px;
  color: v-bind('themeVars.textColor3');
  white-space: nowrap;
}

.suite-environment {
  width: 220px;
}

.suite-alert {
  margin-bottom: 8px;
}

.alert-action {
  margin-left: 8px;
}

.suite-sections {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.suite-sections :deep(.n-tabs-pane-wrapper) {
  flex: 1;
  min-height: 0;
}

.suite-sections :deep(.n-tab-pane) {
  height: 100%;
}

.suite-pane {
  height: 100%;
}

.suite-pane-body {
  padding: 8px 2px 16px;
}

.suite-empty {
  padding: 32px 0;
}

.failures-hint {
  font-size: 12px;
}

.suite-split {
  height: 100%;
  display: flex;
  border-top: 1px solid v-bind('themeVars.borderColor');
}

.suite-tree-pane {
  width: 260px;
  flex: none;
  border-right: 1px solid v-bind('themeVars.borderColor');
}

.suite-detail {
  flex: 1;
  min-width: 0;
  height: 100%;
}

.detail-body {
  padding: 12px 16px 24px;
}

.detail-title {
  font-size: 16px;
  font-weight: 600;
  margin-bottom: 2px;
}

.detail-subtitle {
  font-weight: 600;
  font-size: 13px;
}

.detail-hint {
  display: block;
  font-size: 12px;
  margin-bottom: 12px;
}

.other-values {
  margin-bottom: 20px;
}

.failures-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.failure-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  margin-bottom: 4px;
  border: 1px solid v-bind('themeVars.borderColor');
  border-radius: 6px;
  background: v-bind('themeVars.cardColor');
}

.failure-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.failure-meta {
  font-size: 11px;
}
</style>
