<script setup lang="ts">
/**
 * One change the assistant proposed or made: a diff per script, and the
 * buttons that fit its state (Apply / Discard while pending, Undo once
 * applied).
 */
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NTag, useMessage } from 'naive-ui'
import { IN_APP_CLIENT, type ChangeCard } from '../assistant/changes'
import { ErrorCommon } from '@shared/common/errorCommon'

const props = defineProps<{ card: ChangeCard }>()

const { t } = useI18n()
const message = useMessage()
const undoing = ref(false)

const statusType = { pending: 'warning', applied: 'success', discarded: 'default', undone: 'default' } as const
const TITLE_KEYS = {
  change: 'assistant.change.title',
  'create-request': 'assistant.change.newRequest',
  'create-folder': 'assistant.change.newFolder',
  move: 'assistant.change.moveTitle',
  delete: 'assistant.change.deleteTitle',
  variables: 'assistant.change.variablesTitle',
  'create-suite': 'assistant.change.newSuite',
  'change-suite': 'assistant.change.suiteTitle',
  'create-plan': 'assistant.change.newPlan',
  'change-plan': 'assistant.change.planTitle'
} as const

async function undo(): Promise<void> {
  if (!props.card.undo || undoing.value) return
  undoing.value = true
  try {
    const error = await props.card.undo()
    if (error) message.warning(error)
  } catch (error) {
    message.error(t('assistant.change.undoFailed', { error: ErrorCommon.messageOf(error) }))
  } finally {
    undoing.value = false
  }
}
</script>

<template>
  <div class="change-card" :class="`change-${card.status}`">
    <div class="change-head">
      <span class="change-title">{{ t(TITLE_KEYS[card.kind], { request: card.requestName }) }}</span>
      <n-tag size="tiny" :bordered="false" :type="statusType[card.status]">{{ t(`assistant.change.${card.status}`) }}</n-tag>
    </div>
    <div v-if="card.client !== IN_APP_CLIENT || card.collectionName || card.version" class="change-meta">
      <span v-if="card.collectionName">{{ card.collectionName }}</span>
      <span v-if="card.version"> · {{ t(card.newVersion ? 'assistant.change.newVersion' : 'assistant.change.version', { name: card.version }) }}</span>
      <span v-if="card.client !== IN_APP_CLIENT"> · {{ t('assistant.change.from', { client: card.client }) }}</span>
    </div>

    <div v-if="card.detail" class="change-meta">{{ card.detail }}</div>

    <div v-for="section in card.sections" :key="section.field" class="change-section">
      <div class="section-head">
        <span>{{ t(`assistant.change.${section.field}`) }}</span>
        <span class="section-stats"><span class="stat-added">+{{ section.added }}</span> <span class="stat-removed">−{{ section.removed }}</span></span>
      </div>
      <pre class="diff"><template v-for="(line, i) in section.lines" :key="i"><span :class="`diff-${line.kind}`">{{ line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  ' }}{{ line.text }}</span></template></pre>
    </div>

    <div v-if="card.status === 'pending' && card.decide" class="change-actions">
      <template v-if="card.kind === 'delete'">
        <n-button size="small" type="error" @click="card.decide?.(true)">{{ t('assistant.change.delete') }}</n-button>
        <n-button size="small" type="primary" @click="card.decide?.(false)">{{ t('assistant.change.keep') }}</n-button>
      </template>
      <template v-else>
        <n-button size="small" type="primary" @click="card.decide?.(true)">{{ t('assistant.change.apply') }}</n-button>
        <n-button size="small" @click="card.decide?.(false)">{{ t('assistant.change.discard') }}</n-button>
      </template>
    </div>
    <div v-else-if="card.status === 'applied' && card.undo" class="change-actions">
      <n-button size="small" secondary :loading="undoing" @click="undo">{{ t('assistant.change.undo') }}</n-button>
    </div>
  </div>
</template>

<style scoped>
.change-card {
  border: 1px solid var(--n-border-color, rgba(128, 128, 128, 0.35));
  border-radius: 6px;
  padding: 8px;
  margin: 4px 0 8px;
  font-size: 12px;
}

.change-pending {
  border-color: rgba(240, 160, 32, 0.7);
}

.change-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.change-title {
  font-weight: 600;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.change-meta {
  opacity: 0.7;
  margin-top: 2px;
}

.change-section {
  margin-top: 8px;
}

.section-head {
  display: flex;
  justify-content: space-between;
  opacity: 0.85;
  margin-bottom: 2px;
}

.stat-added {
  color: #18a058;
}

.stat-removed {
  color: #d03050;
}

.diff {
  margin: 0;
  max-height: 240px;
  overflow: auto;
  font-family: var(--n-font-family-mono, monospace);
  font-size: 11px;
  line-height: 1.45;
  background: rgba(128, 128, 128, 0.08);
  border-radius: 4px;
  padding: 4px 0;
  white-space: pre;
  scrollbar-width: thin;
  scrollbar-color: rgba(128, 128, 128, 0.5) transparent;
}

.diff span {
  display: block;
  padding: 0 6px;
}

.diff-added {
  background: rgba(24, 160, 88, 0.16);
}

.diff-removed {
  background: rgba(208, 48, 80, 0.16);
}

.change-actions {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}
</style>
