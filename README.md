# Deeproject

A Windows app for managing code projects and the Claude Code sessions running in
them. Projects are folders; each one can host any number of terminals, launched
with one click into `claude`, `claude --resume`,
`claude --dangerously-skip-permissions`, a plain shell, or anything else you
define. Terminals live as tabs inside the app and can be dragged into a split or
grid layout.

## Running it

```
npm install
npm run dev     # development, with hot reload
npm run build   # compile to out/
npm run app     # build, then run the compiled app
npm run dist    # build release/Deeproject-0.1.0-setup.exe
```

**Running it day to day without reinstalling.** Double-click `Deeproject.cmd` in
the repo root (there is a "Deeproject (dev)" shortcut on the Desktop pointing at
it). It runs the compiled bundle in `out/` using the Electron binary already in
`node_modules`, and builds first if `out/` is missing. To pick up changes just
run `npm run build` and restart the app — no installer, no reinstall. The
installer in `release/` is only needed if you want a Start Menu entry or want to
run it on another machine.

`npm run dev` and the installer both work without a C++ toolchain: the ConPTY
binding ships as a prebuilt N-API binary, so nothing is compiled locally.

## Using it

**Projects.** Hit `+` in the sidebar (or `Ctrl+Shift+N`) and pick a folder.
Hovering a project row reveals just two controls: `＋` starts a terminal with
your default preset, and `⋯` opens everything else — every launch preset, the
project tools, and customise/reveal/remove. Right-clicking the row opens the
same menu.

Expanding a project shows a labelled tool strip beneath it — **Files**, **Tasks**,
**Rojo** (click to start or stop, right-click for the log), **Studio** and
**Config** — so the per-project actions are readable rather than a row of
similar-looking icons. The Rojo pill turns green with its port while the server
runs, and red if it failed. Project settings are reachable three ways: the
**Config** pill, the ⚙ button on hover, and *Configure project…* in the ⋯ menu.

Terminals are indented under their project with a tree guide, in lighter and
smaller type than the project header, so the two never read as siblings. A
terminal that still has its default name shows what it runs (its preset, e.g.
"Claude — Resume") rather than repeating the project's name; rename one and your
title is used instead.

**Groups.** The 📁 button next to the filter box (or right-clicking empty space
in the sidebar) makes a new group — a folder in the sidebar for projects that
belong together. Drag a project onto a group to put it in, or right-click the
project and pick *Move to …*; *New group with this project…* does both at once.
Click a group to fold it away, drag one group onto another to reorder them, and
right-click a group to rename or delete it. Deleting a group never touches its
projects: they move back out to the top level. To take one project out, use
*Remove from group*, or drag it onto the strip that appears at the bottom while
dragging.

**Terminals.** Every launch opens a new tab. Tabs carry the preset's emoji and
accent colour plus a live status dot (green running, amber starting, red exited).
Right-click a tab to restart, stop, pause, customise, hide it while keeping the
terminal in the sidebar, or close it for good.

**Pausing** frees everything a terminal holds without losing the tab. *Stop* only
ends the child processes — the renderer still keeps that terminal's scrollback
and its WebGL context. Pause ends the process tree *and* disposes the xterm
instance, so a paused tab costs essentially nothing; its settings, colour and
place in the layout stay exactly where they were. Paused terminals stay paused
across restarts and are skipped by relaunch-on-startup. Resuming starts a fresh
session — with `claude --resume` that picks the conversation back up.

**Docking.** Drag any tab to an edge of another pane to split left / right / top /
bottom, or onto a tab strip to join that group. Drag the dividers to resize. The
four buttons at the top right tile everything at once — grid, columns, rows, or
stack — and the layout is saved and restored across restarts.

**Themes.** Settings → Themes recolours the whole app — sidebar, dock tabs,
dialogs, the code editor and the window's own title bar — from ten themes
(Midnight, Tokyo Night, Catppuccin Mocha, Dracula, Nord, Gruvbox, One Dark,
Rosé Pine, and two light ones). Terminals have their own palette, chosen
separately: by default each app theme brings its matching one, or pick any of
thirteen. A single terminal can override it from *Customise…*, which is a quick
way to make one shell impossible to mistake for the others.

**Appearance.** Each terminal has its own accent colour, emoji, background image
(with opacity and blur), and font size. Projects carry the same settings and pass
them to new terminals; "Apply look to existing terminals" pushes a change down to
the ones already open. Settings → Terminal → Default background applies an image to every
terminal that doesn't set its own.

**Ideas.** The 💡 button in the sidebar footer opens a scratchpad for game ideas:
a searchable list on one side, a title/body editor on the other. Ideas take tags,
can be pinned to the top, and can be linked to a project once you start building
one. Everything saves as you type, into the same `state.json` as the rest.

Ideas take images too — paste a screenshot straight into the body, drop files
onto the strip, or use ＋. Attachments are **copied** into
`%APPDATA%\deeproject\idea-images\<idea>\`, so a reference sketch doesn't turn
into a broken thumbnail when the original moves or the temp folder is cleared.
Removing one deletes the copy.

**Watch.** The ▶ button opens YouTube in a dockable tab — paste any link (watch,
share, playlist, `/shorts`, `/live`, with or without a timestamp) and it plays
beside your terminals. **Save** keeps a link in a sidebar list for later.

It loads youtube.com in a `<webview>` rather than the `/embed` player, because
the embed refuses to run from this app's `app://` origin — YouTube answers with
*Error 153*, and the only workarounds are forging a referrer or serving the whole
renderer over http. Loading the site is plain browsing, so it works, and search
and related videos come with it. The view has its own `persist:watch` session, so
signing in there stays out of the rest of the app. Nothing is downloaded; only
the URLs you save are stored.

**Dock an app.** The ⬚ button in the sidebar footer (or *Dock an application* in
the palette) lists every window open on this machine and pulls the one you pick
into a tab, beside your terminals. **Launch an app…** starts an executable and
docks whatever window it opens. The application keeps running in its own
process; closing the tab hands it back to the desktop rather than closing it.

This is window reparenting, not a screen capture: the app's own HWND is made a
child of Deeproject's window and moved to the panel's rectangle. Two things
follow from that, and neither can be engineered away:

- **A docked app covers Deeproject's own UI.** A native child window composites
  above everything Chromium paints, so modals, the command palette and quick
  open hide every embed for as long as they are on screen.
- **Some windows will not go.** Store apps (Settings, Calculator) run inside a
  shared `ApplicationFrameHost` window and are listed as *not dockable*. Apps
  with several top-level windows — Studio's dialogs, an editor's find window —
  only dock the main one; the rest stay loose on the desktop. Classic Win32
  apps behave best, which includes Roblox Studio.
- **A few apps refuse to stay.** Some toolkits keep their own record of the
  window hierarchy and undo the move from their side. Deeproject puts the window
  back a few times, and if it keeps happening says so in the panel and leaves the
  app on the desktop rather than flickering it in and out.

While a docked app's tab is the one in front, it shares Deeproject's keyboard and
mouse input. That is what lets it capture the pointer — dragging a selection past
the edge of the panel, dragging a slider, mouse-look — because Windows only grants
mouse capture to the foreground input queue, and a child window can never be the
foreground window on its own. The sharing is dropped as soon as the tab goes to
the back or Deeproject loses focus. A game that decides whether it has focus by
asking `GetForegroundWindow` rather than `GetFocus` is beyond this: the answer is
Deeproject's window, and while the game is hosted inside it, it cannot be the
game's.

Nothing is docked across a restart: a window handle only means anything while
that window exists, and Windows reissues handles, so the tabs are dropped on
load rather than pointed at whatever inherited the number.

**Docking a game.** Games want the pointer, so a docked one needs it handed over
deliberately: **Capture mouse** in the panel's bar gives the game the mouse and
the keyboard and fences the cursor to the panel, so mouse-look doesn't drag the
pointer onto the sidebar mid-turn. **`Ctrl+Alt+M` gives it back.**

That release is a system-wide hotkey rather than an in-app shortcut, because
while a game holds the pointer and the keyboard nothing Deeproject draws can be
clicked. The cursor is also freed automatically if you alt-tab away, if the
panel is hidden, if the tab is closed, or if the game exits. Only a clip that
Deeproject set is ever released — a game running *outside* the app keeps its
own, which is why the app never clears the confinement blindly on losing focus.

The panel keeps a thin bar above the game for that button. Everything else in
the panel would be painted over: the bar exists because it is the one strip the
docked window is never given.

Two limits are worth knowing. A game in **exclusive fullscreen** cannot be
docked at all — it owns the display mode, not a window; run it borderless or
windowed. And because a docked window is no longer top-level,
`GetForegroundWindow` returns Deeproject rather than the game, so a title that
pauses or drops audio "when it loses focus" may do so while docked. Nothing can
be done about that from the outside.

**Moving between computers.** The ⇄ button exports a bundle folder holding your
projects, terminals, dock layout, presets, settings and ideas with their images —
and, optionally, your Claude conversations. Copy it across (a cloud-synced folder
works well, since only what changed re-uploads) and import it on the other
machine.

If a project lives somewhere else over there, import shows every project with
where it expects to find it. It guesses first: the same path, then the same path
with the exporting machine's home folder swapped for yours, then a folder of the
same name beside a project it already located. Anything left over gets a
**Locate…** button. Relocating rewrites the project path, its terminals' working
directories, and any absolute Rojo or Roblox file paths.

Conversations need the same care: Claude Code keys its transcripts by the
project's absolute path, in `~/.claude/projects/<path-with-symbols-hyphenated>`.
Import re-encodes that folder name from the *new* path, so `claude --resume`
finds the history at its new home. Matching is case-insensitive on the way in and
out — Windows treats `c:\x` and `C:\x` as one folder but the encoding does not,
so a project once opened with a lower-case drive letter would otherwise be
silently skipped. Existing transcripts are never overwritten, and a full replace
backs up your current state to `state.before-import-<time>.json` first.

**Not transferred:** your Notion, Discord and Roblox tokens — they are encrypted
with your Windows account and unreadable elsewhere, so re-enter them. Terminal
scrollback isn't either; it only ever lives in memory. Claude Code's own
credentials are never touched.

**Presets.** Settings → Presets edits the launch list — label, emoji, command,
colour, and whether it is pinned to project rows. The built-in Claude presets can
be edited but not deleted.

**Code editor.** Click any file in the tree, or press `Ctrl+P` to fuzzy-find one.
Files open as Monaco editor tabs with syntax highlighting (Luau included),
`Ctrl+S` to save, a dirty marker on the tab, and Revert. Saving checks the file's
mtime first and asks before overwriting an edit made outside the app.

**Its project, from the terminal.** A strip under each terminal's tab carries
that project's tools — **Files**, **Tasks**, **Reports**, **Rojo** (click to
start or stop, right-click for its output) and **Studio** — plus 📎 at the far
end. Going back to the sidebar to start the Rojo server for the project you are
already typing in is a detour, and with a grid of terminals open the right
sidebar row is not always in view. The same actions are on a terminal row's
right-click menu.

**Resource monitor.** Each running terminal shows CPU, memory, process count and
uptime for its whole process tree, on a row of its own along the bottom, and
compactly in the sidebar. The row stays in the layout while the monitor is on
even when nothing is running, so starting a process doesn't resize the terminal
under it. Sampling interval is configurable in Settings → Sessions, or 0 to turn it off —
which also reclaims the row.

**Which terminal wants you.** Running several Claude sessions at once means most
of them are unattended most of the time, and the only way to notice one had
finished used to be clicking through the tabs. Deeproject watches for it: a
terminal that rings the bell — Claude does that when it stops to ask something —
or goes quiet after working, or exits, is marked in the sidebar with an amber bar
and a badge saying whether it is **asking**, **idle** or **done**. Hovering shows
its last few lines. A working terminal's dot pulses instead of sitting still.

Silence alone is not enough to go on, so it is corroborated: the terminal's
process tree must also be using no CPU, and a run gets fifteen seconds' grace
before quiet means anything — otherwise every shell would be flagged the moment
it printed its banner. With the resource monitor off there is nothing to
corroborate with, so it waits a few seconds longer instead.

The mark clears when you open that terminal, not on a timer, so a session that
finishes while you are in Studio is still flagged when you come back. If
Deeproject is not in front, its taskbar button flashes and — unless you turn it
off in Settings → Sessions — Windows shows a notification; clicking it opens that terminal.
Settings has the quiet threshold too, or 0 to switch the whole thing off.

**Closing the window doesn't stop the work.** Terminals are child processes of
Deeproject, so quitting genuinely ends every one of them — a session cannot
outlive the app. What it can outlive is the *window*: the close button puts
Deeproject in the notification area instead of quitting, sessions carry on, and
they still tell you when they finish. The tray icon shows how many are running
and gains an amber dot when one wants you; clicking it brings the window back,
as does launching Deeproject again. **Quit for real** from the tray icon's menu.

Two things follow from the window being hidden rather than open. A docked
application goes away with it and comes back when you restore — it is not
closed, just not on screen. And the first time the close button hides rather
than quits, Deeproject says so in a notification, because a window whose X no
longer quits is otherwise something you find out about in Task Manager. Turn
*keep running when the window is closed* off in Settings → Sessions and the close button
ends everything, as it did before.

**Rojo.** Each project has its own Rojo config — project file (auto-detected),
port (each new project gets the next free one), executable override, and optional
start-on-launch. The 🧩 button on a project row toggles the server, a green chip
shows the live port, and right-clicking the button opens the log panel.

**Roblox Studio.** The 🎮 button opens the project in Studio, either from a local
`.rbxl`/`.rbxlx` in the folder or from a place ID. Configure it under the
project's Roblox tab.

**Uploading assets to Roblox.** Add an Open Cloud API key in Settings → Roblox
and a creator (your user id, or a group id) in each project's Roblox tab, then
**Upload assets…** sends files straight to Roblox and hands back a copyable
`rbxassetid://…` for each. Images go up as Decals, audio as Audio, meshes as
Models; the accepted extensions come from Open Cloud's own list. Uploads are
created as an operation and polled until Roblox finishes moderating, so an id can
take a few seconds — audio in particular is often held for review.

Claude gets this too, as `upload_roblox_asset`, so it can build an image and put
it in-game in one step. The file must live inside the project folder: uploads are
public, owned by the configured account, and cannot be undone from the app.

If that project's place is already open in Studio, the existing window is brought
to the front instead of a second copy being opened. The process Deeproject
launched is remembered per project; after a restart it falls back to matching
Studio's window title against the cached experience name.

A cloud place needs a **universe ID** as well as a place ID — Studio's
`--task EditPlace` requires both, and without it you get *"We could not open the
place [0]"*. Deeproject resolves it from the place ID automatically via
`apis.roblox.com/universes/v1/places/{id}/universe` and caches the result. That
endpoint only answers for places it can reach: a private, unpublished or deleted
place returns nothing, and you'll need to paste the experience ID in by hand.

**Notion tasks.** Add an internal integration token in Settings → Integrations, then
paste a database or page link into a project's Tasks tab. The ✅ button opens a
board where you can add, rename, tick off, re-status and delete tasks; changes
are written straight back to Notion. Databases and plain pages with to-do blocks
both work.

A database board shows **every** status, select and multi-select column — Status,
Priority, Type, a platform tag, a version — as coloured pills using Notion's own
option colours, and each one is editable by clicking it. **Group by** buckets the
rows under any of those columns with collapsible headers, mirroring a grouped
Notion view. Search matches column values as well as titles, so typing `bug` or
`high` narrows the board. Wide panels lay this out as a table with a header row;
narrower ones stack the pills under each title so nothing truncates. Boards
larger than one API page are paged through up to 1000 rows.

**Discord bug reports.** If a project's bugs arrive as posts in a Discord forum
channel, add a bot token in Settings → Integrations and paste the forum's link into
the project's Reports tab. The 🐛 button then lists every post with its tags,
excerpt, author, reply count and age; you can search, filter by tag, hide closed
posts, retag or close a post in place, and open it in Discord. **→ Notion** turns
a report into a task on that project's board, carrying the tags into the title.

Click a report (or **Read**) to expand it in place: the full opening post with
its line breaks intact, any screenshots attached to it, and the replies
underneath — so you never have to leave the app to triage one. The body and
replies are fetched only when you expand, keeping the board load small.

Discord has no read-only API for guild content and a personal account token
violates their terms, so this needs a bot: create one at
discord.com/developers/applications, invite it to the server, and give it View
Channel + Read Message History (plus Manage Threads to retag or close posts).
Forum tags carry no colour through the API, only an emoji, so severity words
(`critical`, `major`, `minor`, `fixed`, `wont-fix` …) are coloured by meaning.

**Claude can read and edit both.** A terminal launched with a `claude` command in
a project with a linked board or forum is given MCP tools for them:

- Notion — `list_tasks`, `create_task`, `update_task`, `delete_task`
- Discord — `list_bug_reports`, `get_bug_report` (full text plus replies),
  `create_bug_report`, `reply_to_bug_report`, `update_bug_report` (retag by
  name, rename, close or reopen)
- `create_task_from_report` bridges the two
- Roblox — `upload_roblox_asset`, returning an `rbxassetid://` reference
- Replicate — `generate_image`, writing the image into the project folder

**It can draw.** With a Replicate token set, every session gets
`generate_image`: a prompt goes in, an image lands in the project folder, and
the path comes back. The point is the call after it — hand that path to
`upload_roblox_asset` and you have an `rbxassetid://`, so "I need a placeholder
icon for this" stops being a context switch and becomes two tool calls.

The model is set in Settings → Integrations and defaults to `openai/gpt-image-1.5`
— OpenAI's image model as Replicate hosts it, billed by Replicate like anything
else there, so the one token is all it needs.

A few models on Replicate are *proxied* rather than hosted: Replicate runs the
request and the other provider bills it, so they require a key of your own as
an input. `openai/gpt-image-1` sits right beside `1.5` and is one of them.
Whether a second key is needed is therefore read from the model's own input
schema rather than guessed from the owner in its name — pick a model that wants
one and the settings screen grows a field for it, and a generation without it
fails saying exactly that instead of returning a bare `422`. Keys are stored
with `safeStorage` like every other credential here, and none is ever handed to
the agent: it asks for an image, and the keys are attached on the way out.

**It can read Arma Reforger.** On a machine with the game or its mods, every
session gets six read-only tools over the game's own `.pak` archives — the
base game (found through Steam, whichever library it is in) and every mod under
`Documents\My Games\ArmaReforger\addons`:

- `arma_find_class` — where an Enforce script class is declared, and every
  `modded class` across all mods that overrides it
- `arma_search` — grep over scripts, configs and prefabs (or any text format),
  literal or regex, with context lines and a path filter
- `arma_read_file` — any text file by its game path; says which other sources
  carry the same path, which is how a mod replacing a file shows itself
- `arma_list_files`, `arma_extract` (into the project only), `arma_sources`

A source is always read whole. That matters: the base game is 15 archives and
all ~6,000 of its scripts are in the eighth, which a reader that stops at the
first archive never sees. Indexing the lot takes about a tenth of a second and
a search of every vanilla script well under one. Settings → Arma Reforger shows
what was found and lets you point it elsewhere.

 Both are off by
default and live under Settings → Agent tools. They are only ever given to
terminals you open yourself: the triage watcher and the radar run unattended
with permissions skipped, and never get either.

- *Browser* adds [Playwright MCP](https://github.com/microsoft/playwright-mcp)
  to each new session: navigate, click, type, fill forms, upload files, handle
  tabs and dialogs, and read pages through their accessibility tree. It drives
  your installed Chrome (Edge if there is no Chrome) in its own window, so you
  can watch, on a throwaway in-memory profile — signed out of everything, none
  of your logins reachable, and several sessions can browse at once without
  fighting over a profile. The version is pinned in `src/main/mcp.ts`; the first
  session fetches it through `npx`.
- *Desktop* adds `desktop_screenshot`, `desktop_click`, `desktop_move`,
  `desktop_type`, `desktop_key`, `desktop_scroll`, `desktop_windows` and
  `desktop_focus` — the real mouse and keyboard, through `SendInput`. Text goes
  in as Unicode, so it types what was asked for whatever the keyboard layout.
  This one needs a second switch: **Arm desktop control** in the same settings
  page. Until it is armed every call is refused, and arming is never saved, so
  restarting Deeproject disarms it. `desktop_focus` reports honestly whether the
  window really came to the front, because keys sent to a window that is not in
  front go to whatever is.

**It can fill in every field, not just the title.** `list_tasks` reports the
board's whole editable schema — each column with the options it allows — so
`create_task` and `update_task` can set Status, Priority, Type, Platform, a
version tag or anything else the board carries, in the same call that creates
the task. `body` becomes the page content, with markdown headings, bullets,
numbered steps and ``` code fences converted into real Notion blocks; on an
update, `append_body` adds to the end without touching what is already written.
A column name the board doesn't have is reported back rather than silently
dropped, so a task Claude thinks it prioritised really is prioritised.

The forum side works the same way: `list_bug_reports` reports the forum's
available tags, and `create_bug_report` opens a properly tagged thread with a
real write-up in it. `update_bug_report` prefers `add_tags`/`remove_tags` over
restating the whole set, so tagging something `fixed` cannot quietly drop the
`critical` that was already on it. Tag names are resolved against the forum and
an unrecognised one fails the whole call, rather than applying the half that
matched.

**Triage, standing.** A project can watch its own forum. When a report appears,
Deeproject runs one non-interactive Claude in that project's folder with these
tools attached: it reads the report in full, searches the code for what would
actually produce the described behaviour, and files a task carrying a diagnosis,
the files and lines it found, a repro and a suggested change — with Status,
Priority and Type set from the board's own options. A notification says there is
something to read. A player's report is usually one vague sentence, and the hour
between that and something actionable is the same shape every time; it is also
the work that piles up while you are shipping. Turn it on per project under
*Configure project → Triage*, where the prompt is editable, because the prompt
is the behaviour.

Three things keep it from being a liability. **Draft mode is the default**: the
run is served a tool set with the Discord write tools removed, and refused if it
calls them anyway, so it can read the forum and write to the board and nothing
else. Filing a task is something you review before anyone else sees it; replying
to the person who reported the bug is not, and is not something to hand to a
timer. **A report is claimed before its run starts**, so a crash cannot come
back and file the same task forty times. And **turning it on adopts what is
already there** rather than triaging the whole back catalogue at once — only
what arrives afterwards is new. There is a *Triage* button on each report too,
for running one by hand.

The command it runs is yours to set, and defaults to
`claude -p --dangerously-skip-permissions`: non-interactive, because a run that
stops to ask for approval while nobody is watching has done nothing, and free to
read the repo. It can also edit files in that folder, so point it at a project
whose history you can read.

So you can ask it to read the critical bugs, dig into one, fix it, tick the task
off and tag the report `fixed` without leaving the terminal — or hand it a bug
you just hit and have it filed, classified and cross-referenced on the board.
Nothing is added to your repo: the app serves the tools over loopback HTTP and
passes Claude a generated `--mcp-config` file from its own data folder.

**Game Dev Radar.** The 📡 button in the sidebar footer opens a daily read of the
game-development subreddits. Once a day it collects everything posted in the last
thirty-six hours, ranks it by how fast it is moving rather than how large it has
grown, collapses the same story told in three places, and hands the survivors to
a non-interactive Claude to decide what is actually worth your time.

The distinction it exists for is that **popular is not the same as useful**. A
screenshot with four thousand upvotes teaches nothing; a changelog with nine
upvotes and no comments can be the most detailed explanation of a mechanic on
the page. The arithmetic half handles what is mechanical — rate for age,
comments weighted four times upvotes because a comment is a conversation and an
upvote is only agreement, near-duplicate titles merged. The reading half handles
the judgement, and is affordable precisely because the first half cut a thousand
posts down to a hundred.

What it looks for is a setting, not a constant, and the default aims it at
**mechanics, systems and ideas worth borrowing** — deliberately ignoring funding,
marketing, wishlists and industry talk, which is where a general brief drifts.
Rewrite it under Settings → Radar if you want it pointed elsewhere.

Every entry links to its post. A trend cites the posts it was drawn from, and
only urls that were really in the input survive, so a citation cannot point at
something invented. Upvote and comment counts come from the fetched post rather
than the model for the same reason. **Show everything it read** lists all hundred
candidates, because what was left out is as much a judgement as what was kept.
**Keep as idea** sends anything straight to the Ideas panel.

Reddit no longer serves its JSON to anonymous clients — every endpoint answers
403, and the RSS feeds that still work carry no scores — so this needs a free
Reddit script app of your own. The panel walks you through it the first time.

**Team.** Work on the same projects with someone else. The Team tab in the
sidebar joins you to a team with an invite code; after that, right-click a
project and choose *Share with team…*. For shared projects each of you sees, on
the sidebar row and above the terminal:

- who has it open, whether a prompt is running, and the last prompt they sent;
- whether their Rojo is running and whether Studio is attached to it. Studio
  lets one person sync a place at a time, so **Disconnect** stops their server
  from your PC. They get a notification, and can turn this off under
  Settings → Team. A server started by typing `rojo serve` counts too. Their
  Deeproject has to be running for this to work;
- their Claude chats. Open one in the Team tab to read it, even while its owner
  is offline, or press *Continue in Claude* to resume a copy with everything said
  so far.

Copies are matched by git remote, then Roblox universe, then folder name; a team
key in the project's Team tab settles anything else. Nothing is sent for a project
that is not shared. A shared one sends its chats from the last 30 days (at most
20) in full, with recognisable API keys blanked out.

A team needs a *relay*, the small server in `relay/`:

```
cd relay
echo RELAY_CREATE_KEY=<a long random string> > .env
docker compose up -d --build     # listens on 127.0.0.1:8790
```

Put it behind HTTPS with whatever the server already uses (for Caddy:
`relay.example.com { reverse_proxy 127.0.0.1:8790 }`). The access key is only
needed to create a team. Everything is encrypted with a key that exists only in
the invite code, so the relay cannot read any of it, and anyone holding the code
can read all of it: send it privately. There is no way to remove one member; make
a new team instead.

**Dictation.** Press 🎙 above a terminal or `Ctrl+Shift+M`, talk, press it again,
and the words are typed at the prompt for you to check. `Esc` discards the
recording. It runs the same Parakeet model as [Handy](https://handy.computer) on
this PC: Handy's copy is used if it is installed, otherwise Settings → Dictation
downloads it (670 MB). No audio leaves the machine.

**Game stats.** Terminals of a project linked to a Roblox game show its players,
visits and likes. Average session, daily players, day-1 retention and revenue come
from Roblox's analytics API and need an Open Cloud key with the
`universe.analytics:read` scope (Settings → Roblox). Without one, the last numbers
Game Hunter recorded are shown with their date.

**Game Hunter.** The Hunter tab runs the program in `game-hunter/`, which finds
growing Roblox and Steam games and tracks your own. It needs Python 3.10 or newer
and sets up an environment of its own the first time. If you already use the
standalone version, close it and the tab offers to copy its history over; while
that one is running, the tab shows it instead. Its settings, databases and
`profile.json` (whose games count as yours) live in
`%APPDATA%\deeproject\game-hunter`, never in this repository.

### Studio policy

Settings → Agent tools holds a *studio policy*: standing instructions that every
Claude session started from Deeproject works under. It reaches new and resumed
chats, chats that have been compacted, subagents, the triage watcher, the radar,
and `claude` typed by hand at a Command Prompt, PowerShell or Git Bash tab. WSL
tabs are not covered. The text is kept in `studio-policy.md` in the app's data
folder, not in this repository.

It is loaded as a small session plugin (`src/main/studioPolicy.ts`) because
Claude replays the recorded system prompt when a chat is resumed, so an appended
prompt would never reach a chat that began without it. `npm run test:policy`
checks how it is put on each command.

### Creative questions

When a Claude session has a creative decision for you, it asks with a form at the
top of that project's session instead of in the chat. Write or dictate an answer;
Claude's own ideas can be opened once you have written something. The answers go
back to the chat that asked: at once if Claude is waiting, as soon as it finishes
if it is working, or with your next message if the chat was closed or you have a
half-written prompt. *Later* puts the form away, and the sidebar shows which
projects have questions waiting.

*Decisions* above each terminal lists what you have decided. Claude reads the
same history at the start of a chat. It is kept in the app's data folder
(`creative/`, one file per project) and travels with Transfer; nothing is written
into the project. `npm run test:creative` covers how answers are delivered.

## Keyboard

| | |
|---|---|
| `Ctrl+Shift+P` | command palette |
| `Ctrl+P` | quick-open a file (outside a terminal) |
| `Ctrl+S` | save the focused editor |
| `Ctrl+Shift+T` | new terminal in the current project |
| `Ctrl+Shift+W` | close active terminal |
| `Ctrl+Shift+R` | restart active terminal |
| `Ctrl+Shift+F` | find in terminal |
| `Ctrl+Shift+M` | start / stop dictation |
| `Ctrl+Shift+B` | toggle sidebar |
| `Ctrl+Shift+N` | add project folder |
| `Ctrl+,` | settings |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | next / previous tab |
| `Alt+1` … `Alt+9` | jump to tab N |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | copy / paste |
| `Ctrl+Alt+M` | release a docked game's mouse (system-wide) |

`Ctrl+C` copies when text is selected and sends an interrupt otherwise, so it
behaves the way it does in Windows Terminal.

**Attaching a file to a terminal.** The 📎 button in the terminal's top right
opens a file picker in that terminal's own folder and types what you choose at
the cursor — several files at once if you pick several. Dragging files onto a
terminal does the same, and `Ctrl+V` with a screenshot on the clipboard
(`Win+Shift+S`, or `PrtSc`) writes the image to `%APPDATA%\deeproject\pastes\`
and types that path.

All three type a path rather than sending the file: a PTY carries bytes, not
attachments, and every CLI that takes a file takes a path to one. Paths
containing spaces are quoted automatically, and nothing is submitted — the path
lands at the cursor for you to finish the sentence around. Pastes older than a
week are cleaned up on the next paste.

## How it works

```
src/main       Electron main: window, PTY manager, JSON store, IPC
src/preload    contextBridge API exposed to the renderer as window.api
src/renderer   React UI: sidebar, dockview layout, xterm.js terminals
src/shared     types and defaults used by both sides
```

Terminals are real ConPTY sessions spawned by `@lydell/node-pty` in the main
process and rendered by xterm.js. A few details worth knowing:

- **Terminals run cmd.exe.** Claude Code's TUI misbehaves under PowerShell, so
  cmd is the default shell and every session starts with `chcp 65001` — without
  UTF-8 the box drawing and emoji in Claude's interface come out as mojibake.
  PowerShell, Git Bash and WSL are still selectable per terminal.
- **Commands keep the shell alive.** A preset runs via `cmd /K`, so when Claude
  exits you drop to a normal prompt in the same tab instead of losing it.
- **cmd gets a raw command line, not an argv array.** node-pty escapes quotes
  inside an array as `\"` — the C runtime's convention, which cmd.exe does not
  understand. It splits such an argument at the first space, which mangles any
  quoted path containing one. Passing a pre-built command line keeps the quotes
  intact; cmd's documented `/K` rule then strips exactly the outer pair.
- **Output survives the UI.** The main process keeps a 512 KB ring buffer per
  session. Dragging a tab across the dock, or a renderer reload, replays it. Each
  run carries a token and a stream position so a restart can never mix output
  from the previous run into the new one.
- **Backgrounds switch renderer.** Terminals without an image use the WebGL
  renderer; adding an image switches that terminal to the DOM renderer, which is
  the one that composites correctly over a transparent background.
- **Session markers are stripped.** If you launch Deeproject from inside a Claude
  Code session, `CLAUDECODE` / `CLAUDE_CODE_CHILD_SESSION` and friends are removed
  from the child environment so every tab starts as a fresh top-level session
  rather than a nested one.
- **The renderer is served over `app://`, not `file://`.** Monaco's language
  workers refuse to start from an opaque origin, so the built bundle is served
  through a custom protocol with a real origin and a strict CSP.
- **Studio is launched by executable, not by protocol.** The `roblox-studio:`
  URL scheme is undocumented and drops arguments; the supported entry point is
  `RobloxStudioBeta.exe --task EditPlace --placeId .. --universeId ..`. Roblox
  installs each build into its own version folder, so the newest
  `%LOCALAPPDATA%\Roblox\Versions\*\RobloxStudioBeta.exe` is the one to run. The
  protocol URL is kept only as a fallback when no install is found.
- **The PTY pid arrives late.** On Windows `IPty.pid` is `0` until ConPTY's data
  pipe is ready, so it is polled after spawn and the status re-announced once it
  lands. Reading it eagerly hands out `0`, and walking a process tree from pid 0
  measures the System Idle tree — which is how an 8 MB shell can appear to be
  using a gigabyte.
- **Resource stats reject impostor processes.** Windows recycles pids, and a
  process whose parent has exited keeps pointing at that dead pid — so once the
  pid is reused, an unrelated process looks like a child. The tree walk requires
  a child to be no older than its parent. Without that, an idle 9 MB shell gets
  credited with hundreds of megabytes of someone else's process tree (on this
  machine `Registry` and `Secure System` both claim `System` as a parent despite
  predating it).
- **A docked app is released before the window closes.** Windows destroys child
  windows along with their parent, so anything still reparented into Deeproject
  would be destroyed with it — quitting the app would close the user's Studio.
  Everything is therefore detached in the window's own `close` handler, which
  runs while the window still exists; `before-quit` is too late.
- **Reparenting is done with koffi rather than a compiled addon.** It ships
  prebuilt N-API binaries, so the user32 calls cost nothing at install time and
  `npm install` still needs no C++ toolchain.
- **Sampling is one process, not one per poll.** A single long-lived PowerShell
  emits a JSON snapshot on an interval; the main process diffs consecutive
  snapshots to derive CPU, since Windows only exposes cumulative tick counters.
  It only runs while at least one terminal is alive.

State lives in `%APPDATA%\deeproject\` — `state.json` for projects, terminals,
presets and settings; `layout.json` for the dock arrangement; `window.json` for
size and position (kept separate because the main process owns it and the
renderer owns the other two). Structural edits save immediately; only continuous
input like dragging a slider is debounced. Everything is flushed on window close,
on unload, and every 15 seconds. The Notion token is stored separately in
`notion-token.bin`, encrypted with your Windows account key via `safeStorage`.

## Dev scripts

```
node scripts/pty-smoke.cjs                              # ConPTY binding loads
node scripts/embed-smoke.cjs                            # list dockable windows
node scripts/embed-attach-test.cjs <pid> "<title>"      # dock/capture/detach round trip
node scripts/embed-escape-test.cjs <pid>                # an app that undocks itself is put back
node scripts/attention-test.cjs                         # when a terminal counts as wanting you
npm run test:team                                       # relay, encryption, chat sharing, matching
node scripts/voice-test.cjs <file.wav> [model folder]    # transcribe a 16 kHz mono recording
cd game-hunter && GAME_HUNTER_HOME=<copy of tests/home> python -m unittest discover -s tests
REPLICATE_KEY=... node_modules/electron/dist/electron.exe scripts/replicate-test.cjs
                                                        # really generates an image, checks the file
node_modules/electron/dist/electron.exe scripts/triage-test.cjs --user-data-dir=<dir>
                                                        # draft mode really withholds the Discord tools
node_modules/electron/dist/electron.exe scripts/arma-test.cjs --user-data-dir=<dir>
                                                        # the Arma tools against the real game and mods
node_modules/electron/dist/electron.exe scripts/agent-tools-test.cjs --user-data-dir=<dir>
                                                        # tool grants, Playwright from the real config,
                                                        # and typing into a window the test owns
powershell -File scripts/background-close-test.ps1 -ProfileDir <dir>
                                                        # closing the window keeps terminals alive
powershell -File scripts/embed-geometry-watch.ps1 -TitleMatch "<title>"
                                                        # is a docked window mis-sized, or fighting us
node_modules/electron/dist/electron.exe scripts/embed-input-test.cjs
                                                        # a docked window really owns the mouse
node_modules/electron/dist/electron.exe scripts/integration-write-test.cjs
                                                        # what Notion and Discord actually receive
node scripts/seed-test-profile.cjs <dir>                # profile with a 2x2 terminal grid
node scripts/seed-feature-profile.cjs <dir> <project>   # editor + files + rojo layout
powershell -File scripts/screenshot.ps1 -ProcId <pid>   # capture a window to PNG
powershell -File scripts/crop.ps1 -In a.png -Out b.png -X .. -Y .. -Scale 2
powershell -File scripts/tree-check.ps1 -Root <pid>     # process tree, with/without guard
node scripts/check-claude-encoding.cjs                 # transcript folder naming still matches
```

`check-claude-encoding.cjs` is worth re-running if transfers ever stop carrying
history: it encodes each real project path and checks the transcript folder is
where the importer will look.

`screenshot.ps1` uses `PrintWindow`, so it captures the target window even when
it is behind another one. Pass `-ScreenCopy` to fall back to copying the screen
region (which captures whatever is on top instead).

Set `DEEPROJECT_NOTION_FIXTURE=1` or `DEEPROJECT_DISCORD_FIXTURE=1` to make those
panels serve a canned board instead of calling the real API, so their layout can
be worked on without a token or a live workspace. `seed-feature-profile.cjs
--fake-notion` writes matching dummy tokens so the panels get past their
"connect first" screens.

Run a second instance against a throwaway profile without disturbing a live one:

```
node_modules\electron\dist\electron.exe . --user-data-dir=<dir>
```
