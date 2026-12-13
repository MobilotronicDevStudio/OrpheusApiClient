<template>
  <div v-if="action" class="pane">
    <div class="pane-title">
      <span v-if="request" class="verb" :style="{ color: verbColors[request.Verb] }">{{ request.Verb }}</span>
      <span class="name">{{ request?.Name ?? action.Name ?? action.RequestId }}</span>
    </div>
    <n-text v-if="request" depth="3" class="url">{{ request.URL }}</n-text>
    <n-alert v-else type="warning" :show-icon="true">{{ t('suites.brokenRequest') }}</n-alert>

    <section class="block">
      <div class="block-title">{{ t('suites.tree.howOften') }}</div>
      <div class="often">
        <n-input-number
          :value="action.Weight"
          :min="SUITE_LIMITS.weight.min"
          :max="SUITE_LIMITS.weight.max"
          :precision="0"
          size="small"
          class="weight"
          :aria-label="t('suites.weight')"
          @update:value="(weight: number | null) => draft.setWeight(index, weight ?? 0)"
        />
        <n-text depth="3" class="hint">{{ t('suites.tree.howOftenHint', { share: draft.actionShare(index) }) }}</n-text>
      </div>
    </section>

    <section class="block">
      <div class="block-title">{{ t('suites.tree.values') }}</div>
      <n-text depth="3" class="hint block-hint">{{ t('suites.tree.valuesHint') }}</n-text>
      <n-text v-if="!sources.length" depth="3" class="hint">{{ t('suites.tree.noVariables') }}</n-text>
      <template v-for="source in sources" :key="source.name">
        <SuiteInputRow v-if="source.kind === 'input'" :draft="draft" :index="source.index" />
        <div v-else class="source" :class="{ missing: source.kind === 'missing' }">
          <code class="source-name">{{ source.name }}</code>
          <n-text depth="3" class="hint">
            {{ source.kind === 'set' ? t('suites.tree.setEarlier', { names: source.by.join(', ') })
              : source.kind === 'known' ? t('suites.tree.known') : t('suites.tree.missing') }}
          </n-text>
          <span class="spacer" />
          <n-button size="tiny" :dashed="source.kind !== 'missing'" :type="source.kind === 'missing' ? 'warning' : 'default'" @click="draft.addInput(source.name)">
            <template #icon><n-icon :component="AddIcon" /></template>
            {{ t('suites.tree.makeUp') }}
          </n-button>
        </div>
      </template>
    </section>

    <section v-if="sets.length" class="block">
      <div class="block-title">{{ t('suites.tree.sets') }}</div>
      <n-text depth="3" class="hint block-hint">{{ t('suites.tree.setsHint') }}</n-text>
      <div class="tags">
        <n-tag v-for="name in sets" :key="name" size="small" :bordered="false" type="success">{{ name }}</n-tag>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
/** One request of a suite: how often it is picked, and where each variable it uses gets its value. */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NIcon, NInputNumber, NTag, NText, useThemeVars } from 'naive-ui'
import { AddIcon } from '../icons'
import type { ApiCollection } from '@shared/models/api/apiCollection'
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon'
import { SUITE_LIMITS } from '@shared/models/api/invariantSuite'
import { VariableFlow } from '@shared/api/variableFlow'
import { verbColors } from '../verbColors'
import type { SuiteDraft } from '../workspace/suiteDraft'
import SuiteInputRow from './SuiteInputRow.vue'

const props = defineProps<{
  draft: SuiteDraft
  collection: ApiCollection
  actionId: string
  /** Variable names the scopes define. */
  knownVariables: string[]
}>()

const { t } = useI18n()
const themeVars = useThemeVars()

const index = computed(() => props.draft.form.actions.findIndex(action => action.Id === props.actionId))
const action = computed(() => props.draft.form.actions[index.value])
const request = computed(() => action.value ? CollectionTreeCommon.findRequestById(props.collection, action.value.RequestId)?.request : undefined)
const sources = computed(() => action.value ? props.draft.variableSources(action.value.RequestId, props.knownVariables) : [])
const sets = computed(() => request.value ? [...new Set(VariableFlow.of(request.value).sets.map(write => write.name))] : [])
</script>

<style scoped>
.pane {
  padding: 12px 16px 24px;
}

.pane-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 16px;
  font-weight: 600;
}

.verb {
  font-size: 12px;
}

.url {
  display: block;
  font-size: 12px;
  margin: 2px 0 16px;
  font-family: monospace;
  word-break: break-all;
}

.block {
  margin-bottom: 20px;
}

.block-title {
  font-weight: 600;
  font-size: 13px;
  margin-bottom: 4px;
}

.block-hint {
  display: block;
  margin-bottom: 8px;
}

.hint {
  font-size: 12px;
}

.often {
  display: flex;
  align-items: center;
  gap: 10px;
}

.weight {
  width: 110px;
}

.source {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  margin-bottom: 4px;
  border: 1px dashed v-bind('themeVars.borderColor');
  border-radius: 6px;
}

.source.missing {
  border-color: v-bind('themeVars.warningColor');
}

.source-name {
  min-width: 120px;
  font-size: 12px;
}

.spacer {
  flex: 1;
}

.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
</style>
