<template>
  <n-modal
    v-model:show="show"
    preset="card"
    :title="t('environments.manage')"
    style="width: 800px"
    :segmented="{ content: 'soft', footer: 'soft' }"
  >
    <n-space vertical :size="16">
      <n-space justify="space-between">
        <n-select
          v-model:value="currentEnvironmentId"
          :options="environmentOptions"
          :placeholder="t('environments.selectEnvironment')"
          :aria-label="t('environments.selectEnvironment')"
          style="width: 300px"
          @update:value="handleSelectEnvironment"
        ><template #arrow><ChevronDownIcon /></template></n-select>
        <n-space>
          <n-tooltip :delay="500">
            <template #trigger>
              <n-button 
                @click="handleNew" 
                type="primary"
                :aria-label="t('environments.createNew')"
              >
                {{ t('environments.createNew') }}
              </n-button>
            </template>
            {{ t('environments.createNew') }}
          </n-tooltip>
          <n-tooltip :delay="500">
            <template #trigger>
              <n-button 
                @click="handleDelete" 
                :disabled="!currentEnvironmentId"
                type="error"
                :aria-label="t('common.delete')"
              >
                {{ t('common.delete') }}
              </n-button>
            </template>
            {{ t('common.delete') }}
          </n-tooltip>
        </n-space>
      </n-space>

      <n-divider />

      <div v-if="currentEnvironment">
        <n-form :model="currentEnvironment" label-placement="top">
          <n-form-item :label="t('common.name')">
            <n-input 
              v-model:value="currentEnvironment.Name" 
              :placeholder="t('common.name')"
              :aria-label="t('common.name')"
            />
          </n-form-item>
          <n-form-item :label="t('environments.allowExploration')" :feedback="t('environments.allowExplorationHint')" :validation-status="currentEnvironment.AllowExploration ? 'warning' : undefined">
            <n-switch v-model:value="currentEnvironment.AllowExploration" :aria-label="t('environments.allowExploration')" />
          </n-form-item>
        </n-form>

        <n-space vertical :size="12">
          <n-space justify="space-between" align="center">
            <n-text strong>{{ t('environments.variables') }}</n-text>
            <n-tooltip :delay="500">
              <template #trigger>
                <n-button 
                  size="small" 
                  @click="handleAddVariable"
                  :aria-label="t('environments.addVariable')"
                >
                  {{ t('environments.addVariable') }}
                </n-button>
              </template>
              {{ t('environments.addVariable') }}
            </n-tooltip>
          </n-space>

          <n-data-table
            :columns="columns"
            :data="variablesList"
            :row-key="(row) => row.id"
            :pagination="false"
            :bordered="true"
            size="small"
          />
        </n-space>
      </div>

      <n-empty v-else :description="t('environments.createOrSelect')" size="small">
        <template #icon><EnvironmentIllustration /></template>
      </n-empty>
    </n-space>

    <template #footer>
      <n-space justify="end">
        <n-tooltip :delay="500">
          <template #trigger>
            <n-button 
              @click="handleCancel"
              :aria-label="t('common.cancel')"
            >
              {{ t('common.cancel') }}
            </n-button>
          </template>
          {{ t('common.cancel') }}
        </n-tooltip>
        <n-tooltip :delay="500">
          <template #trigger>
            <n-button 
              type="primary" 
              @click="handleSave" 
              :disabled="!currentEnvironment || !currentEnvironment.Name"
              :aria-label="t('common.save')"
            >
              {{ t('common.save') }}
            </n-button>
          </template>
          {{ t('common.save') }}
        </n-tooltip>
      </n-space>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { ref, computed, watch, h } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NModal, NSpace, NSelect, NButton, NInput, NForm, NFormItem,
  NDataTable, NText, NDivider, NEmpty, NIcon, NTooltip, NCheckbox, NSwitch, useMessage, type DataTableColumns
} from 'naive-ui'
import { DeleteIcon, EnvironmentIllustration, ChevronDownIcon } from '../icons'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { normalizeVariableName } from '@shared/api/variableScopes'
import { IpcChannel } from '@shared/types/ipc'
import { ErrorCommon } from '@shared/common/errorCommon'

interface Props {
  show: boolean
  environments: ApiEnvironment[]
  selectedId?: string | null
}

const props = defineProps<Props>()
const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'create', environment: ApiEnvironment): void
  (e: 'update', environment: ApiEnvironment): void
  (e: 'delete', id: string): void
  (e: 'select', id: string | null): void
}>()

const { t } = useI18n()
const message = useMessage()

const show = computed({
  get: () => props.show,
  set: (value) => emit('update:show', value)
})

const currentEnvironmentId = ref<string | null>(null)
const currentEnvironment = ref<ApiEnvironment | null>(null)
const originalEnvironment = ref<ApiEnvironment | null>(null)
/** One editable row. `secret` keeps the value from ever reaching the assistant's model. */
interface VariableRow { id: string; key: string; value: any; secret: boolean }

const variablesList = ref<VariableRow[]>([])

const environmentOptions = computed(() => {
  return props.environments.map(env => ({
    label: env.Name,
    value: env.Id
  }))
})

const syncVariablesList = () => {
  if (!currentEnvironment.value) {
    variablesList.value = []
    return
  }
  variablesList.value = currentEnvironment.value.Variables.entries().map(([key, value], index) => ({
    id: `${key}-${index}`,
    key,
    value,
    secret: currentEnvironment.value!.isSecret(key)
  }))
}

const columns: DataTableColumns<VariableRow> = [
  {
    title: () => t('environments.variableName'),
    key: 'key',
    render: (row) => {
      return h(NInput, {
        value: row.key,
        placeholder: t('environments.variableName'),
        'aria-label': t('environments.variableName'),
        onUpdateValue: (newValue: string) => {
          updateVariableKey(row.key, newValue)
        }
      })
    }
  },
  {
    title: () => t('environments.variableValue'),
    key: 'value',
    render: (row) => {
      return h(NInput, {
        value: String(row.value),
        // Masked while secret; the eye toggle reveals it on demand.
        type: row.secret ? 'password' : 'text',
        showPasswordOn: 'click',
        placeholder: t('environments.variableValue'),
        'aria-label': t('environments.variableValue'),
        onUpdateValue: (newValue: string) => {
          updateVariableValue(row.key, newValue)
        }
      })
    }
  },
  {
    title: () => t('environments.secret'),
    key: 'secret',
    width: 80,
    align: 'center',
    render: (row) => {
      return h(
        NTooltip,
        { delay: 500 },
        {
          trigger: () => h(NCheckbox, {
            checked: row.secret,
            'aria-label': `${t('environments.secret')} ${row.key}`,
            onUpdateChecked: (checked: boolean) => { row.secret = checked }
          }),
          default: () => t('environments.secretHint')
        }
      )
    }
  },
  {
    title: '',
    key: 'actions',
    width: 60,
    render: (row) => {
      return h(
        NTooltip,
        { delay: 500 },
        {
          trigger: () => h(
            NButton,
            {
              size: 'small',
              quaternary: true,
              type: 'error',
              'aria-label': `${t('common.delete')} ${row.key}`,
              onClick: () => deleteVariable(row.key)
            },
            {
              icon: () => h(NIcon, null, { default: () => h(DeleteIcon) })
            }
          ),
          default: () => `${t('common.delete')} ${row.key}`
        }
      )
    }
  }
]

const handleSelectEnvironment = (id: string | null) => {
  if (!id) {
    currentEnvironment.value = null
    originalEnvironment.value = null
    variablesList.value = []
    return
  }

  const env = props.environments.find(e => e.Id === id)
  if (env) {
    currentEnvironment.value = env.clone()
    originalEnvironment.value = env
    syncVariablesList()
  }
}

const handleNew = () => {
  const newEnv = new ApiEnvironment(
    `env-${Date.now()}`,
    t('environments.newEnvironment')
  )
  currentEnvironment.value = newEnv
  currentEnvironmentId.value = null
  originalEnvironment.value = null
  variablesList.value = []
}

const handleAddVariable = () => {
  if (currentEnvironment.value) {
    const newKey = `variable${variablesList.value.length + 1}`
    variablesList.value.push({
      id: `${newKey}-${Date.now()}`,
      key: newKey,
      value: '',
      secret: false
    })
    currentEnvironment.value.Variables.set(newKey, '')
  }
}

const updateVariableKey = (oldKey: string, newKey: string) => {
  if (!currentEnvironment.value || oldKey === newKey) return
  
  const row = variablesList.value.find(v => v.key === oldKey)
  if (row) {
    row.key = newKey
  }
  
  const value = currentEnvironment.value.Variables.get(oldKey)
  currentEnvironment.value.Variables.remove(oldKey)
  currentEnvironment.value.Variables.set(newKey, value)
}

const updateVariableValue = (key: string, value: string) => {
  if (currentEnvironment.value) {
    const row = variablesList.value.find(v => v.key === key)
    if (row) {
      row.value = value
    }
    
    currentEnvironment.value.Variables.set(key, value)
  }
}

const deleteVariable = (key: string) => {
  if (currentEnvironment.value) {
    const index = variablesList.value.findIndex(v => v.key === key)
    if (index !== -1) {
      variablesList.value.splice(index, 1)
    }
    
    currentEnvironment.value.Variables.remove(key)
  }
}

const handleSave = async () => {
  if (!currentEnvironment.value) {
    console.error('No current environment')
    return
  }
  
  if (!currentEnvironment.value.Name) {
    console.error('Environment must have a name before saving')
    return
  }

  currentEnvironment.value.Variables.clear()
  const secrets: string[] = []
  variablesList.value.forEach(v => {
    const key = normalizeVariableName(v.key)
    if (key) {
      currentEnvironment.value!.Variables.set(key, v.value)
      if (v.secret) secrets.push(key)
    }
  })
  currentEnvironment.value.Secrets = secrets

  try {
    const filePath: string | null = await window.orpheus.ipc.invoke(
      IpcChannel.SAVE_ENVIRONMENT_TO_DISK,
      currentEnvironment.value.Name,
      JSON.stringify(currentEnvironment.value.toJSON(), null, 2)
    )

    if (!filePath) {
      throw new Error('No file path returned')
    }

    currentEnvironment.value.Path = filePath

    if (originalEnvironment.value) {
      emit('update', currentEnvironment.value)
    } else {
      emit('create', currentEnvironment.value)
    }

    show.value = false
  } catch (error) {
    console.error('Failed to save environment:', error)
    message.error(t('environments.saveError', { error: ErrorCommon.messageOf(error) }))
  }
}

const handleDelete = () => {
  if (currentEnvironmentId.value) {
    emit('delete', currentEnvironmentId.value)
    currentEnvironmentId.value = null
    currentEnvironment.value = null
    originalEnvironment.value = null
  }
}

const handleCancel = () => {
  show.value = false
  currentEnvironment.value = null
  currentEnvironmentId.value = null
  variablesList.value = []
}

watch(() => props.selectedId, (newId) => {
  if (newId && props.show) {
    currentEnvironmentId.value = newId
    handleSelectEnvironment(newId)
  }
})

watch(() => props.show, (isShown) => {
  if (isShown && props.selectedId) {
    currentEnvironmentId.value = props.selectedId
    handleSelectEnvironment(props.selectedId)
  }
})
</script>

<style scoped>
/* Modal styles handled by Naive UI */
</style>
