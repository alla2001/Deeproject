/**
 * Colour themes for the app chrome and for terminals.
 *
 * The two are separate on purpose: plenty of people want a light app with a
 * dark terminal, or one terminal in a loud palette so it is obvious which one
 * is production. Each app theme names the terminal palette it was designed
 * alongside, and that pairing is what "Match the app" means.
 */

export interface AppThemeColors {
  /** Window background, under everything. */
  bg: string
  /** Sidebar, dialogs, tab strip. */
  bg1: string
  /** Inputs, hovered rows. */
  bg2: string
  /** Selected rows, pills, the highest raised surface. */
  bg3: string
  line: string
  lineSoft: string
  text: string
  textDim: string
  textFaint: string
  accent: string
  /** Text drawn on top of the accent colour. */
  onAccent: string
  ok: string
  warn: string
  bad: string
}

export interface AppTheme {
  id: string
  name: string
  dark: boolean
  /** The terminal palette this theme was designed with. */
  terminal: string
  colors: AppThemeColors
}

export interface TerminalPalette {
  foreground: string
  background: string
  cursor: string
  selectionBackground: string
  black: string
  red: string
  green: string
  yellow: string
  blue: string
  magenta: string
  cyan: string
  white: string
  brightBlack: string
  brightRed: string
  brightGreen: string
  brightYellow: string
  brightBlue: string
  brightMagenta: string
  brightCyan: string
  brightWhite: string
}

export interface TerminalTheme {
  id: string
  name: string
  dark: boolean
  colors: TerminalPalette
}

/** Settings value meaning "use whatever the app theme pairs with". */
export const MATCH_APP = 'match'

export const APP_THEMES: AppTheme[] = [
  {
    id: 'midnight',
    name: 'Midnight',
    dark: true,
    terminal: 'midnight',
    colors: {
      bg: '#0d1017',
      bg1: '#12161f',
      bg2: '#171c27',
      bg3: '#1e2431',
      line: '#262d3b',
      lineSoft: '#1c2230',
      text: '#d7dce5',
      textDim: '#8b94a7',
      textFaint: '#5d6678',
      accent: '#7c8cff',
      onAccent: '#0d1017',
      ok: '#22c55e',
      warn: '#eab308',
      bad: '#f43f5e'
    }
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    dark: true,
    terminal: 'tokyo-night',
    colors: {
      bg: '#1a1b26',
      bg1: '#16161e',
      bg2: '#1f2335',
      bg3: '#292e42',
      line: '#2f334d',
      lineSoft: '#232433',
      text: '#c0caf5',
      textDim: '#9aa5ce',
      textFaint: '#565f89',
      accent: '#7aa2f7',
      onAccent: '#16161e',
      ok: '#9ece6a',
      warn: '#e0af68',
      bad: '#f7768e'
    }
  },
  {
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    dark: true,
    terminal: 'catppuccin-mocha',
    colors: {
      bg: '#1e1e2e',
      bg1: '#181825',
      bg2: '#232334',
      bg3: '#313244',
      line: '#393a50',
      lineSoft: '#2a2b3c',
      text: '#cdd6f4',
      textDim: '#a6adc8',
      textFaint: '#6c7086',
      accent: '#cba6f7',
      onAccent: '#1e1e2e',
      ok: '#a6e3a1',
      warn: '#f9e2af',
      bad: '#f38ba8'
    }
  },
  {
    id: 'dracula',
    name: 'Dracula',
    dark: true,
    terminal: 'dracula',
    colors: {
      bg: '#21222c',
      bg1: '#1b1c24',
      bg2: '#282a36',
      bg3: '#343746',
      line: '#3b3e51',
      lineSoft: '#2c2e3b',
      text: '#f8f8f2',
      textDim: '#b6b8c8',
      textFaint: '#6272a4',
      accent: '#bd93f9',
      onAccent: '#21222c',
      ok: '#50fa7b',
      warn: '#f1fa8c',
      bad: '#ff5555'
    }
  },
  {
    id: 'nord',
    name: 'Nord',
    dark: true,
    terminal: 'nord',
    colors: {
      bg: '#2e3440',
      bg1: '#292e39',
      bg2: '#333a47',
      bg3: '#3b4252',
      line: '#434c5e',
      lineSoft: '#384050',
      text: '#eceff4',
      textDim: '#c3cad6',
      textFaint: '#7b88a1',
      accent: '#88c0d0',
      onAccent: '#2e3440',
      ok: '#a3be8c',
      warn: '#ebcb8b',
      bad: '#bf616a'
    }
  },
  {
    id: 'gruvbox',
    name: 'Gruvbox Dark',
    dark: true,
    terminal: 'gruvbox',
    colors: {
      bg: '#1d2021',
      bg1: '#181a1b',
      bg2: '#282828',
      bg3: '#32302f',
      line: '#3c3836',
      lineSoft: '#2c2a29',
      text: '#ebdbb2',
      textDim: '#bdae93',
      textFaint: '#7c6f64',
      accent: '#fe8019',
      onAccent: '#1d2021',
      ok: '#b8bb26',
      warn: '#fabd2f',
      bad: '#fb4934'
    }
  },
  {
    id: 'one-dark',
    name: 'One Dark',
    dark: true,
    terminal: 'one-dark',
    colors: {
      bg: '#21252b',
      bg1: '#1b1f24',
      bg2: '#282c34',
      bg3: '#2f343e',
      line: '#3a3f4b',
      lineSoft: '#2c313a',
      text: '#dcdfe4',
      textDim: '#abb2bf',
      textFaint: '#5c6370',
      accent: '#61afef',
      onAccent: '#1b1f24',
      ok: '#98c379',
      warn: '#e5c07b',
      bad: '#e06c75'
    }
  },
  {
    id: 'rose-pine',
    name: 'Rosé Pine',
    dark: true,
    terminal: 'rose-pine',
    colors: {
      bg: '#191724',
      bg1: '#16141f',
      bg2: '#1f1d2e',
      bg3: '#26233a',
      line: '#2f2b45',
      lineSoft: '#221f31',
      text: '#e0def4',
      textDim: '#908caa',
      textFaint: '#6e6a86',
      accent: '#ebbcba',
      onAccent: '#191724',
      ok: '#9ccfd8',
      warn: '#f6c177',
      bad: '#eb6f92'
    }
  },
  {
    id: 'light',
    name: 'Daylight',
    dark: false,
    terminal: 'github-light',
    colors: {
      bg: '#ffffff',
      bg1: '#f6f8fa',
      bg2: '#eef1f4',
      bg3: '#e3e8ee',
      line: '#d0d7de',
      lineSoft: '#e1e6eb',
      text: '#1f2328',
      textDim: '#57606a',
      textFaint: '#8c959f',
      accent: '#0969da',
      onAccent: '#ffffff',
      ok: '#1a7f37',
      warn: '#9a6700',
      bad: '#cf222e'
    }
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    dark: false,
    terminal: 'solarized-light',
    colors: {
      bg: '#fdf6e3',
      bg1: '#f5eedb',
      bg2: '#eee8d5',
      bg3: '#e4ddc8',
      line: '#d6cfb9',
      lineSoft: '#e7e0cb',
      text: '#073642',
      textDim: '#586e75',
      textFaint: '#93a1a1',
      accent: '#268bd2',
      onAccent: '#fdf6e3',
      ok: '#859900',
      warn: '#b58900',
      bad: '#dc322f'
    }
  }
]

export const TERMINAL_THEMES: TerminalTheme[] = [
  {
    id: 'midnight',
    name: 'Midnight',
    dark: true,
    colors: {
      foreground: '#d7dce5',
      background: '#0d1017',
      cursor: '#7c8cff',
      selectionBackground: '#2c3a55',
      black: '#20242e',
      red: '#f4707f',
      green: '#7ddb8c',
      yellow: '#f0c674',
      blue: '#7aa6f0',
      magenta: '#c792ea',
      cyan: '#5fd7d7',
      white: '#c6ccd8',
      brightBlack: '#4b5364',
      brightRed: '#ff8b98',
      brightGreen: '#9ff0ac',
      brightYellow: '#ffdd8f',
      brightBlue: '#9ec1ff',
      brightMagenta: '#e0b0ff',
      brightCyan: '#89f0f0',
      brightWhite: '#f2f5fa'
    }
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    dark: true,
    colors: {
      foreground: '#c0caf5',
      background: '#1a1b26',
      cursor: '#c0caf5',
      selectionBackground: '#33467c',
      black: '#15161e',
      red: '#f7768e',
      green: '#9ece6a',
      yellow: '#e0af68',
      blue: '#7aa2f7',
      magenta: '#bb9af7',
      cyan: '#7dcfff',
      white: '#a9b1d6',
      brightBlack: '#414868',
      brightRed: '#f7768e',
      brightGreen: '#9ece6a',
      brightYellow: '#e0af68',
      brightBlue: '#7aa2f7',
      brightMagenta: '#bb9af7',
      brightCyan: '#7dcfff',
      brightWhite: '#c0caf5'
    }
  },
  {
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    dark: true,
    colors: {
      foreground: '#cdd6f4',
      background: '#1e1e2e',
      cursor: '#f5e0dc',
      selectionBackground: '#45475a',
      black: '#45475a',
      red: '#f38ba8',
      green: '#a6e3a1',
      yellow: '#f9e2af',
      blue: '#89b4fa',
      magenta: '#f5c2e7',
      cyan: '#94e2d5',
      white: '#bac2de',
      brightBlack: '#585b70',
      brightRed: '#f38ba8',
      brightGreen: '#a6e3a1',
      brightYellow: '#f9e2af',
      brightBlue: '#89b4fa',
      brightMagenta: '#f5c2e7',
      brightCyan: '#94e2d5',
      brightWhite: '#a6adc8'
    }
  },
  {
    id: 'dracula',
    name: 'Dracula',
    dark: true,
    colors: {
      foreground: '#f8f8f2',
      background: '#282a36',
      cursor: '#f8f8f2',
      selectionBackground: '#44475a',
      black: '#21222c',
      red: '#ff5555',
      green: '#50fa7b',
      yellow: '#f1fa8c',
      blue: '#bd93f9',
      magenta: '#ff79c6',
      cyan: '#8be9fd',
      white: '#f8f8f2',
      brightBlack: '#6272a4',
      brightRed: '#ff6e6e',
      brightGreen: '#69ff94',
      brightYellow: '#ffffa5',
      brightBlue: '#d6acff',
      brightMagenta: '#ff92df',
      brightCyan: '#a4ffff',
      brightWhite: '#ffffff'
    }
  },
  {
    id: 'nord',
    name: 'Nord',
    dark: true,
    colors: {
      foreground: '#d8dee9',
      background: '#2e3440',
      cursor: '#d8dee9',
      selectionBackground: '#434c5e',
      black: '#3b4252',
      red: '#bf616a',
      green: '#a3be8c',
      yellow: '#ebcb8b',
      blue: '#81a1c1',
      magenta: '#b48ead',
      cyan: '#88c0d0',
      white: '#e5e9f0',
      brightBlack: '#4c566a',
      brightRed: '#bf616a',
      brightGreen: '#a3be8c',
      brightYellow: '#ebcb8b',
      brightBlue: '#81a1c1',
      brightMagenta: '#b48ead',
      brightCyan: '#8fbcbb',
      brightWhite: '#eceff4'
    }
  },
  {
    id: 'gruvbox',
    name: 'Gruvbox Dark',
    dark: true,
    colors: {
      foreground: '#ebdbb2',
      background: '#1d2021',
      cursor: '#ebdbb2',
      selectionBackground: '#504945',
      black: '#282828',
      red: '#cc241d',
      green: '#98971a',
      yellow: '#d79921',
      blue: '#458588',
      magenta: '#b16286',
      cyan: '#689d6a',
      white: '#a89984',
      brightBlack: '#928374',
      brightRed: '#fb4934',
      brightGreen: '#b8bb26',
      brightYellow: '#fabd2f',
      brightBlue: '#83a598',
      brightMagenta: '#d3869b',
      brightCyan: '#8ec07c',
      brightWhite: '#ebdbb2'
    }
  },
  {
    id: 'one-dark',
    name: 'One Dark',
    dark: true,
    colors: {
      foreground: '#abb2bf',
      background: '#21252b',
      cursor: '#528bff',
      selectionBackground: '#3e4451',
      black: '#282c34',
      red: '#e06c75',
      green: '#98c379',
      yellow: '#e5c07b',
      blue: '#61afef',
      magenta: '#c678dd',
      cyan: '#56b6c2',
      white: '#abb2bf',
      brightBlack: '#5c6370',
      brightRed: '#e06c75',
      brightGreen: '#98c379',
      brightYellow: '#e5c07b',
      brightBlue: '#61afef',
      brightMagenta: '#c678dd',
      brightCyan: '#56b6c2',
      brightWhite: '#ffffff'
    }
  },
  {
    id: 'rose-pine',
    name: 'Rosé Pine',
    dark: true,
    colors: {
      foreground: '#e0def4',
      background: '#191724',
      cursor: '#524f67',
      selectionBackground: '#2a283e',
      black: '#26233a',
      red: '#eb6f92',
      green: '#31748f',
      yellow: '#f6c177',
      blue: '#9ccfd8',
      magenta: '#c4a7e7',
      cyan: '#ebbcba',
      white: '#e0def4',
      brightBlack: '#6e6a86',
      brightRed: '#eb6f92',
      brightGreen: '#31748f',
      brightYellow: '#f6c177',
      brightBlue: '#9ccfd8',
      brightMagenta: '#c4a7e7',
      brightCyan: '#ebbcba',
      brightWhite: '#e0def4'
    }
  },
  {
    id: 'monokai',
    name: 'Monokai',
    dark: true,
    colors: {
      foreground: '#f8f8f2',
      background: '#272822',
      cursor: '#f8f8f0',
      selectionBackground: '#49483e',
      black: '#272822',
      red: '#f92672',
      green: '#a6e22e',
      yellow: '#f4bf75',
      blue: '#66d9ef',
      magenta: '#ae81ff',
      cyan: '#a1efe4',
      white: '#f8f8f2',
      brightBlack: '#75715e',
      brightRed: '#f92672',
      brightGreen: '#a6e22e',
      brightYellow: '#f4bf75',
      brightBlue: '#66d9ef',
      brightMagenta: '#ae81ff',
      brightCyan: '#a1efe4',
      brightWhite: '#f9f8f5'
    }
  },
  {
    id: 'solarized-dark',
    name: 'Solarized Dark',
    dark: true,
    colors: {
      foreground: '#93a1a1',
      background: '#002b36',
      cursor: '#93a1a1',
      selectionBackground: '#073642',
      black: '#073642',
      red: '#dc322f',
      green: '#859900',
      yellow: '#b58900',
      blue: '#268bd2',
      magenta: '#d33682',
      cyan: '#2aa198',
      white: '#eee8d5',
      brightBlack: '#586e75',
      brightRed: '#cb4b16',
      brightGreen: '#859900',
      brightYellow: '#b58900',
      brightBlue: '#268bd2',
      brightMagenta: '#6c71c4',
      brightCyan: '#2aa198',
      brightWhite: '#fdf6e3'
    }
  },
  {
    id: 'matrix',
    name: 'Phosphor',
    dark: true,
    colors: {
      foreground: '#39ff7a',
      background: '#050a06',
      cursor: '#39ff7a',
      selectionBackground: '#16402a',
      black: '#0b1a10',
      red: '#ff5f5f',
      green: '#39ff7a',
      yellow: '#c8ff5f',
      blue: '#5fd7af',
      magenta: '#87ffaf',
      cyan: '#5fffd7',
      white: '#b8ffcc',
      brightBlack: '#2d6b42',
      brightRed: '#ff8787',
      brightGreen: '#7dff9f',
      brightYellow: '#e0ff87',
      brightBlue: '#87ffd7',
      brightMagenta: '#afffc8',
      brightCyan: '#87ffeb',
      brightWhite: '#e6ffec'
    }
  },
  {
    id: 'github-light',
    name: 'GitHub Light',
    dark: false,
    colors: {
      foreground: '#1f2328',
      background: '#ffffff',
      cursor: '#0969da',
      selectionBackground: '#b6d7ff',
      black: '#24292f',
      red: '#cf222e',
      green: '#116329',
      yellow: '#4d2d00',
      blue: '#0969da',
      magenta: '#8250df',
      cyan: '#1b7c83',
      white: '#6e7781',
      brightBlack: '#57606a',
      brightRed: '#a40e26',
      brightGreen: '#1a7f37',
      brightYellow: '#633c01',
      brightBlue: '#218bff',
      brightMagenta: '#a475f9',
      brightCyan: '#3192aa',
      brightWhite: '#8c959f'
    }
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    dark: false,
    colors: {
      foreground: '#586e75',
      background: '#fdf6e3',
      cursor: '#586e75',
      selectionBackground: '#eee8d5',
      black: '#073642',
      red: '#dc322f',
      green: '#859900',
      yellow: '#b58900',
      blue: '#268bd2',
      magenta: '#d33682',
      cyan: '#2aa198',
      white: '#eee8d5',
      brightBlack: '#002b36',
      brightRed: '#cb4b16',
      brightGreen: '#586e75',
      brightYellow: '#657b83',
      brightBlue: '#839496',
      brightMagenta: '#6c71c4',
      brightCyan: '#93a1a1',
      brightWhite: '#fdf6e3'
    }
  }
]

export function appTheme(id: string | undefined): AppTheme {
  return APP_THEMES.find((t) => t.id === id) ?? APP_THEMES[0]
}

/**
 * The palette a terminal should use: its own choice, else the app-wide one,
 * else whatever the app theme pairs with. Unknown ids fall through rather than
 * erroring, so a theme removed in a later version cannot leave a terminal blank.
 */
export function terminalTheme(
  perTerminal: string | null | undefined,
  appWide: string | undefined,
  appThemeId: string | undefined
): TerminalTheme {
  const find = (id: string | null | undefined): TerminalTheme | undefined =>
    id && id !== MATCH_APP ? TERMINAL_THEMES.find((t) => t.id === id) : undefined
  return (
    find(perTerminal) ??
    find(appWide) ??
    find(appTheme(appThemeId).terminal) ??
    TERMINAL_THEMES[0]
  )
}
