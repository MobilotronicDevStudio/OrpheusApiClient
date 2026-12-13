<script setup lang="ts">
/**
 * Cookie jar manager: lists every stored cookie, and lets the user edit or
 * delete individual entries.
 *
 * Cookies arrive here two ways (captured from `Set-Cookie` on a response, or
 * typed in by hand to prime a session), and both are editable the same way.
 */
import { ref, computed, watch, h } from 'vue'
import {
  NModal, NDataTable, NSpace, NButton, NInput, NSwitch, NPopconfirm,
  NEmpty, NIcon, NTag, NScrollbar, type DataTableColumns
} from 'naive-ui'
import { DeleteIcon, AddIcon, CookieIllustration } from '../icons'
import { useI18n } from 'vue-i18n'
import { CookieJar, type StoredCookie } from '@shared/api/cookieJar'

const { t } = useI18n()

const visible = defineModel<boolean>('show', { required: true })

const props = defineProps<{
  jar: CookieJar
}>()

const emit = defineEmits<{
  (e: 'save', jar: CookieJar): void
}>()

/** Working copy, so Cancel really discards. */
const draft = ref<StoredCookie[]>([])
const filter = ref('')

watch(visible, show => {
  if (!show) return
  draft.value = props.jar.all().map(cookie => ({ ...cookie }))
  filter.value = ''
})

const filtered = computed(() => {
  const needle = filter.value.trim().toLowerCase()
  if (!needle) return draft.value
  return draft.value.filter(cookie =>
    cookie.name.toLowerCase().includes(needle) ||
    cookie.domain.toLowerCase().includes(needle)
  )
})

function textCell(cookie: StoredCookie, key: 'name' | 'value' | 'domain' | 'path') {
  return h(NInput, {
    value: cookie[key],
    size: 'tiny',
    onUpdateValue: (next: string) => { cookie[key] = next }
  })
}

const columns = computed<DataTableColumns<StoredCookie>>(() => [
  {
    title: t('cookies.name'),
    key: 'name',
    width: 150,
    render: row => textCell(row, 'name')
  },
  {
    title: t('cookies.value'),
    key: 'value',
    render: row => textCell(row, 'value')
  },
  {
    title: t('cookies.domain'),
    key: 'domain',
    width: 160,
    render: row => textCell(row, 'domain')
  },
  {
    title: t('cookies.path'),
    key: 'path',
    width: 110,
    render: row => textCell(row, 'path')
  },
  {
    title: t('cookies.expires'),
    key: 'expiresAt',
    width: 160,
    render: row => row.expiresAt === undefined
      ? h(NTag, { size: 'tiny', bordered: false }, { default: () => t('cookies.session') })
      : new Date(row.expiresAt).toLocaleString()
  },
  {
    title: t('cookies.secure'),
    key: 'secure',
    width: 70,
    render: row => h(NSwitch, {
      value: row.secure,
      size: 'small',
      onUpdateValue: (next: boolean) => { row.secure = next }
    })
  },
  {
    title: t('cookies.httpOnly'),
    key: 'httpOnly',
    width: 80,
    render: row => h(NSwitch, {
      value: row.httpOnly,
      size: 'small',
      onUpdateValue: (next: boolean) => { row.httpOnly = next }
    })
  },
  {
    title: '',
    key: 'actions',
    width: 44,
    render: row => h(NPopconfirm, {
      onPositiveClick: () => removeCookie(row)
    }, {
      trigger: () => h(NButton, { text: true, size: 'tiny', type: 'error' }, {
        icon: () => h(NIcon, { component: DeleteIcon, size: 15 })
      }),
      default: () => t('cookies.confirmDelete')
    })
  }
])

function removeCookie(cookie: StoredCookie) {
  const index = draft.value.indexOf(cookie)
  if (index !== -1) draft.value.splice(index, 1)
}

function addCookie() {
  draft.value.unshift({
    name: '',
    value: '',
    domain: '',
    path: '/',
    secure: false,
    httpOnly: false,
    hostOnly: true
  })
}

function clearAll() {
  draft.value = []
}

function handleSave() {
  // Nameless or domainless rows are half-finished edits, not cookies; a jar
  // entry with no domain could never match a request anyway.
  const usable = draft.value.filter(cookie => cookie.name.trim() && cookie.domain.trim())
  emit('save', new CookieJar(usable))
  visible.value = false
}
</script>

<template>
  <n-modal
    v-model:show="visible"
    :title="t('cookies.title')"
    preset="card"
    style="width: 1000px; height: 620px"
    content-style="display: flex; flex-direction: column; overflow: hidden"
  >
    <n-space align="center" justify="space-between" style="margin-bottom: 12px">
      <n-input
        v-model:value="filter"
        size="small"
        clearable
        :placeholder="t('cookies.filterPlaceholder')"
        style="width: 260px"
      />
      <n-space>
        <n-button size="small" @click="addCookie">
          <template #icon><n-icon :component="AddIcon" size="14" /></template>
          {{ t('cookies.add') }}
        </n-button>
        <n-popconfirm @positive-click="clearAll">
          <template #trigger>
            <n-button size="small" type="error" secondary :disabled="draft.length === 0">
              {{ t('cookies.clearAll') }}
            </n-button>
          </template>
          {{ t('cookies.confirmClearAll') }}
        </n-popconfirm>
      </n-space>
    </n-space>

    <n-empty
      v-if="draft.length === 0"
      :description="t('cookies.empty')"
      style="padding: 40px 0"
    >
      <template #icon><CookieIllustration /></template>
    </n-empty>
    <n-scrollbar v-else style="flex: 1">
      <n-data-table
        :columns="columns"
        :data="filtered"
        :bordered="false"
        size="small"
        :row-key="(row: StoredCookie) => `${row.domain}|${row.path}|${row.name}`"
      />
    </n-scrollbar>

    <template #footer>
      <n-space justify="end">
        <n-button @click="visible = false">{{ t('common.cancel') }}</n-button>
        <n-button type="primary" @click="handleSave">{{ t('common.save') }}</n-button>
      </n-space>
    </template>
  </n-modal>
</template>
