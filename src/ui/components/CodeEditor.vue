<template>
  <div
    ref="containerRef"
    class="code-editor"
    :class="{ readonly, fill }"
  />
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useThemeVars } from 'naive-ui'
import { EditorView, placeholder as cmPlaceholder, keymap } from '@codemirror/view'
import { EditorState, Compartment } from '@codemirror/state'
import { defaultKeymap, indentWithTab, history, historyKeymap, toggleComment } from '@codemirror/commands'
import {
  syntaxHighlighting,
  defaultHighlightStyle,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxTree,
} from '@codemirror/language'
import {
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
} from '@codemirror/autocomplete'
import {
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
} from '@codemirror/view'
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint'
import { search, searchKeymap } from '@codemirror/search'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { xml } from '@codemirror/lang-xml'
import { oneDark } from '@codemirror/theme-one-dark'
import type { CompletionMap } from '@shared/scripting/scriptCompletions'
import { buildOrpheusCompletionSource } from '@shared/scripting/orpheusCompletionSource'

export interface RuntimeError {
  /** 1-based line number in the user's script. */
  line: number
  col?: number
  message: string
}

interface Props {
  modelValue: string
  language?: 'json' | 'xml' | 'javascript' | 'text' | 'auto'
  placeholder?: string
  readonly?: boolean
  minLines?: number
  maxLines?: number
  fill?: boolean
  /** Optional completion map: when provided, merges orpheus completions with the language's native completions. */
  completions?: CompletionMap
  lint?: boolean
  /** When set, highlights the given line as a runtime error after script execution. Cleared by passing null/undefined. */
  runtimeError?: RuntimeError | null
}

const props = withDefaults(defineProps<Props>(), {
  language: 'text',
  placeholder: '',
  readonly: false,
  minLines: 6,
  maxLines: 24,
  fill: false,
  lint: false,
  runtimeError: null,
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
}>()

const themeVars = useThemeVars()
const containerRef = ref<HTMLDivElement | null>(null)
let view: EditorView | null = null

const languageCompartment = new Compartment()
const themeCompartment = new Compartment()
const readonlyCompartment = new Compartment()
const completionCompartment = new Compartment()
const sizeCompartment = new Compartment()
const lintCompartment = new Compartment()

const isDark = computed(() => {
  const bg = themeVars.value.bodyColor || '#ffffff'
  const hex = bg.replace(/^#/, '')
  if (hex.length < 6) return false
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  return (r * 299 + g * 587 + b * 114) / 1000 < 128
})

function detectLanguage(content: string): 'json' | 'xml' | 'javascript' | 'text' {
  const trimmed = content.trimStart()
  if (!trimmed) return 'text'
  if (trimmed[0] === '{' || trimmed[0] === '[') {
    try { JSON.parse(trimmed); return 'json' } catch { /* fall through */ }
    if (/^[{[]/.test(trimmed) && /["']\s*:/.test(trimmed)) return 'json'
  }
  if (trimmed[0] === '<') return 'xml'
  return 'text'
}

const effectiveLanguage = computed(() => {
  if (props.language !== 'auto') return props.language
  return detectLanguage(props.modelValue || '')
})

function langExtension(lang: string) {
  switch (lang) {
    case 'javascript': return javascript()
    case 'json':       return json()
    case 'xml':        return xml()
    default:           return []
  }
}

function completionExtension(map: CompletionMap | undefined) {
  if (!map) {
    return autocompletion({ activateOnTyping: true })
  }
  // Register the orpheus source through the language data system so it runs
  // *alongside* the JavaScript language's built-in completions (keywords,
  // globals, local variable names) rather than replacing them.
  // Using `override` would block all native completions; we deliberately avoid it.
  return [
    autocompletion({ activateOnTyping: true }),
    EditorState.languageData.of(() => [{ autocomplete: buildOrpheusCompletionSource(map) }]),
  ]
}

/**
 * Build lint extensions for the given options.
 *  - `lint=true`       → real-time Lezer syntax-error detection (squiggles)
 *  - `runtimeError`    → static diagnostic marking the line that threw at runtime
 * Both can be active simultaneously. The lintGutter is only added when at
 * least one source is active to avoid an empty gutter column.
 */
function lintExtension(lint: boolean | undefined, runtimeError: RuntimeError | null | undefined) {
  const sources = []

  if (lint) {
    // Walk the Lezer syntax tree produced by @codemirror/lang-javascript in
    // real time and map error nodes to CodeMirror Diagnostics.
    sources.push(linter((view): Diagnostic[] => {
      const diagnostics: Diagnostic[] = []
      syntaxTree(view.state).cursor().iterate(node => {
        if (node.type.isError) {
          diagnostics.push({
            from: node.from,
            to: Math.max(node.to, node.from + 1),
            severity: 'error',
            message: 'Syntax error',
          })
        }
      })
      return diagnostics
    }))
  }

  if (runtimeError) {
    const err = runtimeError
    // Delay 0: we already know exactly where the error is; no need to wait.
    sources.push(linter((view): Diagnostic[] => {
      try {
        const doc = view.state.doc
        const lineCount = doc.lines
        const safeLine = Math.min(Math.max(err.line, 1), lineCount)
        const line = doc.line(safeLine)
        return [{
          from: line.from,
          to: line.to || line.from + 1,
          severity: 'error',
          message: err.message,
          source: 'Runtime',
        }]
      } catch {
        return []
      }
    }, { delay: 0 }))
  }

  if (sources.length === 0) return []
  return [lintGutter(), ...sources]
}

function sizeExtension(minLines: number, maxLines: number, fill: boolean) {
  const lineHeight = 13 * 1.6 // font-size * line-height
  const padding = 16          // 8px top + 8px bottom

  if (fill) {
    // In fill mode the wrapper drives the height via flex; let CM expand freely
    return EditorView.theme({
      '&': { height: '100%' },
      '.cm-scroller': { overflow: 'auto', height: '100%' },
    })
  }

  return EditorView.theme({
    '&': {
      minHeight: `${minLines * lineHeight + padding}px`,
      maxHeight: `${maxLines * lineHeight + padding}px`,
    },
    '.cm-scroller': { overflow: 'auto' },
  })
}

const appBaseTheme = EditorView.theme({
  '&': {
    fontFamily: "'Consolas', 'Monaco', 'Courier New', monospace",
    fontSize: '13px',
    lineHeight: '1.6',
    background: 'transparent',
  },
  '.cm-content': { padding: '8px' },
  '.cm-gutters': {
    background: 'var(--cm-gutter-bg)',
    borderRight: '1px solid var(--cm-border)',
    color: 'var(--cm-gutter-fg)',
    minWidth: '44px',
  },
  '.cm-activeLineGutter': { background: 'transparent' },
  '.cm-activeLine': { background: 'rgba(0,53,102,0.06)' },
  '.cm-selectionBackground, ::selection': { background: 'rgba(0,53,102,0.18) !important' },
  '.cm-cursor': { borderLeftColor: 'var(--cm-cursor)' },
  '.cm-tooltip': {
    fontFamily: 'inherit',
    fontSize: '12px',
    border: '1px solid var(--cm-border)',
    borderRadius: '4px',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
    fontFamily: 'inherit',
  },
  '.cm-panels': {
    background: 'var(--cm-panel-bg)',
    borderTop: '1px solid var(--cm-border)',
    color: 'var(--cm-panel-fg)',
    fontSize: '12px',
  },
  '.cm-panels .cm-button': {
    backgroundImage: 'none',
    background: 'var(--cm-panel-btn-bg)',
    border: '1px solid var(--cm-border)',
    borderRadius: '3px',
    color: 'inherit',
    cursor: 'pointer',
    padding: '1px 6px',
  },
  '.cm-panels input[type="text"], .cm-panels input[type="checkbox"]': {
    border: '1px solid var(--cm-border)',
    borderRadius: '3px',
    background: 'var(--cm-panel-input-bg)',
    color: 'inherit',
    outline: 'none',
    fontFamily: 'inherit',
    fontSize: '12px',
    padding: '1px 4px',
  },
  '.cm-gutter-lint': {
    width: '16px',
  },
  '.cm-lint-marker-error': {
    content: '""',
    display: 'block',
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    background: '#ef4444',
    margin: '5px auto',
  },
  '.cm-tooltip-lint': {
    fontFamily: 'inherit',
    fontSize: '12px',
  },
  '.cm-diagnostic-error': {
    borderLeft: '3px solid #ef4444',
    paddingLeft: '4px',
  },
  '.cm-diagnosticSource': {
    fontSize: '10px',
    opacity: '0.7',
  },
})

function buildExtensions() {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    search(),
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      ...searchKeymap,
      { key: 'Mod-/', run: toggleComment },
      indentWithTab,
    ]),
    appBaseTheme,
    props.placeholder ? cmPlaceholder(props.placeholder) : [],
    themeCompartment.of(isDark.value ? oneDark : []),
    languageCompartment.of(langExtension(effectiveLanguage.value)),
    readonlyCompartment.of([
      EditorState.readOnly.of(props.readonly),
      EditorView.editable.of(!props.readonly),
    ]),
    completionCompartment.of(completionExtension(props.completions)),
    sizeCompartment.of(sizeExtension(props.minLines, props.maxLines, props.fill)),
    lintCompartment.of(lintExtension(props.lint, props.runtimeError)),
    EditorView.updateListener.of(update => {
      if (update.docChanged) {
        emit('update:modelValue', update.state.doc.toString())
      }
    }),
  ]
}

onMounted(() => {
  if (!containerRef.value) return

  view = new EditorView({
    state: EditorState.create({
      doc: props.modelValue ?? '',
      extensions: buildExtensions(),
    }),
    parent: containerRef.value,
  })
})

onBeforeUnmount(() => {
  view?.destroy()
  view = null
})

// modelValue → editor (external changes only; skip if content already matches)
watch(() => props.modelValue, (newVal) => {
  if (!view) return
  const current = view.state.doc.toString()
  if (current === newVal) return
  view.dispatch({
    changes: { from: 0, to: current.length, insert: newVal ?? '' },
  })
})

watch(isDark, (dark) => {
  view?.dispatch({ effects: themeCompartment.reconfigure(dark ? oneDark : []) })
})

watch(effectiveLanguage, (lang) => {
  view?.dispatch({ effects: languageCompartment.reconfigure(langExtension(lang)) })
})

watch(() => props.readonly, (ro) => {
  view?.dispatch({
    effects: readonlyCompartment.reconfigure([
      EditorState.readOnly.of(ro),
      EditorView.editable.of(!ro),
    ]),
  })
})

watch(() => props.completions, (map) => {
  view?.dispatch({ effects: completionCompartment.reconfigure(completionExtension(map)) })
})

watch(() => [props.minLines, props.maxLines, props.fill] as const, ([min, max, fill]) => {
  view?.dispatch({ effects: sizeCompartment.reconfigure(sizeExtension(min, max, fill)) })
})

watch([() => props.lint, () => props.runtimeError], ([lint, runtimeError]) => {
  view?.dispatch({
    effects: lintCompartment.reconfigure(lintExtension(lint as boolean | undefined, runtimeError as RuntimeError | null | undefined)),
  })
})
</script>

<style scoped>
.code-editor {
  --cm-gutter-bg: v-bind('themeVars.actionColor');
  --cm-gutter-fg: v-bind('themeVars.textColor3');
  --cm-border:    v-bind('themeVars.borderColor');
  --cm-cursor:    v-bind('themeVars.textColor2');
  --cm-panel-bg:       v-bind('themeVars.cardColor');
  --cm-panel-fg:       v-bind('themeVars.textColor2');
  --cm-panel-btn-bg:   v-bind('themeVars.buttonColor2');
  --cm-panel-input-bg: v-bind('themeVars.inputColor');

  display: flex;
  flex-direction: column;
  border: 1px solid v-bind('themeVars.borderColor');
  border-radius: 4px;
  background: v-bind('themeVars.inputColor');
  overflow: hidden;
  transition: border-color 0.2s;
}

/* Forward the focus ring to the wrapper since CodeMirror manages its own focus */
.code-editor:focus-within {
  border-color: v-bind('themeVars.primaryColor');
}

.code-editor.readonly {
  background: v-bind('themeVars.actionColor');
  opacity: 0.85;
}

.code-editor.fill {
  flex: 1;
  min-height: 0;
}

/* CodeMirror root always participates in flex layout */
.code-editor :deep(.cm-editor) {
  flex: 1;
  min-height: 0;
  outline: none;
}

/* In fill mode the CM editor must also be 100% tall so height:100% on
   the scroller (set via sizeExtension) has a defined reference point. */
.code-editor.fill :deep(.cm-editor) {
  height: 100%;
}

.code-editor :deep(.cm-scroller) {
  font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
  font-size: 13px;
  line-height: 1.6;
}
</style>
