<template>
  <div class="collection-tree">
    <div class="collection-filter">
      <n-input
        v-model:value="filterText"
        size="small"
        clearable
        :placeholder="t('collections.filterPlaceholder')"
      >
        <template #prefix>
          <n-icon :component="SearchIcon" size="14" />
        </template>
      </n-input>
      <n-tooltip trigger="hover">
        <template #trigger>
          <n-button text @click="addRequest" :aria-label="t('requests.addNew')">
            <template #icon>
              <n-icon :component="AddIcon" size="20" />
            </template>
          </n-button>
        </template>
        {{ t('requests.add') }}
      </n-tooltip>
      <n-tooltip trigger="hover">
        <template #trigger>
          <n-button text @click="addFolder" :aria-label="t('folders.addNew')">
            <template #icon>
              <n-icon :component="FolderAddIcon" size="20" />
            </template>
          </n-button>
        </template>
        {{ t('folders.add') }}
      </n-tooltip>
    </div>

    <n-empty
      v-if="filterText && treeData.length === 0"
      size="small"
      class="collection-filter-empty"
      :description="t('collections.filterNoMatches')"
    >
      <template #icon><SearchIllustration /></template>
    </n-empty>
    <n-tree
      v-else
      block-line
      :data="treeData"
      :animated="animated"
      :expanded-keys="expandedKeys"
      :selected-keys="selectedKeys"
      :cancelable="false"
      :node-props="nodeProps"
      :render-switcher-icon="() => h(ChevronRightIcon, { size: 14 })"
      :draggable="!filterText"
      :allow-drop="dragDrop.allowDrop"
      @dragstart="dragDrop.start"
      @drop="dragDrop.drop"
      @update:selected-keys="handleSelect"
      @update:expanded-keys="handleExpand"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, watch, type Component } from 'vue'
import { NTree, NIcon, NButton, NTooltip, NPopconfirm, NInput, NEmpty } from 'naive-ui'
import type { TreeOption } from 'naive-ui'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon'
import { FolderIcon, RequestIcon, FolderAddIcon, AddIcon, EditIcon, DeleteIcon, SearchIcon, RunIcon, SettingsIcon, SearchIllustration, ChevronRightIcon } from '../icons'

import { verbColors } from '../verbColors'
import { useI18n } from 'vue-i18n'
import { TreeDragDrop } from '../workspace/treeDragDrop'
import { TreeNodeKeys } from '../workspace/treeNodeKeys'

const { t } = useI18n()


interface Props {
  collection: ApiCollection
  /** The request in the active tab, highlighted when it is in this collection. */
  activeRequest?: ApiRequest | null
}

const props = defineProps<Props>()
const emit = defineEmits([
  'select-request', 'select-folder', 'add-request', 'add-folder',
  'edit-request', 'delete-request', 'delete-folder', 'edit-folder',
  'run-folder', 'reorder'
])

const expandedKeys = ref<string[]>([])
const selectedKeys = ref<string[]>([])
const selectedItem = ref<ApiRequest | ApiCollectionFolder | null>(null)
const filterText = ref('')

// --- Tree nodes ---

function requestMatches(request: ApiRequest, needle: string): boolean {
  if (!needle) return true
  return (
    request.Name.toLowerCase().includes(needle) ||
    request.Verb.toLowerCase().includes(needle) ||
    request.URL.toLowerCase().includes(needle)
  )
}

const treeData = computed<TreeOption[]>(() => {
  const needle = filterText.value.trim().toLowerCase()
  return childNodes(props.collection, needle)
})

function childNodes(container: ApiCollection | ApiCollectionFolder, needle: string): TreeOption[] {
  const nodes: TreeOption[] = []
  for (const request of container.Requests) {
    if (requestMatches(request, needle)) nodes.push(requestNode(request))
  }
  for (const folder of container.Folders) {
    const node = folderNode(folder, needle)
    if (node) nodes.push(node)
  }
  return nodes
}

/** Keys that stay with their request or folder, so open folders stay open when others move. */
const nodeKeys = new TreeNodeKeys()

function requestNode(request: ApiRequest): TreeOption {
  return {
    key: nodeKeys.keyOf('request', request),
    label: request.Name,
    prefix: () => renderRequestPrefix(request),
    suffix: () => renderActions(
      [{ icon: EditIcon, size: 16, tooltip: t('requests.editRequest'), run: () => emit('edit-request', request) }],
      { tooltip: t('requests.deleteRequest'), confirm: t('requests.confirmDelete'), run: () => emit('delete-request', request) }
    ),
    isLeaf: true,
    type: 'request',
    data: request
  }
}

/**
 * Builds a folder node, or returns null when a filter is active and neither
 * the folder nor anything beneath it matches.
 */
function folderNode(folder: ApiCollectionFolder, needle: string): TreeOption | null {
  // A folder whose own name matches shows all of its contents, so the user can
  // filter to a folder and then browse it normally.
  const folderMatches = !needle || folder.Name.toLowerCase().includes(needle)
  const children = childNodes(folder, folderMatches ? '' : needle)
  if (needle && !folderMatches && children.length === 0) return null

  return {
    key: nodeKeys.keyOf('folder', folder),
    label: folder.Name,
    prefix: () => h(NIcon, { component: FolderIcon, size: 16 }),
    suffix: () => renderActions(
      [
        { icon: RunIcon, size: 15, tooltip: t('collectionRunner.runFolder'), run: () => emit('run-folder', folder, folderPathOf(folder)) },
        { icon: SettingsIcon, size: 15, tooltip: t('folders.settings'), run: () => emit('edit-folder', folder) }
      ],
      { tooltip: t('folders.deleteFolder'), confirm: t('folders.confirmDelete'), run: () => emit('delete-folder', folder) }
    ),
    children: children.length > 0 ? children : undefined,
    type: 'folder',
    data: folder
  }
}

// --- Node rendering ---

interface NodeAction {
  icon: Component
  size: number
  tooltip: string
  run: () => void
}

interface DeleteAction {
  tooltip: string
  confirm: string
  run: () => void
}

function renderRequestPrefix(request: ApiRequest) {
  return h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
    h('span', {
      style: {
        color: verbColors[request.Verb],
        fontWeight: '600',
        fontSize: '11px',
        minWidth: '45px'
      }
    }, request.Verb),
    h(NIcon, { component: RequestIcon, size: 14 })
  ])
}

/**
 * The buttons at the end of a node, ending with delete, which asks first.
 * Clicks on them never select the node.
 */
function renderActions(actions: NodeAction[], remove: DeleteAction) {
  return h('div', {
    style: { display: 'flex', alignItems: 'center', gap: '2px' },
    onClick: (e: Event) => e.stopPropagation()
  }, [
    ...actions.map(action => h(NTooltip, { trigger: 'hover' }, {
      trigger: () => h(NButton, {
        text: true,
        size: 'tiny',
        onClick: (e: Event) => {
          e.stopPropagation()
          action.run()
        }
      }, {
        icon: () => h(NIcon, { component: action.icon, size: action.size })
      }),
      default: () => action.tooltip
    })),
    h(NPopconfirm, {
      onPositiveClick: remove.run
    }, {
      trigger: () => h(NTooltip, { trigger: 'hover' }, {
        trigger: () => h(NButton, {
          text: true,
          size: 'tiny',
          type: 'error',
          onClick: (e: Event) => e.stopPropagation()
        }, {
          icon: () => h(NIcon, { component: DeleteIcon, size: 16 })
        }),
        default: () => remove.tooltip
      }),
      default: () => remove.confirm
    })
  ])
}

function nodeProps({ option }: { option: TreeOption }) {
  return {
    onClick() {
      if (option.type === 'request') {
        selectedItem.value = option.data as ApiRequest
        emit('select-request', option.data)
      } else if (option.type === 'folder') {
        selectedItem.value = option.data as ApiCollectionFolder
        emit('select-folder', option.data)
      }
    },
    onDblclick() {
      if (option.type === 'request') {
        emit('edit-request', option.data)
      }
    }
  }
}

/**
 * Names from the collection root down to a folder.
 *
 * The collection runner addresses a folder by path rather than by reference,
 * because the run happens in the main process against a re-parsed copy.
 */
function folderPathOf(target: ApiCollectionFolder): string[] {
  return CollectionTreeCommon.pathOf(props.collection, target) ?? [target.Name]
}

// --- Drag and drop reordering ---

const dragDrop = new TreeDragDrop({
  collection: () => props.collection,
  onMoved: () => emit('reorder')
})

// --- Expanded and selected nodes ---

// Matches buried in subfolders are useless if the user still has to expand to
// them, so filtering opens every folder that survived the filter.
watch(filterText, (value) => {
  if (!value.trim()) {
    expandedKeys.value = []
    return
  }
  const keys: string[] = []
  const collect = (nodes: TreeOption[]) => {
    for (const node of nodes) {
      if (node.children?.length) {
        keys.push(node.key as string)
        collect(node.children)
      }
    }
  }
  collect(treeData.value)
  expandedKeys.value = keys
})

function pathToRequest(nodes: TreeOption[], request: ApiRequest): string[] | null {
  for (const node of nodes) {
    if (node.data === request) return [node.key as string]
    const nested = node.children ? pathToRequest(node.children, request) : null
    if (nested) return [node.key as string, ...nested]
  }
  return null
}

/**
 * Off while folders open by themselves. Naive UI ignores clicks until an
 * expand animation ends, and one it starts here may never end.
 */
const animated = ref(true)

// The open request is selected and its folders opened, so the tree always
// shows where the active tab lives.
watch([() => props.activeRequest, treeData], ([request]) => {
  const path = request ? pathToRequest(treeData.value, request) : null
  if (!path) {
    selectedKeys.value = []
    return
  }
  selectedKeys.value = [path[path.length - 1]]
  const folders = path.slice(0, -1).filter(key => !expandedKeys.value.includes(key))
  if (!folders.length) return
  animated.value = false
  expandedKeys.value = [...expandedKeys.value, ...folders]
  nextTick(() => { animated.value = true })
}, { immediate: true })

function handleSelect(keys: string[]) {
  selectedKeys.value = keys
}

function handleExpand(keys: string[]) {
  expandedKeys.value = keys
}

// --- Adding ---

/** New requests and folders go into the selected folder, else the collection root. */
function selectedFolder(): ApiCollectionFolder | null {
  return selectedItem.value instanceof ApiCollectionFolder ? selectedItem.value : null
}

function addRequest() {
  emit('add-request', selectedFolder())
}

function addFolder() {
  emit('add-folder', selectedFolder())
}
</script>

<script lang="ts">
import { h } from 'vue'
export default {
  name: 'CollectionTree'
}
</script>

<style scoped>
.collection-tree {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.collection-filter {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px 8px;
  flex-shrink: 0;
}

.collection-filter-empty {
  padding: 24px 12px;
}

:deep(.n-tree) {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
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

:deep(.n-tree-node-content:hover) {
  background-color: var(--n-node-color-hover);
}

/* The selected row is already highlighted as a whole; a hover colour on its
   content alone would show it in two shades. */
:deep(.n-tree-node--selected .n-tree-node-content:hover) {
  background-color: transparent;
}

:deep(.n-tree-node-content__suffix) {
  flex-shrink: 0;
}
</style>
