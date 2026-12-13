<template>
  <n-modal
    v-model:show="showModal"
    preset="card"
    :title="title ?? t('plans.pickSteps')"
    style="width: 520px"
    :segmented="{ footer: true }"
  >
    <n-text depth="3" class="pick-hint">{{ hint ?? t('plans.pickHint') }}</n-text>
    <n-input v-model:value="pattern" size="small" clearable :placeholder="t('collections.filterPlaceholder')" class="pick-filter">
      <template #prefix><n-icon :component="SearchIcon" size="14" /></template>
    </n-input>
    <n-scrollbar style="max-height: 360px">
      <n-tree
        block-line
        checkable
        :cascade="false"
        check-strategy="all"
        :data="treeData"
        :pattern="pattern"
        :show-irrelevant-nodes="false"
        :checked-keys="checkedKeys"
        :default-expand-all="true"
        :render-prefix="renderPrefix"
        :render-switcher-icon="() => h(ChevronRightIcon, { size: 14 })"
        @update:checked-keys="(keys: string[]) => (checkedKeys = keys)"
      />
    </n-scrollbar>
    <template #footer>
      <n-space justify="end">
        <n-button @click="showModal = false">{{ t('common.cancel') }}</n-button>
        <n-button type="primary" :disabled="!checkedKeys.length" @click="handleAdd">
          {{ t('plans.addChecked', { count: checkedKeys.length }) }}
        </n-button>
      </n-space>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, h, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NInput, NModal, NScrollbar, NSpace, NText, NTree, type TreeOption } from 'naive-ui'
import { ChevronRightIcon, FolderIcon, SearchIcon } from '../icons'
import type { ApiCollection } from '@shared/models/api/apiCollection'
import { verbColors } from '../verbColors'
import { PlanStepPicker, type PickerNode } from '../workspace/planStepPicker'
import type { PlanTarget } from '../workspace/planDraft'

const props = defineProps<{
  collection: ApiCollection
  title?: string
  hint?: string
}>()

const emit = defineEmits<{
  (e: 'add', targets: PlanTarget[]): void
}>()

const { t } = useI18n()
const showModal = defineModel<boolean>('show', { required: true })
const pattern = ref('')
const checkedKeys = ref<string[]>([])

watch(showModal, show => {
  if (!show) return
  pattern.value = ''
  checkedKeys.value = []
})

function optionOf(node: PickerNode): TreeOption {
  return {
    key: node.key,
    label: node.label,
    node,
    ...(node.children ? { children: node.children.map(optionOf) } : { isLeaf: node.kind === 'request' }),
  }
}

const treeData = computed(() => PlanStepPicker.nodes(props.collection).map(optionOf))

function renderPrefix({ option }: { option: TreeOption }) {
  const node = option.node as PickerNode
  if (node.kind === 'folder') return h(NIcon, { component: FolderIcon, size: 15 })
  return h('span', { style: { color: node.verb ? verbColors[node.verb] : undefined, fontWeight: '600', fontSize: '11px', minWidth: '45px' } }, node.verb)
}

function handleAdd(): void {
  emit('add', PlanStepPicker.targetsOf(props.collection, checkedKeys.value))
  showModal.value = false
}
</script>

<style scoped>
.pick-hint {
  display: block;
  font-size: 12px;
  margin-bottom: 8px;
}

.pick-filter {
  margin-bottom: 8px;
}
</style>
