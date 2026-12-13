<script setup lang="ts">
/**
 * Shows the current request rendered as runnable code in a chosen language.
 *
 * The snippet is built from the *resolved* request, so what the user copies is
 * what Orpheus would actually send (variables substituted and inherited auth
 * applied) rather than the unresolved template.
 */
import { ref, computed, watch } from 'vue'
import { NModal, NSelect, NSpace, NButton, NIcon, NScrollbar, NAlert, useMessage, useThemeVars } from 'naive-ui'
import { CopyIcon, CheckIcon, ChevronDownIcon } from '../icons'
import { useI18n } from 'vue-i18n'
// Only the grammars the generators actually emit are registered.
// `highlight.js/lib/common` bundles ~37 of them, which is both dead weight in
// the chunk and enough extra work during bundling to exhaust the CI heap.
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import javascript from 'highlight.js/lib/languages/javascript'
import python from 'highlight.js/lib/languages/python'
import csharp from 'highlight.js/lib/languages/csharp'
import go from 'highlight.js/lib/languages/go'
import ruby from 'highlight.js/lib/languages/ruby'

hljs.registerLanguage('bash', bash)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('python', python)
hljs.registerLanguage('csharp', csharp)
hljs.registerLanguage('go', go)
hljs.registerLanguage('ruby', ruby)
import {
  generateSnippet, SNIPPET_TARGETS, type SnippetRequest, type SnippetTarget
} from '@shared/codegen/snippetGenerator'

const { t } = useI18n()
const message = useMessage()
const themeVars = useThemeVars()

const visible = defineModel<boolean>('show', { required: true })

const props = defineProps<{
  /** The resolved request, or null while it is still being prepared. */
  request: SnippetRequest | null
  /** Set when resolving the request failed, e.g. an OAuth grant was declined. */
  error?: string | null
}>()

const target = ref<SnippetTarget>('curl')
const copied = ref(false)

const targetOptions = SNIPPET_TARGETS.map(info => ({ label: info.label, value: info.id }))

const language = computed(
  () => SNIPPET_TARGETS.find(info => info.id === target.value)?.language ?? 'plaintext'
)

const snippet = computed(() =>
  props.request ? generateSnippet(props.request, target.value) : ''
)

/**
 * Syntax-highlighted markup for the snippet.
 *
 * highlight.js escapes the input as part of highlighting, so its output is safe
 * to render as HTML; falling back to a manual escape keeps that true when the
 * language is unknown.
 */
const highlighted = computed(() => {
  if (!snippet.value) return ''
  try {
    return hljs.highlight(snippet.value, { language: language.value }).value
  } catch {
    return snippet.value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }
})

// The tick is a transient acknowledgement, not a mode; reset it whenever the
// content the user would be copying changes.
watch([snippet, visible], () => { copied.value = false })

async function copySnippet() {
  try {
    await navigator.clipboard.writeText(snippet.value)
    copied.value = true
    message.success(t('snippets.copied'))
  } catch {
    message.error(t('snippets.copyFailed'))
  }
}
</script>

<template>
  <n-modal
    v-model:show="visible"
    :title="t('snippets.title')"
    preset="card"
    style="width: 820px; height: 620px"
    content-style="display: flex; flex-direction: column; overflow: hidden"
  >
    <n-space align="center" justify="space-between" style="margin-bottom: 12px">
      <n-select
        v-model:value="target"
        :options="targetOptions"
        size="small"
        style="width: 240px"
      ><template #arrow><ChevronDownIcon /></template></n-select>
      <n-button size="small" :disabled="!snippet" @click="copySnippet">
        <template #icon>
          <n-icon :component="copied ? CheckIcon : CopyIcon" size="14" />
        </template>
        {{ copied ? t('snippets.copiedShort') : t('snippets.copy') }}
      </n-button>
    </n-space>

    <n-alert v-if="error" type="error" :bordered="false" style="margin-bottom: 12px">
      {{ error }}
    </n-alert>

    <n-scrollbar style="flex: 1">
      <pre class="snippet"><code v-html="highlighted" /></pre>
    </n-scrollbar>
  </n-modal>
</template>

<style scoped>
.snippet {
  margin: 0;
  padding: 12px;
  font-family: 'Cascadia Code', Consolas, 'Courier New', monospace;
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre;
  /* Long URLs and encoded bodies scroll rather than forcing the modal wider. */
  overflow-x: auto;
  color: v-bind('themeVars.textColor1');
}

/*
 * Token colours for highlight.js output.
 *
 * The project ships no highlight.js stylesheet, and importing one would pin the
 * snippet to that theme's background regardless of the app's. These few rules
 * cover the tokens the generated snippets actually produce, and they hold up in
 * both light and dark because they are chosen for contrast on either.
 */
.snippet :deep(.hljs-string),
.snippet :deep(.hljs-meta .hljs-string) {
  color: #3fa666;
}

.snippet :deep(.hljs-keyword),
.snippet :deep(.hljs-built_in),
.snippet :deep(.hljs-literal) {
  color: #a371f7;
}

.snippet :deep(.hljs-title),
.snippet :deep(.hljs-title.function_),
.snippet :deep(.hljs-section) {
  color: #4b8fe2;
}

.snippet :deep(.hljs-number) {
  color: #d18616;
}

.snippet :deep(.hljs-attr),
.snippet :deep(.hljs-property),
.snippet :deep(.hljs-variable) {
  color: #4b8fe2;
}

.snippet :deep(.hljs-comment) {
  color: v-bind('themeVars.textColor3');
  font-style: italic;
}

.snippet :deep(.hljs-meta),
.snippet :deep(.hljs-type) {
  color: #c9803c;
}
</style>
