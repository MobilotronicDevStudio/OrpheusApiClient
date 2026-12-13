<template>
  <div class="environment-selector">
    <label class="env-label" :for="selectId">{{ t('environments.label') }}</label>
    <div class="env-row">
      <n-select
        v-model:value="chosenId"
        :input-props="{ id: selectId }"
        :options="environmentOptions"
        :render-label="renderOption"
        :consistent-menu-width="false"
        :virtual-scroll="false"
        :menu-props="{ class: 'env-menu' }"
        :placeholder="t('environments.noEnvironment')"
        :aria-label="t('environments.selectEnvironment')"
        :disabled="!collectionId"
        clearable
        size="small"
        class="env-select"
      ><template #arrow><ChevronDownIcon /></template></n-select>
    </div>
  </div>

  <ManageEnvironmentDialog 
    v-model:show="showManageDialog"
    :environments="environments"
    :selected-id="chosenId"
    @create="handleCreateEnvironment"
    @update="handleUpdateEnvironment"
    @delete="handleDeleteEnvironment"
    @select="choose"
  />
</template>

<script setup lang="ts">
import { ref, computed, h, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { NSelect, useThemeVars, useMessage, type SelectOption } from 'naive-ui'
import { ChevronDownIcon } from '../icons'
import ManageEnvironmentDialog from './ManageEnvironmentDialog.vue'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { IpcChannel } from '@shared/types/ipc'
import { PostmanImporter } from '@shared/importExport/postmanConverter'
import { choiceFor, forgetEnvironment, parseChoices, type EnvironmentChoices } from '../environmentChoices'
import { ErrorCommon } from '@shared/common/errorCommon'

/**
 * A collection's environment, picked under the collection switcher. Each
 * collection has its own; the requests in it run against it.
 */
const props = defineProps<{
  /** The collection the picker belongs to: the one the sidebar shows. */
  collectionId?: string | null
  /** Every open collection, to show which others use an environment. */
  collections?: { Id: string; Name: string }[]
}>()

const selectId = 'collection-environment'
const environments = ref<ApiEnvironment[]>([])
/**
 * The environment picked for each collection, by collection id; null means
 * the user chose none. Kept in the app's data, not the collection file,
 * since environment ids only mean something on this machine.
 */
const byCollection = ref<EnvironmentChoices>({})
const showManageDialog = ref(false)
const { t } = useI18n()
const themeVars = useThemeVars()
const message = useMessage()

const environmentOptions = computed(() => {
  return environments.value.map(env => ({
    label: env.Name,
    value: env.Id
  }))
})

/** The other open collections using an environment, so it is clear environments are shared. */
function otherUsers(environmentId: string): string[] {
  return (props.collections ?? [])
    .filter(c => c.Id !== props.collectionId && environmentForCollection(c.Id)?.Id === environmentId)
    .map(c => c.Name)
}

function renderOption(option: SelectOption) {
  const others = otherUsers(String(option.value))
  return h('span', { class: 'env-option' }, [
    h('span', option.label as string),
    others.length
      ? h('span', { class: 'env-option-shared', style: { color: themeVars.value.textColor3 } }, t('environments.alsoUsedBy', { names: others.join(', ') }))
      : null,
  ])
}

/**
 * The environment selected before environments belonged to collections. A
 * collection with no choice of its own uses it, so upgrading keeps every
 * collection on the environment it ran against before.
 */
const defaultEnvironmentId = ref<string | null>(null)

function environmentForCollection(collectionId: string): ApiEnvironment | null {
  const chosen = choiceFor(byCollection.value, collectionId, environments.value)
  if (chosen !== undefined) return chosen
  return environments.value.find(e => e.Id === defaultEnvironmentId.value) ?? null
}

function choose(id: string | null): void {
  if (!props.collectionId) return
  byCollection.value = { ...byCollection.value, [props.collectionId]: id }
  saveEnvironmentsIndex()
}

const chosenId = computed({
  get: () => (props.collectionId ? environmentForCollection(props.collectionId)?.Id ?? null : null),
  set: choose,
})

const handleCreateEnvironment = async (environment: ApiEnvironment) => {
  environments.value.push(environment)
  await saveEnvironmentsIndex()
}

const handleUpdateEnvironment = async (environment: ApiEnvironment) => {
  const index = environments.value.findIndex(e => e.Id === environment.Id)
  if (index !== -1) {
    // The dialog edits a copy; replacing it here is what makes requests
    // resolve against the edited one.
    environments.value[index] = environment
    await saveEnvironmentsIndex()
  } else {
    console.warn('Environment not found in list for update')
  }
}

const handleDeleteEnvironment = async (id: string) => {
  const env = environments.value.find(e => e.Id === id)
  if (env?.Path) {
    try {
      await window.orpheus.ipc.invoke(IpcChannel.REMOVE_ENVIRONMENT_FROM_DISK, env.Path)
    } catch (error) {
      console.error('Failed to remove environment file:', error)
      message.error(t('environments.deleteError', { error: ErrorCommon.messageOf(error) }))
    }
  }
  environments.value = environments.value.filter(e => e.Id !== id)
  byCollection.value = forgetEnvironment(byCollection.value, id)
  if (defaultEnvironmentId.value === id) defaultEnvironmentId.value = null
  await saveEnvironmentsIndex()
}

const saveEnvironmentsIndex = async () => {
  try {
    const paths = environments.value
      .filter(e => e.Path)
      .map(e => e.Path!)
    const indexData = {
      paths,
      selectedId: defaultEnvironmentId.value,
      byCollection: { ...byCollection.value }
    }
    await window.orpheus.ipc.invoke(IpcChannel.SAVE_ENVIRONMENTS_INDEX, indexData)
  } catch (error) {
    console.error('Failed to save environments index:', error)
    message.error(t('environments.saveError', { error: ErrorCommon.messageOf(error) }))
  }
}

const loadEnvironmentsFromIndex = async () => {
  try {
    const indexData: { paths: string[], selectedId: string | null, byCollection?: Record<string, string | null> } = await window.orpheus.ipc.invoke(IpcChannel.GET_ENVIRONMENTS_INDEX)
    byCollection.value = parseChoices(indexData.byCollection)
    
    for (const path of indexData.paths) {
      const data = await window.orpheus.ipc.invoke(IpcChannel.LOAD_ENVIRONMENT_FROM_PATH, path)
      if (data) {
        const environment = ApiEnvironment.fromObject(data)
        environment.Path = path
        environments.value.push(environment)
      }
    }

    defaultEnvironmentId.value = indexData.selectedId ?? null
  } catch (error) {
    console.error('Failed to load environments from index:', error)
    message.error(t('environments.loadError', { error: ErrorCommon.messageOf(error) }))
  }
}

const loadEnvironments = async () => {
  try {
    const result = await window.orpheus.ipc.invoke(IpcChannel.LOAD_JSON_FILE)
    if (result && Array.isArray(result)) {
      const loaded = result.map((env: any) => ApiEnvironment.fromObject(env))
      // Each one gets its own file in the app's data folder.
      for (const environment of loaded) {
        environment.Path = await window.orpheus.ipc.invoke(
          IpcChannel.SAVE_ENVIRONMENT_TO_DISK,
          environment.Name,
          JSON.stringify(environment.toJSON(), null, 2)
        ) ?? undefined
      }
      environments.value = loaded
      await saveEnvironmentsIndex()
    }
  } catch (error) {
    console.error('Failed to load environments:', error)
    message.error(t('environments.loadError', { error: ErrorCommon.messageOf(error) }))
  }
}

const handleLoad = async () => {
  await loadEnvironments()
}

const handleImportPostman = async () => {
  try {
    const result = await window.orpheus.ipc.invoke(IpcChannel.OPEN_IMPORT_FILE, 'postman')
    if (!result) return

    const environment = PostmanImporter.importEnvironmentText(result.content)

    const filePath: string | null = await window.orpheus.ipc.invoke(
      IpcChannel.SAVE_ENVIRONMENT_TO_DISK,
      environment.Name,
      JSON.stringify(environment.toJSON(), null, 2)
    )

    if (!filePath) {
      throw new Error('No file path returned')
    }

    environment.Path = filePath
    environments.value.push(environment)
    await saveEnvironmentsIndex()
  } catch (error: any) {
    console.error('Failed to import environment:', error)
    message.error(t('environments.importError', { error: ErrorCommon.messageOf(error) }))
  }
}

onMounted(loadEnvironmentsFromIndex)

/**
 * Writes one environment back to disk.
 *
 * Called after a script mutates environment variables, so the change survives a
 * restart rather than living only in memory for the session.
 */
async function persistEnvironment(environment: ApiEnvironment): Promise<void> {
  try {
    await window.orpheus.ipc.invoke(
      IpcChannel.SAVE_ENVIRONMENT_TO_DISK,
      environment.Name,
      JSON.stringify(environment.toJSON(), null, 2)
    )
  } catch (error) {
    console.error('Failed to persist environment:', error)
  }
}

function openManageDialog(): void {
  showManageDialog.value = true
}

defineExpose({ environments, persistEnvironment, openManageDialog, environmentForCollection, loadFromFile: handleLoad, importFromPostman: handleImportPostman })
</script>

<style scoped>
.environment-selector {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.env-label {
  font-size: 11px;
  color: v-bind('themeVars.textColor3');
  padding-left: 2px;
}

.env-row {
  display: flex;
  align-items: center;
  gap: 2px;
}

.env-select {
  flex: 1;
  min-width: 0;
}

/*
 * Options render in a popover outside this component, hence :global. The
 * menu can be wider than the sidebar, and an option wraps rather than
 * cutting off which collections use it.
 */
:global(.env-menu) {
  min-width: 280px;
  max-width: 420px;
}

:global(.env-menu .n-base-select-option__content) {
  white-space: normal;
  overflow: visible;
}

:global(.env-option) {
  display: flex;
  flex-direction: column;
  line-height: 1.3;
  padding: 2px 0;
}

/* The closed field shows just the name; who else uses it is for the list. */
.env-select :deep(.env-option-shared) {
  display: none;
}

:global(.env-option-shared) {
  font-size: 11px;
}
</style>
