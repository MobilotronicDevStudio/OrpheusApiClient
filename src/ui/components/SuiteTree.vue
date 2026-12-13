<template>
  <div class="suite-tree">
    <n-tree
      block-line
      :data="treeData"
      :default-expanded-keys="['requests', 'rules']"
      :selected-keys="[selected]"
      :cancelable="false"
      :render-switcher-icon="() => h(ChevronRightIcon, { size: 14 })"
      @update:selected-keys="(keys: string[]) => keys[0] && emit('select', keys[0])"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * A suite's parts as a tree, the way a collection shows its requests: the
 * requests the test sends, the rules that must hold, and its settings.
 */
import { computed, h, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NPopconfirm, NText, NTooltip, NTree, type TreeOption } from 'naive-ui'
import { AddIcon, ChevronRightIcon, DeleteIcon, ErrorIcon, FolderIcon, SettingsIcon, TestIcon } from '../icons'
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon'
import type { ApiCollection } from '@shared/models/api/apiCollection'
import { verbColors } from '../verbColors'
import type { SuiteDraft } from '../workspace/suiteDraft'

const props = defineProps<{
  draft: SuiteDraft
  collection: ApiCollection
  selected: string
}>()

const emit = defineEmits<{
  (e: 'select', key: string): void
  (e: 'add-requests'): void
  (e: 'add-rule'): void
  (e: 'remove-action', index: number): void
  (e: 'remove-rule', id: string): void
}>()

const { t } = useI18n()

function icon(component: Component, size = 15) {
  return () => h(NIcon, { component, size })
}

function button(component: Component, tooltip: string, run: () => void, type?: 'error') {
  return h(NTooltip, { trigger: 'hover' }, {
    trigger: () => h(NButton, {
      text: true,
      size: 'tiny',
      type,
      'aria-label': tooltip,
      onClick: (event: Event) => {
        event.stopPropagation()
        run()
      },
    }, { icon: icon(component, 16) }),
    default: () => tooltip,
  })
}

function confirmed(tooltip: string, confirm: string, run: () => void) {
  return h('span', { onClick: (event: Event) => event.stopPropagation() }, [
    h(NPopconfirm, { onPositiveClick: run }, {
      trigger: () => h(NButton, { text: true, size: 'tiny', type: 'error', 'aria-label': tooltip }, { icon: icon(DeleteIcon, 16) }),
      default: () => confirm,
    }),
  ])
}

const treeData = computed((): TreeOption[] => {
  const form = props.draft.form
  const actions = form.actions.map((action, index): TreeOption => {
    const request = CollectionTreeCommon.findRequestById(props.collection, action.RequestId)?.request
    return {
      key: `action:${action.Id}`,
      label: request?.Name ?? action.Name ?? action.RequestId,
      isLeaf: true,
      prefix: () => request
        ? h('span', { class: 'verb', style: { color: verbColors[request.Verb] } }, request.Verb)
        : h(NIcon, { component: ErrorIcon, size: 14, color: 'var(--n-arrow-color)' }),
      suffix: () => h('span', { class: 'suffix' }, [
        h(NText, { depth: 3, class: 'share' }, () => `${props.draft.actionShare(index)}%`),
        button(DeleteIcon, t('suites.tree.removeRequest'), () => emit('remove-action', index), 'error'),
      ]),
    }
  })
  const rules = form.rules.map((rule): TreeOption => ({
    key: `rule:${rule.Id}`,
    label: rule.Name.trim() || t('suites.tree.unnamedRule'),
    isLeaf: true,
    prefix: icon(TestIcon),
    suffix: () => confirmed(t('suites.tree.removeRule'), t('suites.tree.confirmRemoveRule', { name: rule.Name }), () => emit('remove-rule', rule.Id)),
  }))
  rules.push({
    key: 'server',
    label: t('suites.tree.serverRule'),
    isLeaf: true,
    prefix: icon(TestIcon),
    suffix: () => h(NText, { depth: 3, class: 'share' }, () => (form.noServerErrors ? t('suites.tree.on') : t('suites.tree.off'))),
  })
  return [
    {
      key: 'requests',
      label: t('suites.tree.requests'),
      prefix: icon(FolderIcon),
      suffix: () => button(AddIcon, t('suites.addRequests'), () => emit('add-requests')),
      children: actions,
    },
    {
      key: 'rules',
      label: t('suites.tree.rules'),
      prefix: icon(FolderIcon),
      suffix: () => button(AddIcon, t('suites.tree.addRule'), () => emit('add-rule')),
      children: rules,
    },
    { key: 'settings', label: t('suites.tree.settings'), isLeaf: true, prefix: icon(SettingsIcon) },
  ]
})
</script>

<style scoped>
.suite-tree {
  height: 100%;
  overflow-y: auto;
}

:deep(.n-tree) {
  padding: 4px;
}

:deep(.n-tree-node-content) {
  padding: 4px 8px;
  overflow: hidden;
}

:deep(.n-tree-node-content__text) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:deep(.n-tree-node-content__suffix) {
  flex-shrink: 0;
}

:deep(.verb) {
  font-weight: 600;
  font-size: 11px;
  min-width: 40px;
}

:deep(.suffix) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

:deep(.share) {
  font-size: 11px;
}
</style>
