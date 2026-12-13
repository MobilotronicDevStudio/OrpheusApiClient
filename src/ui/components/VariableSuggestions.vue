<script setup lang="ts">
/**
 * Dropdown listing the variables that match what the user has typed after `{{`.
 *
 * Teleported to `<body>` and positioned with `fixed` coordinates taken from the
 * anchor, because the URL bar clips its own content; a dropdown rendered in
 * place would be invisible. This is deliberately hand-positioned rather than
 * built on `n-popover`: the popover's manual x/y mode routes through vueuc's
 * follower, which expects a trigger element this has no use for.
 */
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { NTag, useThemeVars } from 'naive-ui'
import type { VariableSuggestion } from '@shared/api/variableScopes'

const props = defineProps<{
  show: boolean
  matches: VariableSuggestion[]
  activeIndex: number
  anchor: HTMLElement | null
}>()

const emit = defineEmits<{
  (e: 'select', suggestion: VariableSuggestion): void
}>()

const themeVars = useThemeVars()

/** Maximum height the list may occupy, matching the CSS cap. */
const MAX_HEIGHT = 240
const OFFSET = 4

const position = ref({ left: 0, top: 0, minWidth: 0, upward: false })

/**
 * Recomputes where the list should sit.
 *
 * Flips above the anchor when the space below cannot hold the list, so a field
 * near the bottom of the window still shows its suggestions.
 */
function updatePosition(): void {
  const anchor = props.anchor
  if (!anchor) return

  const rect = anchor.getBoundingClientRect()
  const spaceBelow = window.innerHeight - rect.bottom
  const openUpward = spaceBelow < MAX_HEIGHT && rect.top > spaceBelow

  const next = {
    left: rect.left,
    top: openUpward ? rect.top - OFFSET : rect.bottom + OFFSET,
    minWidth: rect.width,
    upward: openUpward
  }

  // Writing a new object unconditionally would re-render this component on
  // every scroll event and every keystroke, for a position that usually has
  // not moved. Only a real change is worth a render.
  const current = position.value
  if (
    current.left === next.left &&
    current.top === next.top &&
    current.minWidth === next.minWidth &&
    current.upward === next.upward
  ) {
    return
  }

  position.value = next
}

// Position depends on the anchor's box, which nothing reactive tracks, so it
// is recomputed whenever the list opens or its contents change.
//
// The sources are an array of getters, not one getter returning an array: the
// latter is a fresh array every evaluation, so it never compares equal and the
// callback runs on every re-render, which, since the callback writes a ref
// this component renders, is an update loop.
watch(
  [() => props.show, () => props.anchor, () => props.matches.length],
  () => {
    if (props.show) updatePosition()
  },
  { immediate: true, flush: 'post' }
)

// Scrolling or resizing moves the anchor out from under a fixed-position list.
function handleViewportChange(): void {
  if (props.show) updatePosition()
}

onMounted(() => {
  window.addEventListener('scroll', handleViewportChange, true)
  window.addEventListener('resize', handleViewportChange)
})

onUnmounted(() => {
  window.removeEventListener('scroll', handleViewportChange, true)
  window.removeEventListener('resize', handleViewportChange)
})

/**
 * Inline placement for the list.
 *
 * Built here rather than in the template so the reasoning below can be written
 * down: a flipped list is anchored by its bottom edge, otherwise it would grow
 * downward from the anchor's top and cover the field it belongs to.
 */
const listStyle = computed(() => ({
  left: `${position.value.left}px`,
  top: `${position.value.top}px`,
  minWidth: `${Math.max(position.value.minWidth, 260)}px`,
  transform: position.value.upward ? 'translateY(-100%)' : undefined
}))

/** Short label per scope, so precedence is visible at a glance. */
const scopeLabels: Record<VariableSuggestion['scope'], string> = {
  request: 'req',
  plan: 'plan',
  environment: 'env',
  collection: 'coll',
  globals: 'glob'
}

const scopeTypes: Record<VariableSuggestion['scope'], 'success' | 'info' | 'warning' | 'default'> = {
  request: 'success',
  plan: 'success',
  environment: 'info',
  collection: 'warning',
  globals: 'default'
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show && matches.length > 0"
      class="variable-suggestions"
      :style="listStyle"
    >
      <div
        v-for="(match, index) in matches"
        :key="`${match.scope}-${match.name}`"
        class="suggestion"
        :class="{ active: index === activeIndex }"
        @mousedown.prevent="emit('select', match)"
      >
        <span class="name">{{ match.name }}</span>
        <span class="value">{{ match.value }}</span>
        <n-tag size="tiny" :type="scopeTypes[match.scope]" :bordered="false">
          {{ scopeLabels[match.scope] }}
        </n-tag>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.variable-suggestions {
  position: fixed;
  /* Above Naive UI's modals (2000) so it works inside dialogs too. */
  z-index: 3000;
  max-height: 240px;
  overflow-y: auto;
  padding: 4px;
  background: v-bind('themeVars.popoverColor');
  border: 1px solid v-bind('themeVars.borderColor');
  border-radius: v-bind('themeVars.borderRadius');
  box-shadow: v-bind('themeVars.boxShadow2');
}

.suggestion {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 3px;
  cursor: pointer;
  font-size: 13px;
}

.suggestion:hover,
.suggestion.active {
  background: v-bind('themeVars.hoverColor');
}

.name {
  font-weight: 500;
  color: v-bind('themeVars.textColor1');
  flex-shrink: 0;
}

/* The value is context, not the thing being chosen; it yields space first. */
.value {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: v-bind('themeVars.textColor3');
  font-size: 12px;
}
</style>
