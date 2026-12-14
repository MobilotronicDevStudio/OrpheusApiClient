<script setup lang="ts">
import { computed, onMounted, onUnmounted, provide, ref } from 'vue'
import { NConfigProvider, NMessageProvider, NDialogProvider, darkTheme } from 'naive-ui'
import type { GlobalTheme } from 'naive-ui'
import SplitLayout from './components/SplitLayout.vue'
import i18n, { type SupportedLocale } from '@shared/locales'
import { IpcChannel } from '@shared/types/ipc'
import { lightThemeOverrides, darkThemeOverrides } from './themes'
import { libraryIcons, libraryComponents } from './icons/library'
import { iconPaletteKey } from './icons/createIcon'

// The main process sets the theme (Settings > Theme); the window reports it,
// with System resolved, as its colour scheme.
const darkScheme = window.matchMedia('(prefers-color-scheme: dark)')
const currentTheme = ref<GlobalTheme | null>(darkScheme.matches ? darkTheme : null)
const followScheme = (event: MediaQueryListEvent) => { currentTheme.value = event.matches ? darkTheme : null }
darkScheme.addEventListener('change', followScheme)
provide(iconPaletteKey, computed(() => ({
  accent: currentTheme.value ? '#D9B66F' : '#BC944D',
  surface: currentTheme.value ? '#252526' : '#FFFFFF',
  illustration: currentTheme.value ? '#C5D5E3' : '#25435D',
})))

const themeOverrides = computed(() =>
  currentTheme.value ? darkThemeOverrides : lightThemeOverrides
)

let removeListener: (() => void) | undefined

onMounted(() => {
  if (window.orpheus?.ipc) {
    removeListener = window.orpheus.ipc.on(IpcChannel.CHANGE_LOCALE, (_event: any, newLocale: string) => {
      i18n.global.locale = newLocale as SupportedLocale
    })
  }
})

onUnmounted(() => {
  darkScheme.removeEventListener('change', followScheme)
  if (removeListener) {
    removeListener()
  }
})
</script>

<template>
  <n-config-provider
    :theme="currentTheme"
    :theme-overrides="themeOverrides"
    :icons="libraryIcons"
    :component-options="libraryComponents"
  >
    <n-message-provider>
      <n-dialog-provider>
        <SplitLayout />
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>

<style>
.orpheus-icon {
  display: inline-block;
  vertical-align: middle;
  flex-shrink: 0;
}

</style>
