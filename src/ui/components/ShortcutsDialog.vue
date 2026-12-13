<script setup lang="ts">
/**
 * Reference sheet for every keyboard shortcut.
 *
 * Driven by the same table the matcher uses, so it cannot describe a binding
 * that does not exist.
 */
import { NModal, NTable, useThemeVars } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { SHORTCUTS, formatShortcut } from '../shortcuts'

const { t } = useI18n()
const themeVars = useThemeVars()

const visible = defineModel<boolean>('show', { required: true })
</script>

<template>
  <n-modal
    v-model:show="visible"
    :title="t('shortcuts.title')"
    preset="card"
    style="width: 520px"
  >
    <n-table :bordered="false" :single-line="false" size="small">
      <thead>
        <tr>
          <th style="width: 160px">{{ t('shortcuts.shortcut') }}</th>
          <th>{{ t('shortcuts.action') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="shortcut in SHORTCUTS" :key="shortcut.action">
          <td><kbd class="key">{{ formatShortcut(shortcut) }}</kbd></td>
          <td>{{ t(shortcut.labelKey) }}</td>
        </tr>
      </tbody>
    </n-table>
  </n-modal>
</template>

<style scoped>
.key {
  display: inline-block;
  padding: 2px 7px;
  border: 1px solid v-bind('themeVars.borderColor');
  border-bottom-width: 2px;
  border-radius: 4px;
  background: v-bind('themeVars.actionColor');
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 12px;
  white-space: nowrap;
}
</style>
