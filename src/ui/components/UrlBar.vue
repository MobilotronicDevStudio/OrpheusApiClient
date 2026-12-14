<script setup lang="ts">
import { ref, computed, nextTick, toRef } from 'vue'
import { useThemeVars, NTooltip } from 'naive-ui'
import VariableSuggestions from './VariableSuggestions.vue'
import { useVariableAutocomplete } from '../composables/useVariableAutocomplete'
import type { VariableSuggestion } from '@shared/api/variableScopes'

interface Segment {
  text: string
  isVar: boolean
  varName?: string
  resolved?: boolean
  resolvedValue?: string
}

const props = withDefaults(defineProps<{
  modelValue: string
  varMap?: Record<string, string>
  suggestions?: VariableSuggestion[]
  placeholder?: string
}>(), {
  varMap: () => ({}),
  suggestions: () => [],
  placeholder: 'https://api.example.com/users'
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
}>()

const themeVars = useThemeVars()
const bg          = computed(() => themeVars.value.inputColor)
const borderNorm  = computed(() => themeVars.value.borderColor)
const borderFocus = computed(() => themeVars.value.primaryColor)
const radius      = computed(() => themeVars.value.borderRadius)
const textColor   = computed(() => themeVars.value.textColor2)
const caretColor  = computed(() => themeVars.value.textColor2)
const phColor     = computed(() => themeVars.value.placeholderColor)
const mutedColor  = computed(() => themeVars.value.textColor3)

const VAR_RE = /\{\{([^}]*)\}\}/g

const segments = computed((): Segment[] => {
  const url = props.modelValue
  const map = props.varMap
  const result: Segment[] = []
  VAR_RE.lastIndex = 0
  let last = 0
  let m: RegExpExecArray | null
  while ((m = VAR_RE.exec(url)) !== null) {
    if (m.index > last) result.push({ text: url.slice(last, m.index), isVar: false })
    const varName = m[1].trim()
    const resolved = varName in map
    result.push({
      text: m[0],
      isVar: true,
      varName,
      resolved,
      resolvedValue: resolved ? String(map[varName] ?? '') : undefined
    })
    last = m.index + m[0].length
  }
  if (last < url.length) result.push({ text: url.slice(last), isVar: false })
  return result
})

const inputRef = ref<HTMLInputElement | null>(null)

/**
 * Applies a completion, then restores the caret.
 *
 * The value round-trips through the parent, so the DOM only catches up on the
 * next tick; setting the caret before that would put it at the end of the
 * pre-completion text.
 */
const autocomplete = useVariableAutocomplete(toRef(props, 'suggestions'), (value, caret) => {
  emit('update:modelValue', value)
  nextTick(() => {
    inputRef.value?.focus()
    inputRef.value?.setSelectionRange(caret, caret)
  })
})

function onInput(e: Event) {
  emit('update:modelValue', (e.target as HTMLInputElement).value)
  autocomplete.refresh(e.target as HTMLInputElement)
}

function onKeydown(e: KeyboardEvent) {
  autocomplete.handleKeydown(e, inputRef.value)
}

/** Caret moves without an edit (arrows, clicks) can also open or close the list. */
function onCaretMove() {
  autocomplete.refresh(inputRef.value)
}
</script>

<template>
  <div class="url-bar-wrap">
    <!-- Overlay text passes clicks through; variable tokens stay interactive. -->
    <div class="url-bar-overlay">
      <template v-for="(seg, i) in segments" :key="i">
        <n-tooltip
          v-if="seg.isVar"
          trigger="hover"
          placement="bottom-start"
          :show-arrow="false"
        >
          <template #trigger>
            <span
              :class="seg.resolved ? 'var-ok' : 'var-err'"
              class="var-span"
              @click="inputRef?.focus()"
            >{{ seg.text }}</span>
          </template>

          <div class="var-tip">
            <span class="var-tip-name">{{ seg.varName }}</span>
            <span v-if="seg.resolved" class="var-tip-value">{{ seg.resolvedValue }}</span>
            <span v-else class="var-tip-undef">not defined</span>
          </div>
        </n-tooltip>

        <span v-else class="plain-seg">{{ seg.text }}</span>
      </template>
    </div>

    <!-- Real input: handles all interaction; text is transparent so overlay shows through -->
    <input
      ref="inputRef"
      class="url-bar-input"
      type="text"
      :value="modelValue"
      :placeholder="placeholder"
      spellcheck="false"
      autocomplete="off"
      @input="onInput"
      @keydown="onKeydown"
      @click="onCaretMove"
      @keyup.arrow-left="onCaretMove"
      @keyup.arrow-right="onCaretMove"
      @blur="autocomplete.close()"
    />

    <VariableSuggestions
      :show="autocomplete.open.value"
      :matches="autocomplete.matches.value"
      :active-index="autocomplete.activeIndex.value"
      :anchor="inputRef"
      @select="autocomplete.apply(inputRef, $event)"
    />
  </div>
</template>

<style scoped>
.url-bar-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 34px;
  background: v-bind(bg);
  border: 1px solid v-bind(borderNorm);
  border-radius: v-bind(radius);
  transition: border-color 0.2s;
  overflow: hidden;
}

.url-bar-wrap:focus-within {
  border-color: v-bind(borderFocus);
}

/* Overlay: above the input so variable spans can receive hover events */
.url-bar-overlay {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  padding: 0 12px;
  font-family: inherit;
  font-size: 14px;
  line-height: 1;
  white-space: pre;
  overflow: hidden;
  pointer-events: none;      /* default: pass through */
  color: v-bind(textColor);
}

/* Plain text: pass all events through to the input beneath */
.plain-seg {
  pointer-events: none;
}

/* Variable spans: hoverable for tooltip, click re-focuses input */
.var-span {
  pointer-events: auto;
  cursor: text;
  border-radius: 2px;
}

/* Input: below overlay, transparent text, visible caret */
.url-bar-input {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  padding: 0 12px;
  background: transparent;
  color: transparent;
  caret-color: v-bind(caretColor);
  border: none;
  outline: none;
  font-family: inherit;
  font-size: 14px;
  line-height: 1;
  box-sizing: border-box;
}

.url-bar-input::placeholder {
  color: v-bind(phColor);
}

/* Variable highlight colours */
.var-ok  { color: v-bind('themeVars.successColor'); font-weight: 500; }
.var-err { color: v-bind('themeVars.errorColor'); font-weight: 500; }

/* Tooltip content */
.var-tip {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}

.var-tip-name {
  color: v-bind(mutedColor);
  font-size: 11px;
}

.var-tip-value {
  font-weight: 500;
  word-break: break-all;
  max-width: 300px;
}

.var-tip-undef {
  color: #f47070;
  font-style: italic;
}
</style>

