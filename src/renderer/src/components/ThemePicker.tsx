import {
  APP_THEMES,
  MATCH_APP,
  TERMINAL_THEMES,
  appTheme,
  type AppTheme,
  type TerminalTheme
} from '@shared/themes'
import { useStore } from '../state'

/** A miniature of the app in this theme: sidebar, a tab, a few lines of text. */
function AppSwatch({ theme }: { theme: AppTheme }): JSX.Element {
  const c = theme.colors
  return (
    <div className="theme-swatch" style={{ background: c.bg, borderColor: c.line }}>
      <div className="theme-swatch-side" style={{ background: c.bg1, borderColor: c.lineSoft }}>
        <span style={{ background: c.accent }} />
        <span style={{ background: c.textFaint }} />
        <span style={{ background: c.textFaint }} />
      </div>
      <div className="theme-swatch-main">
        <div className="theme-swatch-tab" style={{ background: c.bg2, borderColor: c.accent }} />
        <span style={{ background: c.text, width: '70%' }} />
        <span style={{ background: c.textDim, width: '52%' }} />
        <span style={{ background: c.textDim, width: '60%' }} />
      </div>
    </div>
  )
}

/** A miniature terminal: a prompt in the theme's colours and its eight ANSI hues. */
function TerminalSwatch({ theme }: { theme: TerminalTheme }): JSX.Element {
  const t = theme.colors
  const ansi = [t.red, t.green, t.yellow, t.blue, t.magenta, t.cyan, t.white, t.brightBlack]
  return (
    <div className="theme-swatch theme-swatch--term" style={{ background: t.background }}>
      <div className="theme-swatch-line">
        <b style={{ color: t.green }}>dev</b>
        <b style={{ color: t.blue }}>~/game</b>
        <b style={{ color: t.foreground }}>$ claude</b>
      </div>
      <div className="theme-swatch-line">
        <b style={{ color: t.yellow }}>warn</b>
        <b style={{ color: t.red }}>error</b>
        <b style={{ color: t.magenta }}>fn</b>
      </div>
      <div className="theme-swatch-ansi">
        {ansi.map((color, i) => (
          <span key={i} style={{ background: color }} />
        ))}
      </div>
    </div>
  )
}

function TerminalChoices({
  value,
  onPick,
  matchLabel,
  matchTheme
}: {
  value: string
  onPick: (id: string) => void
  matchLabel: string
  matchTheme: TerminalTheme
}): JSX.Element {
  return (
    <div className="theme-grid">
      <button
        className={`theme-card${value === MATCH_APP ? ' theme-card--on' : ''}`}
        onClick={() => onPick(MATCH_APP)}
      >
        <TerminalSwatch theme={matchTheme} />
        <span className="theme-card-name">{matchLabel}</span>
      </button>
      {TERMINAL_THEMES.map((t) => (
        <button
          key={t.id}
          className={`theme-card${value === t.id ? ' theme-card--on' : ''}`}
          onClick={() => onPick(t.id)}
        >
          <TerminalSwatch theme={t} />
          <span className="theme-card-name">{t.name}</span>
        </button>
      ))}
    </div>
  )
}

const byId = (id: string): TerminalTheme =>
  TERMINAL_THEMES.find((t) => t.id === id) ?? TERMINAL_THEMES[0]

/** Settings → Themes. */
export function ThemeSettings(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const app = appTheme(settings.appTheme)
  const paired = byId(app.terminal)

  return (
    <>
      <h3 className="section">App</h3>
      <div className="theme-grid">
        {APP_THEMES.map((t) => (
          <button
            key={t.id}
            className={`theme-card${app.id === t.id ? ' theme-card--on' : ''}`}
            onClick={() => update({ appTheme: t.id })}
          >
            <AppSwatch theme={t} />
            <span className="theme-card-name">
              {t.name}
              {!t.dark && <span className="theme-card-tag">light</span>}
            </span>
          </button>
        ))}
      </div>

      <h3 className="section">Terminals</h3>
      <p className="muted">
        The palette every terminal uses unless it has its own. A single terminal can be given a
        different one from its <b>Customise…</b> menu &mdash; handy for making a production shell
        impossible to mistake for a dev one.
      </p>
      <TerminalChoices
        value={settings.terminalTheme}
        onPick={(id) => update({ terminalTheme: id })}
        matchLabel={`Match the app (${paired.name})`}
        matchTheme={paired}
      />

      <h3 className="section">Claude</h3>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={settings.claudeUsesTerminalColors}
          onChange={(e) => update({ claudeUsesTerminalColors: e.target.checked })}
        />
        Colour Claude with the terminal palette
      </label>
      <p className="muted">
        Claude Code normally draws with its own fixed colours, so it looks the same in every
        theme. With this on, sessions start in its ANSI theme and pick up the palette above
        instead. Applies to sessions started from now on; your own <code>/config</code> theme
        is left alone.
      </p>
    </>
  )
}

/** The per-terminal choice, in a terminal's Customise dialog. */
export function TerminalThemeChoice({
  value,
  onPick
}: {
  value: string | null
  onPick: (id: string | null) => void
}): JSX.Element {
  const settings = useStore((s) => s.settings)
  const app = appTheme(settings.appTheme)
  const inherited =
    settings.terminalTheme && settings.terminalTheme !== MATCH_APP
      ? byId(settings.terminalTheme)
      : byId(app.terminal)

  return (
    <TerminalChoices
      value={value ?? MATCH_APP}
      onPick={(id) => onPick(id === MATCH_APP ? null : id)}
      matchLabel={`Same as Settings (${inherited.name})`}
      matchTheme={inherited}
    />
  )
}
