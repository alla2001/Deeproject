import { appTheme, type AppTheme } from '@shared/themes'

/** CSS custom property for each app-theme colour. */
const VARS: Record<keyof AppTheme['colors'], string> = {
  bg: '--bg',
  bg1: '--bg-1',
  bg2: '--bg-2',
  bg3: '--bg-3',
  line: '--line',
  lineSoft: '--line-soft',
  text: '--text',
  textDim: '--text-dim',
  textFaint: '--text-faint',
  accent: '--accent',
  onAccent: '--on-accent',
  ok: '--ok',
  warn: '--warn',
  bad: '--bad'
}

/**
 * Re-colour the whole UI. Everything in the stylesheet reads these variables,
 * so setting them on the root is the entire change; the window frame Windows
 * draws around the page is told separately.
 */
export function applyAppTheme(id: string): AppTheme {
  const theme = appTheme(id)
  const root = document.documentElement
  for (const [key, cssVar] of Object.entries(VARS) as [keyof AppTheme['colors'], string][]) {
    root.style.setProperty(cssVar, theme.colors[key])
  }
  root.style.colorScheme = theme.dark ? 'dark' : 'light'
  root.dataset.theme = theme.id
  window.api.chrome.set(theme.colors.bg, theme.colors.textDim)
  return theme
}
