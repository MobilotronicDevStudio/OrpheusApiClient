<template>
  <div ref="containerRef" class="script-editor" :class="{ fill }" :style="containerStyle" />
</template>

<!--
  Module-level <script> block — runs ONCE per module, shared across all
  component instances. This is critical: <script setup> code compiles into
  the setup() function and runs per-instance, so _modelCounter and
  _monacoPromise would reset for every ScriptEditor mount, causing
  URI collisions and double TS-service configuration.
-->
<script lang="ts">
// Worker imports: Vite's ?worker transform produces only a lightweight
// Worker constructor per import, without executing any Monaco main-thread code.
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'

// Orpheus type declarations: completions, hover docs and error checking for
// the orpheus API. Shared with the tests that keep them in step with the sandbox.
import { ORPHEUS_DTS } from '@shared/scripting/scriptTypes'

// Monaco dynamic loader
// IMPORTANT: `import * as monaco from 'monaco-editor'` (static) runs Monaco's
// heavy module-level init code synchronously at app startup, BEFORE Vue creates
// its app instance. This corrupts Vue internals (useCssVars, $nextTick).
// Dynamic import defers all Monaco code until after Vue is ready.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _monacoPromise: Promise<any> | null = null

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadMonaco(): Promise<any> {
  if (_monacoPromise) return _monacoPromise
  _monacoPromise = (async () => {
    // Set MonacoEnvironment BEFORE the main import so workers resolve correctly.
    ;(globalThis as any).MonacoEnvironment = {
      getWorker(_id: string, label: string) {
        if (label === 'typescript' || label === 'javascript') return new TsWorker()
        return new EditorWorker()
      },
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const m: any = await import('monaco-editor')
    // Configure the JavaScript service once per app session. Scripts are
    // plain JavaScript, as QuickJS runs them; checkJs still type-checks them
    // against the orpheus declarations, and flags TypeScript-only syntax.
    const def = m.typescript.javascriptDefaults
    def.setCompilerOptions({
      target: m.typescript.ScriptTarget.ESNext,
      allowJs: true,
      checkJs: true,
      allowNonTsExtensions: true,
      noEmit: true,
      strict: false,
      noImplicitAny: false,
      lib: ['es2022'],
    })
    def.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false })
    def.addExtraLib(ORPHEUS_DTS, 'ts:filename/orpheus.d.ts')
    return m
  })()
  return _monacoPromise
}

// Model counter with a unique URI per editor instance
// Truly module-level: shared across all ScriptEditor instances.
let _modelCounter = 0

const LINE_HEIGHT = 20
const HEIGHT_PADDING = 16
</script>

<script setup lang="ts">
import { ref, watch, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useThemeVars } from 'naive-ui'
import type { editor as MonacoEditor } from 'monaco-editor'
import type { RuntimeError } from './CodeEditor.vue'

interface Props {
  modelValue: string
  readonly?: boolean
  fill?: boolean
  minLines?: number
  maxLines?: number
  runtimeError?: RuntimeError | null
}

const props = withDefaults(defineProps<Props>(), {
  readonly: false,
  fill: false,
  minLines: 6,
  maxLines: 16,
  runtimeError: null,
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
}>()

const themeVars = useThemeVars()
const containerRef = ref<HTMLDivElement | null>(null)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let monaco: any = null  // Monaco module, set in onMounted after loadMonaco()
let editor: MonacoEditor.IStandaloneCodeEditor | null = null
let model: MonacoEditor.ITextModel | null = null
let suppressNextChange = false
const isFocused = ref(false)

// Reactive height: bound via :style so Vue never discards it during DOM patching.
const containerHeightPx = ref(0)
const containerStyle = computed(() => {
  const borderColor = isFocused.value ? themeVars.value.primaryColor : themeVars.value.borderColor
  const base: Record<string, string> = { border: `1px solid ${borderColor}` }
  if (props.fill) return base
  const h = containerHeightPx.value > 0
    ? containerHeightPx.value
    : props.minLines * LINE_HEIGHT + HEIGHT_PADDING
  return { ...base, height: `${h}px` }
})

// Detect dark mode the same way CodeEditor.vue does.
const isDark = computed(() => {
  const bg = themeVars.value.bodyColor || '#ffffff'
  const hex = bg.replace(/^#/, '')
  if (hex.length < 6) return false
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  return (r * 299 + g * 587 + b * 114) / 1000 < 128
})

onMounted(async () => {
  monaco = await loadMonaco()

  // Wait for Vue to flush all pending DOM updates so the container has
  // correct dimensions before Monaco measures it.
  await nextTick()
  if (!containerRef.value) return

  const id = ++_modelCounter
  const uri = monaco.Uri.parse(`ts://scripts/script-${id}.js`)
  // Dispose any stale model at this URI (can happen during HMR when the
  // module-level counter resets but Monaco's registry survives the reload).
  monaco.editor.getModel(uri)?.dispose()
  model = monaco.editor.createModel(props.modelValue ?? '', 'javascript', uri)

  editor = monaco.editor.create(containerRef.value, {
    model,
    theme: isDark.value ? 'vs-dark' : 'vs',
    fontSize: 13,
    fontFamily: "'Consolas', 'Monaco', 'Courier New', monospace",
    lineHeight: LINE_HEIGHT,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    wordWrap: 'off',
    renderLineHighlight: 'line',
    readOnly: props.readonly,
    automaticLayout: true,
    padding: { top: 8, bottom: 8 },
    lineNumbers: 'on',
    glyphMargin: true,
    folding: true,
    links: false,
    overviewRulerBorder: false,
    hideCursorInOverviewRuler: true,
    overviewRulerLanes: 0,
    quickSuggestions: { other: true, comments: false, strings: false },
    suggestOnTriggerCharacters: true,
  }) as MonacoEditor.IStandaloneCodeEditor

  editor.onDidChangeModelContent(() => {
    if (suppressNextChange) { suppressNextChange = false; return }
    emit('update:modelValue', editor!.getValue())
  })

  editor.onDidContentSizeChange(() => updateHeight())
  editor.onDidFocusEditorText(() => { isFocused.value = true })
  editor.onDidBlurEditorText(() => { isFocused.value = false })

  // Force Monaco to measure and apply layout, then sync reactive height.
  editor.layout()
  requestAnimationFrame(() => updateHeight())

  applyRuntimeError(props.runtimeError)
})

onBeforeUnmount(() => {
  editor?.dispose()
  model?.dispose()
  editor = null
  model = null
  monaco = null
})

watch(() => props.modelValue, (newVal) => {
  if (!model) return
  if (model.getValue() === newVal) return
  suppressNextChange = true
  model.setValue(newVal ?? '')
})

watch(isDark, (dark) => {
  monaco?.editor.setTheme(dark ? 'vs-dark' : 'vs')
})

watch(() => props.readonly, (ro) => {
  editor?.updateOptions({ readOnly: ro })
})

watch(() => props.runtimeError, (err) => {
  applyRuntimeError(err)
})

watch(() => [props.minLines, props.maxLines] as const, () => {
  updateHeight()
})

function updateHeight() {
  if (!editor) return
  const minH = props.minLines * LINE_HEIGHT + HEIGHT_PADDING
  const maxH = props.maxLines * LINE_HEIGHT + HEIGHT_PADDING
  const contentH = editor.getContentHeight()
  containerHeightPx.value = contentH > 0
    ? Math.max(minH, Math.min(contentH, maxH))
    : minH
}

function applyRuntimeError(err: RuntimeError | null | undefined) {
  if (!monaco || !model) return
  const owner = 'orpheus-runtime'
  if (!err) {
    monaco.editor.setModelMarkers(model, owner, [])
    return
  }
  const lineCount = model.getLineCount()
  const safeLine = Math.min(Math.max(err.line, 1), lineCount)
  const endCol = model.getLineMaxColumn(safeLine)
  monaco.editor.setModelMarkers(model, owner, [{
    severity: monaco.MarkerSeverity.Error,
    message: err.message,
    startLineNumber: safeLine,
    startColumn: err.col ?? 1,
    endLineNumber: safeLine,
    endColumn: endCol,
    source: 'Runtime',
  }])
}
</script>

<style scoped>
.script-editor {
  /* border and height are driven by :style="containerStyle" on the root element */
  border-radius: 4px;
  overflow: hidden;
  transition: border-color 0.2s;
}

.script-editor.fill {
  flex: 1;
  min-height: 0;
}

/* Let Monaco's own border-radius show through */
.script-editor :deep(.monaco-editor) {
  border-radius: 4px;
}

.script-editor :deep(.monaco-editor .overflow-guard) {
  border-radius: 4px;
}
</style>
