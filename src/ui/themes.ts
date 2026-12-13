/**
 * Naive UI theme overrides for light and dark modes.
 *
 * Palette: #000814 · #001d3d · #003566 · #ffc300 · #ffd60a
 * Deep navy + gold: dark mode is the hero, light mode uses navy as the primary accent.
 *
 * Full token reference: https://www.naiveui.com/en-US/os-theme/docs/customize-theme
 */
import type { GlobalThemeOverrides } from 'naive-ui'

export const lightThemeOverrides: GlobalThemeOverrides = {
  common: {
    // Accent: navy (gold reads poorly on white backgrounds)
    primaryColor: '#003566',
    primaryColorHover: '#001d3d',
    primaryColorPressed: '#000814',
    primaryColorSuppl: '#ffc300',       // gold used for badges / tags

    // Status colors
    infoColor: '#0284c7',
    infoColorHover: '#0369a1',
    infoColorPressed: '#075985',
    infoColorSuppl: '#0ea5e9',

    successColor: '#16a34a',
    successColorHover: '#15803d',
    successColorPressed: '#166534',
    successColorSuppl: '#22c55e',

    warningColor: '#d97706',
    warningColorHover: '#b45309',
    warningColorPressed: '#92400e',
    warningColorSuppl: '#f59e0b',

    errorColor: '#dc2626',
    errorColorHover: '#b91c1c',
    errorColorPressed: '#991b1b',
    errorColorSuppl: '#ef4444',

    // Surfaces: clean whites with a faint navy tint
    bodyColor: '#f4f6fb',
    cardColor: '#ffffff',
    modalColor: '#ffffff',
    popoverColor: '#ffffff',
    tableColor: '#ffffff',
    inputColor: '#ffffff',
    actionColor: '#eaecf4',             // toolbar / action bar
    tagColor: '#dde3f0',
    codeColor: '#e8ecf6',
    tabColor: '#e8ecf6',
    tableHeaderColor: '#e8ecf6',

    // Text: rich navy tones
    textColorBase: '#000000',
    textColor1: '#000814',              // headings: deepest navy
    textColor2: '#001d3d',              // body text
    textColor3: '#4a6585',              // secondary / muted

    // Borders & dividers
    borderColor: '#b8c8de',
    dividerColor: '#c8d4e6',
    borderRadius: '6px',
    borderRadiusSmall: '4px',

    // Interactive states
    hoverColor: '#dde3f0',
    pressedColor: '#cdd6ea',
    tableColorHover: 'rgba(0, 53, 102, 0.06)',
    tableColorStriped: 'rgba(0, 53, 102, 0.03)',

    // Icons / close
    iconColor: 'rgba(0, 29, 61, 0.55)',
    iconColorHover: 'rgba(0, 8, 20, 0.85)',
    closeIconColor: 'rgba(0, 29, 61, 0.55)',
    closeColorHover: 'rgba(0, 0, 0, 0.07)',
    closeColorPressed: 'rgba(0, 0, 0, 0.13)',

    // Placeholder
    placeholderColor: 'rgba(74, 101, 133, 0.6)',

    // Scrollbar
    scrollbarColor: 'rgba(0, 53, 102, 0.22)',
    scrollbarColorHover: 'rgba(0, 53, 102, 0.4)',

    // Shadows
    boxShadow1: '0 1px 2px -1px rgba(0,0,0,.1), 0 2px 6px 0 rgba(0,0,0,.07)',
    boxShadow2: '0 3px 8px -2px rgba(0,0,0,.11), 0 6px 18px 0 rgba(0,0,0,.07)',
  },
  Layout: {
    siderColor: '#e4e9f4',
    siderBorderColor: '#b8c8de',
    headerColor: '#ffffff',
    headerBorderColor: '#b8c8de',
    color: '#f4f6fb',
  },
  Button: {
    borderRadiusMedium: '6px',
    borderRadiusSmall: '4px',
  },
  Input: {
    borderRadius: '6px',
    border: '1px solid #b8c8de',
    borderHover: '1px solid #003566',
    borderFocus: '1px solid #003566',
  },
  Card: {
    borderRadius: '8px',
    borderColor: '#b8c8de',
  },
  Tree: {
    nodeTextColor: '#001d3d',
  },
}

export const darkThemeOverrides: GlobalThemeOverrides = {
  common: {
    // Accent: VS Code blue
    primaryColor: '#007acc',
    primaryColorHover: '#1a9ae0',
    primaryColorPressed: '#005a9e',
    primaryColorSuppl: '#1a9ae0',

    // Status colors
    infoColor: '#4fc1ff',
    infoColorHover: '#87d7ff',
    infoColorPressed: '#29b0ff',
    infoColorSuppl: '#29b0ff',

    successColor: '#4ec994',
    successColorHover: '#80dbb4',
    successColorPressed: '#28a870',
    successColorSuppl: '#28a870',

    warningColor: '#d7ba7d',
    warningColorHover: '#e8d0a0',
    warningColorPressed: '#c0a060',
    warningColorSuppl: '#c0a060',

    errorColor: '#f44747',
    errorColorHover: '#f77070',
    errorColorPressed: '#d02020',
    errorColorSuppl: '#d02020',

    // Surfaces: VS Dark greys
    bodyColor: '#1e1e1e',               // editor / page background
    cardColor: '#252526',               // panels / cards
    modalColor: '#2d2d30',
    popoverColor: '#2d2d30',
    tableColor: '#252526',
    inputColor: '#1e1e1e',
    actionColor: '#2d2d30',             // toolbar / action bar
    tagColor: '#3e3e42',
    codeColor: '#252526',
    tabColor: '#2d2d30',
    tableHeaderColor: '#2d2d30',

    // Text
    textColorBase: '#d4d4d4',
    textColor1: '#d4d4d4',              // headings: VS Code default text
    textColor2: '#cccccc',              // body text
    textColor3: '#858585',              // muted / secondary

    // Borders & dividers
    borderColor: '#3e3e42',
    dividerColor: '#2d2d30',
    borderRadius: '6px',
    borderRadiusSmall: '4px',

    // Interactive states
    hoverColor: '#2d2d30',
    pressedColor: '#3e3e42',
    tableColorHover: 'rgba(0, 122, 204, 0.08)',
    tableColorStriped: 'rgba(0, 122, 204, 0.03)',

    // Icons / close
    iconColor: 'rgba(212, 212, 212, 0.6)',
    iconColorHover: 'rgba(212, 212, 212, 0.95)',
    closeIconColor: 'rgba(212, 212, 212, 0.6)',
    closeColorHover: 'rgba(255, 255, 255, 0.07)',
    closeColorPressed: 'rgba(255, 255, 255, 0.13)',

    // Placeholder
    placeholderColor: 'rgba(133, 133, 133, 0.7)',

    // Scrollbar: VS Code style subtle grey
    scrollbarColor: 'rgba(121, 121, 121, 0.35)',
    scrollbarColorHover: 'rgba(121, 121, 121, 0.6)',

    // Shadows
    boxShadow1: '0 1px 3px rgba(0,0,0,.4), 0 2px 8px rgba(0,0,0,.3)',
    boxShadow2: '0 3px 10px rgba(0,0,0,.5), 0 6px 20px rgba(0,0,0,.35)',
  },
  Layout: {
    siderColor: '#252526',              // VS Code sidebar background
    siderBorderColor: '#3e3e42',
    headerColor: '#3e3e42',             // VS Code title bar / menu bar
    headerBorderColor: '#2d2d30',
    color: '#1e1e1e',
  },
  Input: {
    borderRadius: '6px',
    border: '1px solid #3e3e42',
    borderHover: '1px solid #007acc',
    borderFocus: '1px solid #007acc',
    caretColor: '#d4d4d4',
  },
  Card: {
    borderRadius: '8px',
    borderColor: '#3e3e42',
    color: '#252526',
  },
  Tree: {
    nodeTextColor: '#cccccc',
  },
  Button: {
    borderRadiusMedium: '6px',
    borderRadiusSmall: '4px',
  },
  // hoverColor (#2d2d30) equals popoverColor (#2d2d30) in dark; no visible hover without this
  Dropdown: {
    optionColorHover: 'rgba(255, 255, 255, 0.08)',
  },
}
