import { describe, expect, it, vi } from 'vitest'
import { Appearance, type AppearanceFile, type AppTheme, type ThemeSource } from '@/backend/appearance'

function memoryFile(initial: string | null = null): AppearanceFile & { text: string | null } {
  const file = { text: initial, read: () => file.text, write: (t: string) => { file.text = t } }
  return file
}

/** Stands in for nativeTheme; `system` resolves to the given OS setting. */
function fakeSource(systemDark = false): ThemeSource {
  const source = {
    themeSource: 'system' as AppTheme,
    get shouldUseDarkColors() { return source.themeSource === 'system' ? systemDark : source.themeSource === 'dark' },
  }
  return source
}

describe('Appearance', () => {
  it('follows the system until a theme is chosen', () => {
    const source = fakeSource(true)
    const appearance = new Appearance(memoryFile(), source)
    appearance.apply()
    expect(appearance.theme).toBe('system')
    expect(source.themeSource).toBe('system')
    expect(appearance.isDark).toBe(true)
  })

  it('applies the saved theme at startup', () => {
    const source = fakeSource(true)
    const appearance = new Appearance(memoryFile('{ "theme": "light" }'), source)
    appearance.apply()
    expect(appearance.theme).toBe('light')
    expect(source.themeSource).toBe('light')
    expect(appearance.windowBackground).toBe('#f4f6fb')
  })

  it('applies and saves a new theme', () => {
    const file = memoryFile()
    const source = fakeSource()
    const appearance = new Appearance(file, source)
    appearance.apply()
    appearance.set('dark')
    expect(source.themeSource).toBe('dark')
    expect(appearance.windowBackground).toBe('#1e1e1e')
    expect(JSON.parse(file.text!)).toEqual({ theme: 'dark' })
  })

  it('falls back to the system for a broken or unknown setting', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const text of ['not json', '{ "theme": "sepia" }', '[]']) {
      const appearance = new Appearance(memoryFile(text), fakeSource())
      appearance.apply()
      expect(appearance.theme).toBe('system')
    }
  })

  it('still switches when the setting cannot be saved', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const source = fakeSource()
    const appearance = new Appearance({ read: () => null, write: () => { throw new Error('read-only') } }, source)
    appearance.set('dark')
    expect(appearance.theme).toBe('dark')
    expect(source.themeSource).toBe('dark')
  })
})
