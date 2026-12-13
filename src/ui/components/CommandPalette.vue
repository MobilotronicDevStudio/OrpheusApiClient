<script setup lang="ts">
/**
 * Ctrl/Cmd+K palette for running any shortcut action by name.
 *
 * Commands come from the shortcut table, so the palette and the key bindings
 * always offer the same set, and each row shows its own binding; the palette
 * doubles as a way to learn the shortcuts.
 */
import { ref, computed, watch, nextTick } from 'vue'
import { NModal, NInput, NIcon, NEmpty, useThemeVars } from 'naive-ui'
import { SearchIcon, SearchIllustration } from '../icons'
import { useI18n } from 'vue-i18n'
import { SHORTCUTS, formatShortcut, type ShortcutAction } from '../shortcuts'

const { t } = useI18n()
const themeVars = useThemeVars()

const visible = defineModel<boolean>('show', { required: true })

const emit = defineEmits<{
  (e: 'run', action: ShortcutAction): void
}>()

const query = ref('')
const activeIndex = ref(0)
const inputRef = ref<InstanceType<typeof NInput> | null>(null)

/** The palette cannot invoke itself, so it is not offered as a command. */
const commands = computed(() =>
  SHORTCUTS
    .filter(shortcut => shortcut.action !== 'commandPalette')
    .map(shortcut => ({
      action: shortcut.action,
      label: t(shortcut.labelKey),
      keys: formatShortcut(shortcut)
    }))
)

const matches = computed(() => {
  const needle = query.value.trim().toLowerCase()
  if (!needle) return commands.value
  return commands.value.filter(command => command.label.toLowerCase().includes(needle))
})

watch(visible, async show => {
  if (!show) return
  query.value = ''
  activeIndex.value = 0
  await nextTick()
  inputRef.value?.focus()
})

// Filtering can shrink the list past the highlighted row; keep it in range.
watch(matches, list => {
  if (activeIndex.value >= list.length) activeIndex.value = Math.max(0, list.length - 1)
})

function run(action: ShortcutAction) {
  visible.value = false
  emit('run', action)
}

function onKeydown(event: KeyboardEvent) {
  if (matches.value.length === 0) return

  if (event.key === 'ArrowDown') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % matches.value.length
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + matches.value.length) % matches.value.length
  } else if (event.key === 'Enter') {
    event.preventDefault()
    run(matches.value[activeIndex.value].action)
  }
}
</script>

<template>
  <n-modal
    v-model:show="visible"
    preset="card"
    :bordered="false"
    style="width: 540px"
    content-style="padding: 0"
    :title="undefined"
    :closable="false"
  >
    <div class="palette" @keydown="onKeydown">
      <div class="search">
        <n-icon :component="SearchIcon" size="16" />
        <n-input
          ref="inputRef"
          v-model:value="query"
          :placeholder="t('shortcuts.palettePlaceholder')"
          :bordered="false"
        />
      </div>

      <n-empty
        v-if="matches.length === 0"
        :description="t('shortcuts.paletteNoMatches')"
        size="small"
        style="padding: 24px 0"
      >
        <template #icon><SearchIllustration /></template>
      </n-empty>

      <div v-else class="results">
        <div
          v-for="(command, index) in matches"
          :key="command.action"
          class="command"
          :class="{ active: index === activeIndex }"
          @mouseenter="activeIndex = index"
          @click="run(command.action)"
        >
          <span class="label">{{ command.label }}</span>
          <kbd class="keys">{{ command.keys }}</kbd>
        </div>
      </div>
    </div>
  </n-modal>
</template>

<style scoped>
.search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid v-bind('themeVars.borderColor');
  color: v-bind('themeVars.textColor3');
}

.results {
  max-height: 360px;
  overflow-y: auto;
  padding: 6px;
}

.command {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
}

.command.active {
  background: v-bind('themeVars.hoverColor');
}

.label {
  color: v-bind('themeVars.textColor1');
}

.keys {
  flex-shrink: 0;
  padding: 1px 6px;
  border: 1px solid v-bind('themeVars.borderColor');
  border-radius: 3px;
  color: v-bind('themeVars.textColor3');
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 11px;
  white-space: nowrap;
}
</style>
