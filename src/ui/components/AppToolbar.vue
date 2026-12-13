<template>
  <header class="app-toolbar">
    <div class="toolbar-start">
      <n-tooltip :delay="500">
        <template #trigger>
          <n-button
            size="small"
            quaternary
            :aria-label="t(sidebarOpen ? 'layout.hideSidebar' : 'layout.showSidebar')"
            :aria-pressed="sidebarOpen"
            @click="emit('toggle-sidebar')"
          >
            <template #icon><n-icon :component="SidebarIcon" /></template>
          </n-button>
        </template>
        {{ t(sidebarOpen ? 'layout.hideSidebar' : 'layout.showSidebar') }}
      </n-tooltip>

      <span class="toolbar-divider" aria-hidden="true" />
      <n-dropdown trigger="click" :options="environmentActions" @select="(key: string) => emit('environments', key as EnvironmentAction)">
        <n-button size="small" quaternary :aria-label="t('environments.title')">
          <template #icon><n-icon :component="EnvironmentIcon" /></template>
          {{ t('environments.title') }}
        </n-button>
      </n-dropdown>
      <n-tooltip :delay="500">
        <template #trigger>
          <n-button size="small" quaternary circle :aria-label="t('globals.manage')" @click="emit('open-globals')">
            <template #icon><n-icon :component="VariablesIcon" /></template>
          </n-button>
        </template>
        {{ t('globals.manage') }}
      </n-tooltip>
      <n-tooltip :delay="500">
        <template #trigger>
          <n-button size="small" quaternary circle :aria-label="t('cookies.manage')" @click="emit('open-cookies')">
            <template #icon><n-icon :component="CookieIcon" /></template>
          </n-button>
        </template>
        {{ t('cookies.manage') }}
      </n-tooltip>
      <n-tooltip :delay="500">
        <template #trigger>
          <n-button size="small" quaternary circle :aria-label="t('shortcuts.title')" @click="emit('open-shortcuts')">
            <template #icon><n-icon :component="KeyboardIcon" /></template>
          </n-button>
        </template>
        {{ t('shortcuts.title') }}
      </n-tooltip>
      <n-tooltip :delay="500">
        <template #trigger>
          <n-button size="small" quaternary circle :aria-label="t('commandLine.open')" @click="emit('open-command-line')">
            <template #icon><n-icon :component="TerminalIcon" /></template>
          </n-button>
        </template>
        {{ t('commandLine.open') }}
      </n-tooltip>
    </div>

    <nav class="breadcrumb-slot" :aria-label="t('layout.location')">
      <div v-if="request && collection" class="breadcrumb">
        <button type="button" class="crumb-collection" :title="t('collections.switch')" @click="emit('show-collection')">
          <span class="swatch" :style="{ backgroundColor: collectionColor(collection) }">{{ initial }}</span>
          <span class="crumb-collection-name">{{ collection.Name }}</span>
          <span class="crumb-environment" :class="{ 'crumb-environment--none': !environment }">
            <n-icon :component="EnvironmentIcon" size="13" />{{ environment?.Name ?? t('environments.noEnvironment') }}
          </span>
        </button>
        <template v-for="(folder, index) in folders" :key="index">
          <span class="crumb-separator" aria-hidden="true">/</span>
          <span class="crumb-folder">{{ folder }}</span>
        </template>
        <span class="crumb-separator" aria-hidden="true">/</span>
        <span class="crumb-method" :style="{ color: verbColor }">{{ request.Verb }}</span>
        <span class="crumb-request" aria-current="page">{{ request.Name || t('requests.newRequest') }}</span>
        <span v-if="request.AssistantEdited" class="crumb-badge">{{ t('layout.notReviewed') }}</span>
      </div>
    </nav>

    <div class="toolbar-end">
      <n-button
        size="small"
        :secondary="assistantOpen"
        :quaternary="!assistantOpen"
        :type="assistantOpen ? 'primary' : 'default'"
        :aria-pressed="assistantOpen"
        @click="emit('toggle-assistant')"
      >
        <template #icon><n-icon :component="SparkleIcon" /></template>
        {{ t('assistant.title') }}
      </n-button>
    </div>
  </header>
</template>

<script setup lang="ts">
/**
 * The bar across the top: the sidebar toggle and app-wide settings, where the
 * open request lives and which environment it runs against, and the assistant
 * toggle. It stays put whatever is hidden.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { h } from 'vue'
import { NButton, NIcon, NTooltip, NDropdown, useThemeVars } from 'naive-ui'
import { SidebarIcon, SparkleIcon, VariablesIcon, CookieIcon, KeyboardIcon, TerminalIcon, EnvironmentIcon, SettingsIcon, FolderOpenIcon, ImportIcon } from '../icons'
import type { ApiCollection } from '@shared/models/api/apiCollection'
import type { ApiRequest } from '@shared/models/api/apiRequest'
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { collectionColor } from '@shared/models/api/collectionColor'
import { verbColors } from '../verbColors'

const props = defineProps<{
  sidebarOpen: boolean
  assistantOpen: boolean
  collection: ApiCollection | null
  folders: string[]
  request: ApiRequest | null
  /** The environment that collection's requests run against. */
  environment: ApiEnvironment | null
}>()

const emit = defineEmits<{
  (e: 'toggle-sidebar'): void
  (e: 'toggle-assistant'): void
  (e: 'show-collection'): void
  /** Manage, load or import environments: the list every collection picks from. */
  (e: 'environments', action: EnvironmentAction): void
  (e: 'open-globals'): void
  (e: 'open-cookies'): void
  (e: 'open-shortcuts'): void
  /** The orpheus command on the PATH, and instructions for coding agents. */
  (e: 'open-command-line'): void
}>()

const { t } = useI18n()
const themeVars = useThemeVars()

type EnvironmentAction = 'manage' | 'load' | 'import'

const icon = (component: object) => () => h(NIcon, { component })
const environmentActions = computed(() => [
  { key: 'manage', label: t('environments.manage'), icon: icon(SettingsIcon) },
  { key: 'load', label: t('environments.load'), icon: icon(FolderOpenIcon) },
  { key: 'import', label: t('environments.importPostman'), icon: icon(ImportIcon) },
])

const initial = computed(() => (props.collection?.Name.trim()[0] ?? '?').toUpperCase())
const verbColor = computed(() => (props.request ? verbColors[props.request.Verb] : undefined))
</script>

<style scoped>
/*
 * Equal outer columns keep the breadcrumb centred on the window, whatever the
 * width of the controls either side; neither side shrinks below its content.
 */
.app-toolbar {
  height: 44px;
  flex-shrink: 0;
  display: grid;
  grid-template-columns: minmax(max-content, 1fr) minmax(0, auto) minmax(max-content, 1fr);
  align-items: center;
  gap: 12px;
  padding: 0 10px;
  border-bottom: 1px solid v-bind('themeVars.borderColor');
  background: v-bind('themeVars.cardColor');
}

.toolbar-start {
  display: flex;
  align-items: center;
  gap: 8px;
}

.toolbar-divider {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: v-bind('themeVars.dividerColor');
}

.toolbar-end {
  display: flex;
  justify-content: flex-end;
}

.breadcrumb-slot {
  min-width: 0;
  display: flex;
  justify-content: center;
}

.breadcrumb {
  min-width: 0;
  max-width: 100%;
  height: 30px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px 0 4px;
  border: 1px solid v-bind('themeVars.borderColor');
  border-radius: 8px;
  font-size: 13px;
  color: v-bind('themeVars.textColor2');
}

.crumb-collection {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  padding: 3px 6px;
  border: 0;
  border-radius: 5px;
  background: none;
  font: inherit;
  color: v-bind('themeVars.textColor1');
  cursor: pointer;
}

.crumb-collection:hover {
  background: v-bind('themeVars.hoverColor');
}

.crumb-collection:focus-visible {
  outline: 2px solid v-bind('themeVars.primaryColor');
  outline-offset: -2px;
}

.swatch {
  width: 16px;
  height: 16px;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #141418;
  font-size: 10px;
  font-weight: 600;
}

.crumb-collection-name {
  font-weight: 600;
}

.crumb-environment {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 4px;
  padding: 1px 8px;
  border-radius: 10px;
  font-size: 12px;
  font-weight: 500;
  color: v-bind('themeVars.textColor2');
  background: v-bind('themeVars.actionColor');
}

.crumb-environment--none {
  color: v-bind('themeVars.textColor3');
  font-style: italic;
}

.crumb-separator {
  color: v-bind('themeVars.textColor3');
}

.crumb-folder {
  white-space: nowrap;
}

.crumb-method {
  font-size: 11px;
  font-weight: 600;
}

.crumb-request {
  min-width: 0;
  font-weight: 600;
  color: v-bind('themeVars.textColor1');
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.crumb-badge {
  flex-shrink: 0;
  font-size: 11px;
  padding: 1px 8px;
  border-radius: 10px;
  color: v-bind('themeVars.warningColor');
  background: color-mix(in srgb, v-bind('themeVars.warningColor') 14%, transparent);
}
</style>
