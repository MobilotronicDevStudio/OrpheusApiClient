<template>
  <div class="suite-requests">
    <div class="list-header">
      <div class="list-title">
        <span class="list-name">{{ title }}</span>
        <n-text depth="3" class="list-hint">{{ hint }}</n-text>
      </div>
      <n-button size="small" @click="emit('add')">
        <template #icon><n-icon :component="AddIcon" /></template>
        {{ t('suites.addRequests') }}
      </n-button>
    </div>
    <n-text v-if="!views.length" depth="3" class="list-empty">{{ empty }}</n-text>
    <ol v-else class="refs">
      <li v-for="(view, index) in views" :key="view.ref.Id" class="ref" :class="{ broken: view.broken }">
        <span class="ref-number">{{ index + 1 }}</span>
        <span class="ref-text">
          <span class="ref-name">{{ view.name || t('plans.unnamed') }}</span>
          <span v-if="view.broken" class="ref-broken">{{ t('suites.brokenRequest') }}</span>
          <span v-else-if="view.location" class="ref-location">{{ view.location }}</span>
        </span>
        <n-button text size="tiny" :disabled="index === 0" :aria-label="t('plans.moveUp')" @click="emit('move', index, index - 1)">
          <template #icon><n-icon :component="ArrowUpIcon" size="15" /></template>
        </n-button>
        <n-button text size="tiny" :disabled="index === views.length - 1" :aria-label="t('plans.moveDown')" @click="emit('move', index, index + 1)">
          <template #icon><n-icon :component="ArrowDownIcon" size="15" /></template>
        </n-button>
        <n-button text size="tiny" type="error" :aria-label="t('suites.removeRequest')" @click="emit('remove', index)">
          <template #icon><n-icon :component="DeleteIcon" size="15" /></template>
        </n-button>
      </li>
    </ol>
  </div>
</template>

<script setup lang="ts">
/** Requests a suite sends in order: those that start each run, or those a rule reads. */
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NText, useThemeVars } from 'naive-ui'
import { AddIcon, ArrowDownIcon, ArrowUpIcon, DeleteIcon } from '../icons'
import type { SuiteRefView } from '../workspace/suiteDraft'

defineProps<{
  views: SuiteRefView[]
  title: string
  hint: string
  empty: string
}>()

const emit = defineEmits<{
  (e: 'add'): void
  (e: 'remove', index: number): void
  (e: 'move', from: number, to: number): void
}>()

const { t } = useI18n()
const themeVars = useThemeVars()
</script>

<style scoped>
.suite-requests {
  margin-bottom: 20px;
}

.list-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 6px;
}

.list-title {
  display: flex;
  flex-direction: column;
}

.list-name {
  font-weight: 600;
  font-size: 13px;
}

.list-hint,
.list-empty {
  font-size: 12px;
}

.refs {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ref {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid v-bind('themeVars.borderColor');
  border-radius: 6px;
  background: v-bind('themeVars.cardColor');
}

.ref.broken {
  border-color: v-bind('themeVars.warningColor');
}

.ref-number {
  min-width: 18px;
  font-size: 12px;
  color: v-bind('themeVars.textColor3');
  text-align: right;
}

.ref-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.3;
}

.ref-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ref-location {
  font-size: 11px;
  color: v-bind('themeVars.textColor3');
}

.ref-broken {
  font-size: 11px;
  color: v-bind('themeVars.warningColor');
}
</style>
