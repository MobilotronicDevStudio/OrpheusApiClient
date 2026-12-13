<template>
  <SidebarItemList
    :title="t('plans.title')"
    :icon="RunIcon"
    :items="items"
    :active-id="activePlan?.Id ?? null"
    :labels="labels"
    :is-running="id => isRunning(planOf(id)!)"
    @create="emit('create')"
    @open="id => emitFor('open', id)"
    @run="id => emitFor('run', id)"
    @rename="id => emitFor('rename', id)"
    @duplicate="id => emitFor('duplicate', id)"
    @delete="id => emitFor('delete', id)"
  />
</template>

<script setup lang="ts">
/** The current collection's execution plans, below its tree. */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RunIcon } from '../icons'
import type { ApiCollection } from '@shared/models/api/apiCollection'
import type { ExecutionPlan } from '@shared/models/api/executionPlan'
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon'
import SidebarItemList, { type SidebarItem, type SidebarItemLabels } from './SidebarItemList.vue'

const props = defineProps<{
  collection: ApiCollection
  /** The plan in the active tab, highlighted when it is in this collection. */
  activePlan: ExecutionPlan | null
  isRunning: (plan: ExecutionPlan) => boolean
}>()

type PlanAction = 'open' | 'run' | 'rename' | 'duplicate' | 'delete'

const emit = defineEmits<{
  (e: 'create'): void
  (e: PlanAction, plan: ExecutionPlan): void
}>()

const { t } = useI18n()

const items = computed<SidebarItem[]>(() => props.collection.ExecutionPlans.map(plan => {
  const broken = ExecutionPlanCommon.brokenSteps(props.collection, plan)
  return { id: plan.Id, name: plan.Name, ...(broken ? { warning: t('plans.stepsBroken', { count: broken }) } : {}) }
}))

const labels = computed<SidebarItemLabels>(() => ({
  add: t('plans.add'),
  empty: t('plans.empty'),
  run: t('plans.run'),
  more: t('plans.more'),
  rename: t('plans.rename'),
  duplicate: t('plans.duplicate'),
  delete: t('plans.delete'),
  confirmDelete: name => t('plans.confirmDelete', { name }),
}))

function planOf(id: string): ExecutionPlan | undefined {
  return props.collection.ExecutionPlans.find(plan => plan.Id === id)
}

function emitFor(action: PlanAction, id: string): void {
  const plan = planOf(id)
  // Each action is its own overload of emit, so the union has to be split.
  if (plan) (emit as (e: PlanAction, plan: ExecutionPlan) => void)(action, plan)
}
</script>
