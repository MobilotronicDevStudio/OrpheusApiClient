<template>
  <div class="step-list">
    <n-empty v-if="!views.length" size="small" :description="t('plans.noSteps')" class="step-empty" />
    <ol v-else class="steps">
      <li
        v-for="(view, index) in views"
        :key="view.step.Id"
        class="step"
        :class="{ broken: view.broken, disabled: !view.step.Enabled, 'drop-target': dropIndex === index && dragIndex !== index }"
        draggable="true"
        @dragstart="startDrag($event, index)"
        @dragover.prevent="dropIndex = index"
        @dragleave="dropIndex === index && (dropIndex = null)"
        @drop.prevent="drop(index)"
        @dragend="endDrag"
      >
        <span class="step-number">{{ index + 1 }}</span>
        <n-checkbox
          :checked="view.step.Enabled"
          :aria-label="t('plans.enabled')"
          @update:checked="(enabled: boolean) => draft.setEnabled(index, enabled)"
        />
        <n-icon :component="view.step.Kind === 'folder' ? FolderIcon : RequestIcon" size="15" class="step-kind" />
        <span class="step-text">
          <span class="step-name">{{ view.name || t('plans.unnamed') }}</span>
          <span v-if="view.broken" class="step-broken">
            {{ t(view.step.Kind === 'folder' ? 'plans.brokenFolder' : 'plans.brokenRequest') }}
          </span>
          <span v-else-if="view.location" class="step-location">{{ view.location }}</span>
          <span v-if="warnings[index]?.late.length" class="step-flow">
            {{ t('plans.usesLate', { names: warnings[index].late.join(', ') }) }}
          </span>
          <span v-if="warnings[index]?.missing.length" class="step-flow">
            {{ t('plans.usesMissing', { names: warnings[index].missing.join(', ') }) }}
          </span>
        </span>
        <n-input-number
          :value="view.step.Repeat"
          :min="PLAN_LIMITS.repeat.min"
          :max="PLAN_LIMITS.repeat.max"
          size="tiny"
          class="step-repeat"
          :aria-label="t('plans.repeat')"
          @update:value="(repeat: number | null) => draft.setRepeat(index, repeat ?? 1)"
        >
          <template #prefix>×</template>
        </n-input-number>
        <n-button text size="tiny" :disabled="index === 0" :aria-label="t('plans.moveUp')" @click="draft.moveStep(index, index - 1)">
          <template #icon><n-icon :component="ArrowUpIcon" size="15" /></template>
        </n-button>
        <n-button text size="tiny" :disabled="index === views.length - 1" :aria-label="t('plans.moveDown')" @click="draft.moveStep(index, index + 1)">
          <template #icon><n-icon :component="ArrowDownIcon" size="15" /></template>
        </n-button>
        <n-button text size="tiny" type="error" :aria-label="t('plans.removeStep')" @click="draft.removeStep(index)">
          <template #icon><n-icon :component="DeleteIcon" size="15" /></template>
        </n-button>
      </li>
    </ol>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NCheckbox, NEmpty, NIcon, NInputNumber, useThemeVars } from 'naive-ui'
import { ArrowDownIcon, ArrowUpIcon, DeleteIcon, FolderIcon, RequestIcon } from '../icons'
import { PLAN_LIMITS } from '@shared/models/api/executionPlan'
import type { PlanDraft } from '../workspace/planDraft'

const props = defineProps<{
  draft: PlanDraft
  /** Variable names the scopes define, so only the ones nothing sets are flagged. */
  known?: string[]
}>()

const { t } = useI18n()
const themeVars = useThemeVars()

const views = computed(() => props.draft.stepViews)
const warnings = computed(() => props.draft.flowWarnings(props.known ?? []))
const dragIndex = ref<number | null>(null)
const dropIndex = ref<number | null>(null)

function startDrag(event: DragEvent, index: number): void {
  dragIndex.value = index
  event.dataTransfer?.setData('text/plain', String(index))
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}

function drop(index: number): void {
  if (dragIndex.value !== null) props.draft.moveStep(dragIndex.value, index)
  endDrag()
}

function endDrag(): void {
  dragIndex.value = null
  dropIndex.value = null
}
</script>

<style scoped>
.step-empty {
  padding: 24px 0;
}

.steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.step {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid v-bind('themeVars.borderColor');
  border-radius: 6px;
  background: v-bind('themeVars.cardColor');
  cursor: grab;
}

.step.drop-target {
  border-color: v-bind('themeVars.primaryColor');
}

.step.disabled .step-text {
  opacity: 0.5;
}

.step.broken {
  border-color: v-bind('themeVars.warningColor');
}

.step-number {
  min-width: 18px;
  font-size: 12px;
  color: v-bind('themeVars.textColor3');
  text-align: right;
}

.step-kind {
  color: v-bind('themeVars.textColor3');
}

.step-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.3;
}

.step-name,
.step-location {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-location {
  font-size: 11px;
  color: v-bind('themeVars.textColor3');
}

.step-broken,
.step-flow {
  font-size: 11px;
  color: v-bind('themeVars.warningColor');
}

.step-repeat {
  width: 84px;
}
</style>
