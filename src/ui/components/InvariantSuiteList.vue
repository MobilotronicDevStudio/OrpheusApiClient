<template>
  <SidebarItemList
    :title="t('suites.title')"
    :icon="TestIcon"
    :items="items"
    :active-id="activeSuite?.Id ?? null"
    :labels="labels"
    :is-running="id => isRunning(suiteOf(id)!)"
    @create="emit('create')"
    @open="id => emitFor('open', id)"
    @run="id => emitFor('run', id)"
    @rename="id => emitFor('rename', id)"
    @duplicate="id => emitFor('duplicate', id)"
    @delete="id => emitFor('delete', id)"
  />
</template>

<script setup lang="ts">
/** The current collection's invariant suites, below its plans. */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { TestIcon } from '../icons'
import type { ApiCollection } from '@shared/models/api/apiCollection'
import type { InvariantSuite } from '@shared/models/api/invariantSuite'
import { InvariantCommon } from '@shared/invariants/invariantCommon'
import SidebarItemList, { type SidebarItem, type SidebarItemLabels } from './SidebarItemList.vue'

const props = defineProps<{
  collection: ApiCollection
  /** The suite in the active tab, highlighted when it is in this collection. */
  activeSuite: InvariantSuite | null
  isRunning: (suite: InvariantSuite) => boolean
}>()

type SuiteAction = 'open' | 'run' | 'rename' | 'duplicate' | 'delete'

const emit = defineEmits<{
  (e: 'create'): void
  (e: SuiteAction, suite: InvariantSuite): void
}>()

const { t } = useI18n()

const items = computed<SidebarItem[]>(() => props.collection.InvariantSuites.map(suite => {
  const ready = !InvariantCommon.problems(props.collection, suite).length
  return { id: suite.Id, name: suite.Name, ...(ready ? {} : { warning: t('suites.notReady') }) }
}))

const labels = computed<SidebarItemLabels>(() => ({
  add: t('suites.add'),
  empty: t('suites.empty'),
  run: t('suites.explore'),
  more: t('suites.more'),
  rename: t('suites.rename'),
  duplicate: t('suites.duplicate'),
  delete: t('suites.delete'),
  confirmDelete: name => t('suites.confirmDelete', { name }),
}))

function suiteOf(id: string): InvariantSuite | undefined {
  return props.collection.InvariantSuites.find(suite => suite.Id === id)
}

function emitFor(action: SuiteAction, id: string): void {
  const suite = suiteOf(id)
  // Each action is its own overload of emit, so the union has to be split.
  if (suite) (emit as (e: SuiteAction, suite: InvariantSuite) => void)(action, suite)
}
</script>
