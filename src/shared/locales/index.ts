import { createI18n } from 'vue-i18n'
import en from './en'
import el from './el'

export type MessageSchema = typeof en
export type SupportedLocale = 'en' | 'el'

const i18n = createI18n({
  legacy: true,
  locale: 'en',
  fallbackLocale: 'en',
  globalInjection: true,
  messages: {
    en,
    el
  }
})

export default i18n
