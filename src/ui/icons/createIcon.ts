import { defineComponent, h, inject, type InjectionKey, type PropType, type Ref } from 'vue'

type Node = [string, Record<string, string | number>]
export interface IconArtwork {
  label: string
  compact: Node[]
  detail: Node[]
}

export interface IconPalette {
  accent: string
  surface: string
  illustration: string
}

export const iconPaletteKey: InjectionKey<Ref<IconPalette>> = Symbol('orpheus-icon-palette')
const defaultPalette: IconPalette = { accent: '#BC944D', surface: '#FFFFFF', illustration: '#25435D' }

/** Icons inherit control colour, so hover, disabled and status states stay intact. */
export function createIcon(name: string, artwork: IconArtwork, illustrated = false) {
  return defineComponent({
    name: `Orpheus${name}Icon`,
    inheritAttrs: false,
    props: {
      size: { type: [Number, String] as PropType<number | string>, default: '1em' },
      detail: { type: Boolean, default: illustrated },
    },
    setup(props, { attrs }) {
      // Vue injection also reaches teleported dialogs, unlike ancestor CSS variables.
      const palette = inject(iconPaletteKey, null)
      return () => {
        const colours = palette?.value ?? defaultPalette
        return h('svg', {
          ...attrs,
          class: ['orpheus-icon', attrs.class],
          xmlns: 'http://www.w3.org/2000/svg',
          viewBox: '0 0 24 24',
          width: props.size,
          height: props.size,
          style: [
            {
              '--orpheus-icon-accent': colours.accent,
              '--orpheus-icon-surface': colours.surface,
              ...(props.detail ? { color: colours.illustration } : {}),
            },
            attrs.style,
          ],
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': props.detail ? 1.6 : 1.75,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        }, (props.detail ? artwork.detail : artwork.compact).map(([tag, definition]) => {
          const node = { ...definition }
          for (const attr of ['fill', 'stroke']) {
            if (node[attr] === 'ink') node[attr] = 'currentColor'
            if (node[attr] === 'accent') node[attr] = 'var(--orpheus-icon-accent, currentColor)'
            if (node[attr] === 'canvas') node[attr] = 'var(--orpheus-icon-surface, #fff)'
            if (node[attr] === 'support') {
              node[attr] = 'currentColor'
              node['fill-opacity'] = 0.08
            }
          }
          return h(tag, node)
        }))
      }
    },
  })
}
