<template>
  <div class="collection-sidebar">
    <div class="switcher-row">
      <n-popover
        v-model:show="switcherOpen"
        trigger="click"
        placement="bottom-start"
        :show-arrow="false"
        width="trigger"
        class="switcher-popover"
      >
        <template #trigger>
          <button type="button" class="switcher" :aria-label="t('collections.switch')" aria-haspopup="menu">
            <span v-if="current" class="swatch" :style="{ backgroundColor: colorOf(current) }">{{ initialOf(current) }}</span>
            <n-icon v-else :component="CollectionsIcon" size="20" class="swatch-empty" />
            <span class="switcher-text">
              <span class="switcher-label">{{ t('collections.collection') }}</span>
              <span class="switcher-name">{{ current?.Name ?? t('collections.noneSelected') }}</span>
            </span>
            <n-tooltip v-if="current && !current.Path" trigger="hover" :delay="300">
              <template #trigger>
                <span class="unsaved-dot" />
              </template>
              {{ t('collections.unsaved') }}
            </n-tooltip>
            <n-icon :component="ChevronDownIcon" size="14" class="switcher-chevron" />
          </button>
        </template>

        <div class="menu" role="menu" :style="menuColors">
          <template v-if="collections.length">
            <div class="menu-heading">{{ t('collections.open') }}</div>
            <button
              v-for="collection in collections"
              :key="collection.Id"
              type="button"
              role="menuitem"
              class="menu-item"
              :class="{ active: collection === current }"
              @click="choose(collection)"
            >
              <span class="swatch swatch--small" :style="{ backgroundColor: colorOf(collection) }">{{ initialOf(collection) }}</span>
              <span class="menu-item-name">{{ collection.Name }}</span>
              <n-icon v-if="collection === current" :component="CheckIcon" size="14" />
            </button>
            <div class="menu-divider" />
          </template>
          <button type="button" role="menuitem" class="menu-item" @click="act('add-collection')">
            <n-icon :component="AddIcon" size="16" />{{ t('collections.add') }}
          </button>
          <button type="button" role="menuitem" class="menu-item" @click="act('load-collection')">
            <n-icon :component="FolderOpenIcon" size="16" />{{ t('collections.load') }}
          </button>
          <button type="button" role="menuitem" class="menu-item" @click="act('import-collection')">
            <n-icon :component="ImportIcon" size="16" />{{ t('collections.import') }}
          </button>
          <template v-if="current">
            <div class="menu-divider" />
            <button type="button" role="menuitem" class="menu-item" @click="actOn('edit-collection', current)">
              <n-icon :component="EditIcon" size="16" />{{ t('collections.edit') }}
            </button>
            <button type="button" role="menuitem" class="menu-item" @click="act('save-collection')">
              <n-icon :component="SaveIcon" size="16" />{{ t('collections.save') }}
            </button>
            <button type="button" role="menuitem" class="menu-item" @click="act('export-collection')">
              <n-icon :component="ExportIcon" size="16" />{{ t('collections.export') }}
            </button>
            <button type="button" role="menuitem" class="menu-item" @click="actOn('run-collection', current)">
              <n-icon :component="RunIcon" size="16" />{{ t('collectionRunner.run') }}
            </button>
            <button type="button" role="menuitem" class="menu-item menu-item--danger" @click="confirmDelete(current)">
              <n-icon :component="DeleteIcon" size="16" />{{ t('collections.deleteCollection') }}
            </button>
          </template>
        </div>
      </n-popover>
    </div>

    <!-- Hidden rather than removed: the picker also holds the environments. -->
    <div v-show="current" class="environment-row">
      <slot name="environment" />
    </div>

    <div v-if="activeCollection && current && activeCollection !== current" class="elsewhere" role="status">
      <span>{{ t('collections.activeElsewhere', { name: activeCollection.Name }) }}</span>
      <button type="button" class="elsewhere-button" @click="emit('select-collection', activeCollection)">
        {{ t('collections.showIt') }}
      </button>
    </div>

    <template v-if="current">
      <div class="tree">
        <slot />
      </div>
      <slot name="plans" />
      <slot name="suites" />
    </template>
    <div v-else class="empty">
      <n-empty :description="t('collections.emptyState')" size="small">
        <template #icon><n-icon :component="CollectionsIllustration" /></template>
      </n-empty>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * The one sidebar: a switcher naming the current collection, holding every
 * collection action, above that collection's tree.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NPopover, NIcon, NTooltip, NEmpty, useDialog, useThemeVars } from 'naive-ui'
import {
  CollectionsIcon, CollectionsIllustration, ChevronDownIcon, CheckIcon, AddIcon, FolderOpenIcon,
  ImportIcon, EditIcon, SaveIcon, ExportIcon, RunIcon, DeleteIcon
} from '../icons'
import type { ApiCollection } from '@shared/models/api/apiCollection'
import { collectionColor } from '@shared/models/api/collectionColor'

const props = defineProps<{
  collections: ApiCollection[]
  current: ApiCollection | null
  activeCollection: ApiCollection | null
}>()

type Action = 'add-collection' | 'load-collection' | 'import-collection' | 'save-collection' | 'export-collection'
type CollectionAction = 'select-collection' | 'edit-collection' | 'run-collection' | 'delete-collection'

const emit = defineEmits<{
  (e: Action): void
  (e: CollectionAction, collection: ApiCollection): void
}>()

const { t } = useI18n()
const dialog = useDialog()
const themeVars = useThemeVars()
const switcherOpen = ref(false)

/**
 * The menu renders in a popover outside this component, where the theme
 * colours bound in the stylesheet aren't defined, so it gets them directly.
 */
const menuColors = computed(() => ({
  '--menu-active': themeVars.value.pressedColor,
  '--menu-text': themeVars.value.textColor2,
  '--menu-text-strong': themeVars.value.textColor1,
  '--menu-muted': themeVars.value.textColor3,
  '--menu-divider': themeVars.value.dividerColor,
  '--menu-danger': themeVars.value.errorColor,
  '--menu-focus': themeVars.value.primaryColor,
}))

const colorOf = collectionColor
const initialOf = (collection: ApiCollection) => (collection.Name.trim()[0] ?? '?').toUpperCase()

function choose(collection: ApiCollection): void {
  actOn('select-collection', collection)
}

function act(action: Action): void {
  switcherOpen.value = false
  emit(action)
}

function actOn(action: CollectionAction, collection: ApiCollection): void {
  switcherOpen.value = false
  emit(action, collection)
}

function confirmDelete(collection: ApiCollection): void {
  switcherOpen.value = false
  dialog.warning({
    title: t('collections.deleteCollection'),
    content: t('collections.confirmDelete'),
    positiveText: t('common.delete'),
    negativeText: t('common.cancel'),
    onPositiveClick: () => emit('delete-collection', collection),
  })
}
</script>

<style scoped>
.collection-sidebar {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.switcher-row {
  padding: 10px 12px 8px;
  flex-shrink: 0;
}

.switcher {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border: 1px solid v-bind('themeVars.borderColor');
  border-radius: 8px;
  background: v-bind('themeVars.cardColor');
  color: v-bind('themeVars.textColor1');
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.switcher:hover {
  background: v-bind('themeVars.hoverColor');
}

.menu-item:focus-visible {
  outline: 2px solid var(--menu-focus);
  outline-offset: -2px;
}

.switcher:focus-visible,
.elsewhere-button:focus-visible {
  outline: 2px solid v-bind('themeVars.primaryColor');
  outline-offset: -2px;
}

.swatch {
  width: 22px;
  height: 22px;
  border-radius: 5px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #141418;
  font-size: 12px;
  font-weight: 600;
}

.swatch--small {
  width: 18px;
  height: 18px;
  font-size: 11px;
}

.swatch-empty {
  color: v-bind('themeVars.textColor3');
}

.switcher-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.switcher-label {
  font-size: 11px;
  color: v-bind('themeVars.textColor3');
}

.switcher-name {
  font-size: 14px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.switcher-chevron {
  color: v-bind('themeVars.textColor3');
}

.unsaved-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  background-color: v-bind('themeVars.warningColor');
}

.menu {
  display: flex;
  flex-direction: column;
  padding: 2px 0;
  min-width: 200px;
}

.menu-heading {
  font-size: 11px;
  color: var(--menu-muted);
  padding: 4px 8px;
}

.menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--menu-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

/* The popover is the hover colour in the dark theme, so the current one is tinted instead. */
.menu-item.active {
  background: color-mix(in srgb, var(--menu-focus) 18%, transparent);
  color: var(--menu-text-strong);
}

.menu-item:hover,
.menu-item:focus-visible {
  background: var(--menu-active);
  color: var(--menu-text-strong);
}

.menu-item--danger,
.menu-item--danger:hover {
  color: var(--menu-danger);
}

.menu-item-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.menu-divider {
  height: 1px;
  margin: 6px 0;
  background: var(--menu-divider);
}

.environment-row {
  padding: 0 12px 10px;
  flex-shrink: 0;
}

.elsewhere {
  margin: 0 12px 8px;
  padding: 8px 10px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  background: color-mix(in srgb, v-bind('themeVars.warningColor') 14%, transparent);
  color: v-bind('themeVars.textColor1');
}

.elsewhere span {
  flex: 1;
}

.elsewhere-button {
  border: 0;
  background: none;
  padding: 2px 4px;
  font: inherit;
  font-weight: 600;
  color: v-bind('themeVars.warningColor');
  cursor: pointer;
}

.tree {
  flex: 1;
  min-height: 0;
}

.empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
</style>
