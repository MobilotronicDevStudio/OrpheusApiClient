<template>
  <section class="item-list" :aria-label="title">
    <div class="item-list-header">
      <button type="button" class="item-list-toggle" :aria-expanded="open" @click="open = !open">
        <n-icon :component="open ? ChevronDownIcon : ChevronRightIcon" size="14" />
        <span>{{ title }}</span>
        <span v-if="items.length" class="item-count">{{ items.length }}</span>
      </button>
      <n-tooltip trigger="hover">
        <template #trigger>
          <n-button text :aria-label="labels.add" @click="emit('create')">
            <template #icon><n-icon :component="AddIcon" size="18" /></template>
          </n-button>
        </template>
        {{ labels.add }}
      </n-tooltip>
    </div>

    <div v-if="open" class="item-rows">
      <div v-if="!items.length" class="item-empty">{{ labels.empty }}</div>
      <div
        v-for="item in items"
        :key="item.id"
        class="item-row"
        :class="{ active: item.id === activeId }"
        role="button"
        tabindex="0"
        @click="emit('open', item.id)"
        @keydown.enter="emit('open', item.id)"
      >
        <n-icon :component="icon" size="14" class="item-icon" />
        <span class="item-name">{{ item.name }}</span>
        <n-tooltip v-if="item.warning" trigger="hover">
          <template #trigger>
            <n-icon :component="WarningIcon" size="14" class="item-warning" />
          </template>
          {{ item.warning }}
        </n-tooltip>
        <span class="item-actions" @click.stop>
          <n-tooltip trigger="hover">
            <template #trigger>
              <n-button text size="tiny" :disabled="isRunning(item.id)" :aria-label="labels.run" @click="emit('run', item.id)">
                <template #icon><n-icon :component="RunIcon" size="15" /></template>
              </n-button>
            </template>
            {{ labels.run }}
          </n-tooltip>
          <n-dropdown trigger="click" :options="menuOptions" @select="key => handleMenu(key, item)">
            <n-button text size="tiny" :aria-label="labels.more">
              <template #icon><n-icon :component="SettingsIcon" size="15" /></template>
            </n-button>
          </n-dropdown>
        </span>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
/** A collection's named items below its tree, such as its plans or suites, each opened, run, renamed, duplicated or deleted. */
import { computed, ref, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NDropdown, NIcon, NTooltip, useDialog, useThemeVars } from 'naive-ui'
import { AddIcon, ChevronDownIcon, ChevronRightIcon, RunIcon, SettingsIcon, WarningIcon } from '../icons'

export interface SidebarItem {
  id: string
  name: string
  warning?: string
}

export interface SidebarItemLabels {
  add: string
  empty: string
  run: string
  more: string
  rename: string
  duplicate: string
  delete: string
  confirmDelete: (name: string) => string
}

const props = defineProps<{
  title: string
  icon: Component
  items: SidebarItem[]
  /** The item in the active tab, highlighted. */
  activeId: string | null
  labels: SidebarItemLabels
  isRunning: (id: string) => boolean
}>()

type ItemAction = 'open' | 'run' | 'rename' | 'duplicate' | 'delete'

const emit = defineEmits<{
  (e: 'create'): void
  (e: ItemAction, id: string): void
}>()

const { t } = useI18n()
const dialog = useDialog()
const themeVars = useThemeVars()
const open = ref(true)

const menuOptions = computed(() => [
  { label: props.labels.rename, key: 'rename' },
  { label: props.labels.duplicate, key: 'duplicate' },
  { type: 'divider', key: 'divider' },
  { label: props.labels.delete, key: 'delete' },
])

function handleMenu(key: string, item: SidebarItem): void {
  if (key === 'rename') emit('rename', item.id)
  else if (key === 'duplicate') emit('duplicate', item.id)
  else if (key === 'delete') confirmDelete(item)
}

function confirmDelete(item: SidebarItem): void {
  dialog.warning({
    title: props.labels.delete,
    content: props.labels.confirmDelete(item.name),
    positiveText: t('common.delete'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => emit('delete', item.id),
  })
}
</script>

<style scoped>
.item-list {
  flex-shrink: 0;
  max-height: 30%;
  display: flex;
  flex-direction: column;
  border-top: 1px solid v-bind('themeVars.dividerColor');
  padding: 6px 0 8px;
}

.item-list-header {
  display: flex;
  align-items: center;
  padding: 0 12px;
}

.item-list-toggle {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
  border: 0;
  background: none;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  color: v-bind('themeVars.textColor2');
  cursor: pointer;
  text-align: left;
}

.item-count {
  font-weight: 400;
  color: v-bind('themeVars.textColor3');
}

.item-rows {
  overflow-y: auto;
  padding: 2px 8px 0;
}

.item-empty {
  padding: 6px 8px;
  font-size: 12px;
  color: v-bind('themeVars.textColor3');
}

.item-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
}

.item-row:hover {
  background-color: v-bind('themeVars.hoverColor');
}

.item-row.active {
  background-color: v-bind('themeVars.pressedColor');
}

.item-row:focus-visible,
.item-list-toggle:focus-visible {
  outline: 2px solid v-bind('themeVars.primaryColor');
  outline-offset: -2px;
}

.item-icon {
  color: v-bind('themeVars.textColor3');
}

.item-warning {
  color: v-bind('themeVars.warningColor');
}

.item-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
</style>
