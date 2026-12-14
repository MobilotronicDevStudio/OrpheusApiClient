<template>
  <div class="body-version-bar">
    <n-tooltip v-if="set.versions.length > 0" trigger="hover">
      <template #trigger>
        <n-select
          :value="set.selected"
          :options="list.choices(set)"
          size="small"
          style="width: 160px; flex-shrink: 0;"
          @update:value="(v: string) => set.selected = v"
        ><template #arrow><ChevronDownIcon /></template></n-select>
      </template>
      {{ t(texts.select) }}
    </n-tooltip>
    <n-tooltip v-if="list.current(set)" trigger="hover">
      <template #trigger>
        <n-input
          :value="list.current(set)!.name"
          size="small"
          :placeholder="t('body.renameVersion')"
          style="flex: 1;"
          @update:value="(v: string) => list.rename(set, v)"
        />
      </template>
      {{ t(texts.name) }}
    </n-tooltip>
    <n-tooltip trigger="hover">
      <template #trigger>
        <n-button size="small" dashed @click="list.add(set)">
          {{ t('body.addVersion') }}
        </n-button>
      </template>
      {{ t(texts.add) }}
    </n-tooltip>
    <n-popconfirm
      v-if="list.canRemove(set)"
      @positive-click="list.remove(set)"
    >
      <template #trigger>
        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button size="small" type="error" secondary>
              {{ t('body.removeVersion') }}
            </n-button>
          </template>
          {{ t(texts.remove) }}
        </n-tooltip>
      </template>
      {{ t(texts.confirmRemove) }}
    </n-popconfirm>
  </div>
</template>

<script setup lang="ts" generic="V extends { name: string }">
/**
 * Picks, names, adds and removes a request's versions of one kind: its
 * bodies or its scripts.
 */
import { computed } from 'vue'
import { NSelect, NInput, NButton, NPopconfirm, NTooltip } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { ChevronDownIcon } from '../icons'
import type { VersionList, VersionSet } from '../workspace/versionList'

const props = defineProps<{
  list: VersionList<V>
  set: VersionSet<V>
  kind: 'body' | 'script'
}>()

const { t } = useI18n()

const TEXTS = {
  body: {
    select: 'tooltips.selectBodyVersion',
    name: 'tooltips.bodyVersionName',
    add: 'tooltips.addBodyVersion',
    remove: 'tooltips.removeBodyVersion',
    confirmRemove: 'body.confirmRemoveVersion'
  },
  script: {
    select: 'tooltips.selectScriptVersion',
    name: 'tooltips.scriptVersionName',
    add: 'tooltips.addScriptVersion',
    remove: 'tooltips.removeScriptVersion',
    confirmRemove: 'scripts.confirmRemoveVersion'
  }
}

const texts = computed(() => TEXTS[props.kind])
</script>
