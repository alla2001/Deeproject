import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { app } from 'electron'
import { loadState } from './store'
import type { NotionTaskPatch } from '@shared/types'
import { createTask, deleteTask, hasNotionToken, listTasks, updateTask } from './notion'
import {
  amendPostTags,
  createPost,
  getPost,
  hasDiscordToken,
  listPosts,
  replyToPost,
  setPostArchived,
  setPostTagsByName,
  setPostTitle
} from './discord'
import { hasRobloxApiKey, uploadAsset } from './robloxAssets'
import { generateImage, hasReplicateKey } from './replicate'
import { isInside } from './files'
import { armaAvailable, armaStatus, extract, findClass, listFiles, readFile, search } from './arma'
import { creative, describeDecisions } from './creative'
import { callWorkbenchTool, WORKBENCH_TOOL_NAMES, WORKBENCH_TOOLS } from './workbench'
import {
  desktopClick,
  desktopFocus,
  desktopKey,
  desktopMove,
  desktopScroll,
  desktopShot,
  desktopType,
  desktopWindows,
  screenSize
} from './desktop'

/**
 * A tiny MCP server so a Claude session running in one of our terminals can
 * read and edit the Notion tasks linked to that terminal's project.
 *
 * It lives in the main process rather than a spawned stdio script for two
 * reasons: the Notion logic (and the OS-encrypted token) already lives here, and
 * nothing has to hand the token to a child process through the environment.
 * Claude reaches it over loopback HTTP with a per-run bearer token.
 */

const PROTOCOL_VERSION = '2025-06-18'
const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', PROTOCOL_VERSION])

interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

const TOOLS = [
  {
    name: 'ask_creative_questions',
    description:
      "Put creative questions to the developer. They appear as a form inside this project's session in Deeproject, and the answers come back into this chat by themselves. Use it for every creative decision that is the developer's to make, in place of asking in your reply, AskUserQuestion, or a file. Finish the work that does not depend on the answers first, then ask everything in one call. It returns at once: do not wait or poll, and end your turn when nothing independent is left. A subagent should report its questions to the lead agent instead.",
    inputSchema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          minItems: 1,
          description: 'Most important first.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'What is being decided, in a few words.' },
              question: {
                type: 'string',
                description:
                  'An open question built on a concrete moment in the game, inviting their own idea. Do not hint at your preference here.'
              },
              why: { type: 'string', description: 'Why it matters, in a sentence or two.' },
              evidence: { type: 'string', description: 'What exists or is known: builds, numbers, limits.' },
              blocks: { type: 'string', description: 'The work that waits on this answer.' },
              images: {
                type: 'array',
                items: { type: 'string' },
                description: 'Absolute paths of screenshots or mock-ups to show with it.'
              },
              ideas: {
                type: 'array',
                items: { type: 'string' },
                description: 'Alternatives you see. Shown only after they have written something of their own.'
              },
              recommendation: {
                type: 'string',
                description: 'What you would do and why. Kept back in the same way.'
              }
            },
            required: ['title', 'question']
          }
        }
      },
      required: ['questions']
    }
  },
  {
    name: 'list_creative_decisions',
    description:
      "This project's creative decision history: what the developer decided, why, and what is still open. Read it before work that touches the game's design, and do not ask again about anything settled.",
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'record_creative_decision',
    description:
      "Record a creative decision the developer made in conversation, or add to one on record by passing its id: their reasoning, a changed mind, how it turned out. Only what the developer decided, never your own choice. Answers to ask_creative_questions are recorded already. This replaces any creative decisions file: do not write one in the project. Technical notes are not affected.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'An existing decision to add to or change.' },
        title: { type: 'string' },
        decision: { type: 'string', description: "The decision, in the developer's words where possible." },
        reasoning: { type: 'string' },
        player_experience: { type: 'string', description: 'The motivation and experience intended for the player.' },
        alternatives: { type: 'string' },
        expected: { type: 'string', description: 'What they expect to happen.' },
        result: { type: 'string', description: 'What did happen, once known.' },
        why_changed: { type: 'string', description: 'When this replaces an earlier decision.' }
      }
    }
  },
  {
    name: 'list_tasks',
    description:
      "List the tasks on this project's linked Notion board. Returns each task's id, title, done flag and status.",
    inputSchema: {
      type: 'object',
      properties: {
        include_done: {
          type: 'boolean',
          description: 'Include completed tasks. Defaults to true.'
        },
        query: {
          type: 'string',
          description: 'Optional case-insensitive filter on the title or status.'
        }
      }
    }
  },
  {
    name: 'create_task',
    description:
      "Add a task to this project's Notion board, filled in properly. Call list_tasks first to see the board's `fields` — every column it lists can be set here through `values`, and `body` becomes the page content. Prefer creating a task complete over creating a bare title and correcting it afterwards.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The task title.' },
        body: {
          type: 'string',
          description:
            'Page content for the task: repro steps, context, acceptance criteria. Markdown headings, bullets, numbered lists and ``` code fences are converted to real Notion blocks.'
        },
        status: {
          type: 'string',
          description: "One of the board's statusOptions, e.g. \"Not started\"."
        },
        done: { type: 'boolean', description: 'Mark it complete immediately. Rarely wanted.' },
        values: {
          type: 'object',
          description:
            'Any other column from the board\'s `fields`, by name: {"Priority": "High", "Platform": ["PC", "Mobile"]}. Single-valued columns take a string, multi-select columns take an array. Values must be options that already exist on the board.',
          additionalProperties: {
            oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }]
          }
        }
      },
      required: ['title']
    }
  },
  {
    name: 'update_task',
    description:
      'Update a task. Pass the id from list_tasks plus anything you want to change. `values` sets any column on the board; `append_body` adds notes to the end of the task page without touching what is already written there.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task id from list_tasks.' },
        title: { type: 'string' },
        done: { type: 'boolean' },
        status: {
          type: 'string',
          description: 'Status name; only valid when the board is a database with a status property.'
        },
        values: {
          type: 'object',
          description:
            'Columns to set, by name, as in create_task. Pass an empty array to clear a column.',
          additionalProperties: {
            oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }]
          }
        },
        append_body: {
          type: 'string',
          description:
            'Text appended to the end of the task page as new blocks — a findings note, a link to the commit that fixed it. Never overwrites existing content.'
        }
      },
      required: ['id']
    }
  },
  {
    name: 'delete_task',
    description: 'Delete (archive) a task from the board.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id']
    }
  },
  {
    name: 'list_bug_reports',
    description:
      "List bug reports from this project's linked Discord forum. Returns each report's id, title, tags, a short excerpt and reply count. Use get_bug_report for the full text.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Filter on title, body or tag.' },
        tag: { type: 'string', description: 'Only reports carrying this tag, e.g. "critical".' },
        include_closed: {
          type: 'boolean',
          description: 'Include archived/closed reports. Defaults to false.'
        }
      }
    }
  },
  {
    name: 'get_bug_report',
    description:
      'Read one bug report in full: the opening post, any attachment URLs, and the replies under it.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Report id from list_bug_reports.' },
        reply_limit: { type: 'number', description: 'How many replies to include. Defaults to 30.' }
      },
      required: ['id']
    }
  },
  {
    name: 'create_bug_report',
    description:
      "Open a new report in this project's Discord forum — a bug you found, or one a user described that is not filed yet. Call list_bug_reports first for `availableTags`; only tags that already exist on the forum can be applied. Write the body as a real report: what happens, what should happen, how to reproduce it, and where you saw it.",
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'One line naming the symptom. Truncated at 100 characters by Discord.'
        },
        body: {
          type: 'string',
          description:
            'The report itself, up to 2000 characters. Discord renders markdown, so headings, bullets and ``` code fences all work.'
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Tags to apply, by name, from availableTags.'
        }
      },
      required: ['title', 'body']
    }
  },
  {
    name: 'reply_to_bug_report',
    description:
      'Post a reply on a bug report — asking the reporter for a repro, or recording what you found and fixed. Up to 2000 characters, markdown allowed.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Report id from list_bug_reports.' },
        body: { type: 'string' }
      },
      required: ['id', 'body']
    }
  },
  {
    name: 'update_bug_report',
    description:
      'Retag, rename or close a bug report — for example tagging it "fixed" once you have shipped the fix. Prefer add_tags/remove_tags, which leave the other tags alone; `tags` replaces the whole set and will drop any you do not restate.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string', description: 'Rename the report.' },
        add_tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Tags to apply on top of the ones already there, by name.'
        },
        remove_tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Tags to take off, by name.'
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Full replacement tag list, by name. Overrides add_tags/remove_tags.'
        },
        closed: { type: 'boolean', description: 'Archive (close) or reopen the post.' }
      },
      required: ['id']
    }
  },
  {
    name: 'upload_roblox_asset',
    description:
      "Upload a file from this project's folder to Roblox as an asset and return its asset id, ready to use as rbxassetid://<id>. Images become Decals, audio becomes Audio, meshes become Models. Uploads are moderated by Roblox, so an id can take a few seconds.",
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'File to upload, relative to the project folder or absolute inside it.'
        },
        name: { type: 'string', description: 'Display name. Defaults to the file name.' },
        description: { type: 'string' },
        asset_type: {
          type: 'string',
          description:
            'Override the detected type (Decal, Audio, Model, Video, Animation). Rarely needed.'
        }
      },
      required: ['path']
    }
  },
  {
    name: 'generate_image',
    description:
      "Generate an image from a text prompt and save it into this project's folder, returning the paths written. Uses OpenAI's image model through Replicate by default. Pair it with upload_roblox_asset to go from a description to an rbxassetid:// in two calls — a placeholder icon, a texture, a thumbnail. Say what the image is for, not just what is in it: \"a 512x512 flat-shaded icon of a mop on a transparent background, game UI style\" gets you something usable, \"a mop\" does not.",
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to draw, and what it is for.' },
        path: {
          type: 'string',
          description:
            'Folder to write into, relative to the project. Defaults to "generated". Must stay inside the project.'
        },
        name: {
          type: 'string',
          description: 'Base file name without extension. Defaults to a slug of the prompt.'
        },
        model: {
          type: 'string',
          description:
            'Replicate model as owner/name. Defaults to the one set in Deeproject. Only change this if asked to.'
        },
        options: {
          type: 'object',
          description:
            'Extra model inputs, passed through untouched — for example {"aspect_ratio": "1:1", "quality": "high", "background": "transparent"}. Valid keys depend on the model.',
          additionalProperties: true
        }
      },
      required: ['prompt']
    }
  },
  {
    name: 'arma_sources',
    description:
      "Arma Reforger data on this machine: the base game ('vanilla') and every installed mod, read straight from their .pak archives. Call this first to see what exists. The other arma_ tools take one of these names as `source`; a partial mod name is enough.",
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'arma_find_class',
    description:
      "Where an Enforce script class is declared, and every `modded class` that overrides it — across the base game and all mods. Use this before writing or modding a class: it answers what the class is, which file defines it, and whether another mod already overrides it, which a text search cannot tell you cleanly.",
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exact class name, e.g. SCR_CharacterControllerComponent.' },
        source: { type: 'string', description: 'vanilla, mods, a mod folder name (partial is fine), or omit for everything.' }
      },
      required: ['name']
    }
  },
  {
    name: 'arma_search',
    description:
      "Search inside the game's and mods' files, grep-style. Case-insensitive; literal unless regex is true. By default searches scripts (.c), configs (.conf) and prefabs (.et) — pass exts to change that, or [\"*\"] for every text format. Narrow with path_filter (e.g. \"scripts/Game/Character\") when you know the area; the base game alone is about 6,000 scripts.",
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
        regex: { type: 'boolean' },
        source: { type: 'string', description: 'vanilla, mods, a mod folder name (partial is fine), or omit for everything.' },
        exts: { type: 'array', items: { type: 'string' }, description: 'e.g. [".c"] or [".et", ".conf"].' },
        path_filter: { type: 'string', description: 'Only files whose path contains this.' },
        context: { type: 'number', description: 'Lines of context either side, up to 10. Default 0.' },
        max_results: { type: 'number', description: 'Default 100, up to 1000.' }
      },
      required: ['pattern']
    }
  },
  {
    name: 'arma_read_file',
    description:
      "Read a text file from the game or a mod — a script, prefab, config, layout. Paths are as the game references them, e.g. scripts/Game/Character/SCR_CharacterControllerComponent.c; a trailing part of the path is enough if it is unique. Without a source, the base game is checked first and the reply lists every other source with the same path, which is how you spot a mod replacing a file. Long files come back 2000 lines at a time; use from_line/to_line for the rest.",
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        source: { type: 'string', description: 'vanilla, mods, a mod folder name (partial is fine), or omit for everything.' },
        from_line: { type: 'number' },
        to_line: { type: 'number' }
      },
      required: ['path']
    }
  },
  {
    name: 'arma_list_files',
    description: 'List files in the game or a mod whose path contains filter — for finding what exists in an area, e.g. filter "Prefabs/Weapons/Rifles".',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string' },
        source: { type: 'string', description: 'vanilla, mods, a mod folder name (partial is fine), or omit for everything.' },
        limit: { type: 'number', description: 'Default 500.' }
      },
      required: ['filter']
    }
  },
  {
    name: 'arma_extract',
    description:
      "Copy files out of one source into this project, keeping their paths — for binary assets (models, textures) or a batch of files to work on locally. Reading text does not need this; use arma_read_file.",
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'One source: vanilla or a mod name.' },
        filter: { type: 'string', description: 'Files whose path contains this.' },
        into: { type: 'string', description: 'Folder inside the project. Default "arma-extracted".' }
      },
      required: ['source', 'filter']
    }
  },
  {
    name: 'desktop_screenshot',
    description:
      "A picture of the whole screen, with its pixel size. Take one before clicking anything: coordinates are in screen pixels and this is how you find out where things actually are.",
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'desktop_click',
    description:
      "Click at a point on screen. Take a desktop_screenshot first and read the coordinates off it — clicking a remembered position is how these go wrong.",
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        button: { type: 'string', description: 'left, right or middle. Defaults to left.' },
        double: { type: 'boolean' }
      },
      required: ['x', 'y']
    }
  },
  {
    name: 'desktop_move',
    description: 'Move the pointer without clicking, to hover something.',
    inputSchema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] }
  },
  {
    name: 'desktop_type',
    description:
      "Type text into whatever has keyboard focus. Sent as literal characters, so it does not depend on the keyboard layout. Click the field first.",
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
  },
  {
    name: 'desktop_key',
    description:
      'Press a key or a chord: "enter", "tab", "escape", "ctrl+s", "alt+tab", "ctrl+shift+n". For literal text use desktop_type instead.',
    inputSchema: { type: 'object', properties: { keys: { type: 'string' } }, required: ['keys'] }
  },
  {
    name: 'desktop_scroll',
    description: 'Scroll the window under the pointer. Positive is up, negative is down, in notches.',
    inputSchema: { type: 'object', properties: { amount: { type: 'number' } }, required: ['amount'] }
  },
  {
    name: 'desktop_windows',
    description: "Every visible window, with its handle, title, program, and which one currently holds the keyboard. Use it to find the app you mean before focusing it, and to confirm afterwards that focus actually moved.",
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'desktop_focus',
    description: 'Bring a window to the front by the handle from desktop_windows, so your clicks and keys reach it. It reports failure honestly: Windows can refuse to move the foreground, and typing into a window that is not in front goes to whatever is. If it fails, ask the person to click the window once.',
    inputSchema: { type: 'object', properties: { hwnd: { type: 'number' } }, required: ['hwnd'] }
  },
  {
    name: 'create_task_from_report',
    description:
      "Copy a Discord bug report onto this project's Notion board as a task. The report's full text, author, attachments and Discord link are carried into the task body, so the task stands on its own. Pass status/values to classify it at the same time — the forum's tags do not map onto the board's columns by themselves.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Report id from list_bug_reports.' },
        title: {
          type: 'string',
          description: "Override the task title. Defaults to the report's own, prefixed with its tags."
        },
        status: { type: 'string' },
        values: {
          type: 'object',
          description: 'Board columns to set, by name, as in create_task.',
          additionalProperties: {
            oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }]
          }
        },
        include_replies: {
          type: 'boolean',
          description: 'Copy the discussion under the report too. Defaults to false.'
        }
      },
      required: ['id']
    }
  },
  ...WORKBENCH_TOOLS
]

/**
 * Read a `values` argument.
 *
 * The schema asks for arrays for multi-select columns and strings elsewhere,
 * and models mix the two freely, so both are accepted and normalised rather
 * than rejected on a technicality.
 */
function readValues(raw: unknown): Record<string, string[]> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string[]> = {}
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string') out[name] = value.trim() ? [value] : []
    else if (Array.isArray(value)) out[name] = value.map(String).filter(Boolean)
    else if (value === null) out[name] = []
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function readStrings(raw: unknown): string[] | undefined {
  if (typeof raw === 'string') return [raw]
  if (Array.isArray(raw)) return raw.map(String)
  return undefined
}

/** Warn about names the board had no column for, rather than staying silent. */
function ignoredNote(ignored: string[] | undefined): string {
  if (!ignored || ignored.length === 0) return ''
  return ` Ignored — this board has no such column: ${ignored.join(', ')}.`
}

/**
 * Tools that speak to the people who filed the reports.
 *
 * A standing agent running unattended may read the forum and write to the
 * board, because a task is something you review before anyone else sees it.
 * Posting to your players is not in that category, and it is not something to
 * hand over on a timer.
 */
const WRITES_TO_DISCORD = new Set(['create_bug_report', 'reply_to_bug_report', 'update_bug_report'])

/**
 * Tools a session only gets when the URL it was handed says so.
 *
 * The project tools are safe to give every session: they touch a board, a
 * forum, a folder you chose. Desktop control is not in that category — it is
 * the whole machine — so it is not offered unless the config file the session
 * was launched with carries the grant, and the unattended agents are never
 * launched with one. The browser follows the same rule by other means: it is
 * Playwright's own server, which is either in a session's config or not.
 */
/** Offered only on a machine that has the game or its mods. */
const ARMA_TOOLS = new Set([
  'arma_sources',
  'arma_find_class',
  'arma_search',
  'arma_read_file',
  'arma_list_files',
  'arma_extract'
])

const DESKTOP_TOOLS = new Set([
  'desktop_screenshot',
  'desktop_click',
  'desktop_move',
  'desktop_type',
  'desktop_key',
  'desktop_scroll',
  'desktop_windows',
  'desktop_focus'
])

/** What a request is allowed to reach, parsed from its URL. */
export interface Grants {
  draft: boolean
  desktop: boolean
  /** The terminal the session runs in; absent for unattended runs. */
  terminal?: string
}

const NO_GRANTS: Grants = { draft: false, desktop: false }

/** Tools this request may see at all. */
function visibleTools(grants: Grants): typeof TOOLS {
  return TOOLS.filter((t) => {
    if (DESKTOP_TOOLS.has(t.name)) return grants.desktop
    if (ARMA_TOOLS.has(t.name) || WORKBENCH_TOOL_NAMES.has(t.name)) return armaAvailable()
    if (grants.draft && WRITES_TO_DISCORD.has(t.name)) return false
    return true
  })
}

/** Why a call is being refused, or null when it may proceed. */
function refuse(name: string, grants: Grants): string | null {
  if (DESKTOP_TOOLS.has(name) && !grants.desktop) {
    return "This session was not given desktop control. Turn it on in Deeproject under Settings → Agent tools, then start a new terminal."
  }
  if (grants.draft && WRITES_TO_DISCORD.has(name)) {
    return "This session may not write to Discord. Put what you found on the Notion board instead — a person decides what the reporter is told."
  }
  return null
}

let server: Server | null = null
let port = 0
let secret = ''

/** Emits ('event', terminalId, payload) as sessions report their progress. */
export const claudeHooks = new EventEmitter()

/**
 * Hooks for a session's settings, so it says when a prompt starts and ends.
 * They post to this machine only; Claude carries on if nobody is listening.
 */
export function hookSettings(terminalId: string): Record<string, unknown> | null {
  if (!mcpReady()) return null
  const hook = {
    type: 'http',
    url: `http://127.0.0.1:${port}/hook/${encodeURIComponent(terminalId)}`,
    headers: { Authorization: `Bearer ${secret}` },
    timeout: 5
  }
  const events = ['UserPromptSubmit', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd']
  return Object.fromEntries(events.map((name) => [name, [{ hooks: [hook] }]]))
}

export function mcpReady(): boolean {
  return server !== null && port > 0
}

/** Notion target for a project, or null when it isn't usable. */
function targetFor(projectId: string): string | null {
  if (!hasNotionToken()) return null
  const project = loadState().projects.find((p) => p.id === projectId)
  const target = project?.notion.target?.trim()
  return target ? target : null
}

/** Discord forum channel for a project, or null when it isn't usable. */
function forumFor(projectId: string): string | null {
  if (!hasDiscordToken()) return null
  const project = loadState().projects.find((p) => p.id === projectId)
  const channel = project?.discord.channel?.trim()
  return channel ? channel : null
}

/** A prompt turned into something that can be a file name. */
function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

function textResult(payload: unknown, isError = false): Record<string, unknown> {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)
  return { content: [{ type: 'text', text }], isError }
}

/** A PNG as an MCP image block, which Claude Code renders and can look at. */
function imageResult(png: Buffer, note: string): Record<string, unknown> {
  return {
    content: [
      { type: 'text', text: note },
      { type: 'image', data: png.toString('base64'), mimeType: 'image/png' }
    ]
  }
}

/**
 * The tools that act on this machine rather than on a project.
 *
 * Split out because they share nothing with the rest: no project, no token,
 * no board. Returns null when the name is not one of these, so the caller
 * carries on down the project path.
 */
async function callAgentTool(
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown> | null> {
  const str = (k: string): string => (typeof args[k] === 'string' ? (args[k] as string) : '')
  const num = (k: string): number | null =>
    typeof args[k] === 'number' ? (args[k] as number) : null

  switch (name) {
    case 'arma_sources': {
      const status = armaStatus()
      return textResult({
        ...status,
        note: 'Pass "vanilla", "mods", or one of these ids as `source`. Partial mod names work.'
      })
    }
    case 'arma_find_class': {
      const result = findClass(str('name'), str('source') || undefined)
      if ('error' in result) return textResult(result.error, true)
      if (!result.hits.length) {
        return textResult(`No declaration of ${str('name')} found. Check the spelling, or use arma_search for a partial name.`)
      }
      return textResult(result)
    }
    case 'arma_search': {
      const result = search({
        pattern: str('pattern'),
        regex: args.regex === true,
        source: str('source') || undefined,
        exts: Array.isArray(args.exts) ? (args.exts as unknown[]).map(String) : undefined,
        pathFilter: str('path_filter') || undefined,
        context: num('context') ?? undefined,
        maxResults: num('max_results') ?? undefined
      })
      return 'error' in result ? textResult(result.error, true) : textResult(result)
    }
    case 'arma_read_file': {
      const result = readFile(
        str('source') || undefined,
        str('path'),
        num('from_line') ?? undefined,
        num('to_line') ?? undefined
      )
      if ('error' in result) return textResult(result, true)
      const header = [
        `${result.source}: ${result.path} (lines ${result.from}-${result.to} of ${result.lines})`,
        result.alsoIn.length ? `Also present in: ${result.alsoIn.join(', ')}` : null,
        result.to < result.lines ? `More follows; ask again with from_line: ${result.to + 1}.` : null
      ]
        .filter(Boolean)
        .join('\n')
      return textResult(`${header}\n\n${result.text}`)
    }
    case 'arma_list_files': {
      const result = listFiles(str('source') || undefined, str('filter'), num('limit') ?? undefined)
      return 'error' in result ? textResult(result.error, true) : textResult(result)
    }

    case 'desktop_screenshot': {
      const result = await desktopShot()
      if (!result.ok || !result.png) return textResult(result.error ?? 'Failed.', true)
      return imageResult(
        result.png,
        `The screen is ${screenSize().width}x${screenSize().height} pixels; this image is ${result.width}x${result.height}, so multiply any coordinate you read off it by ${(screenSize().width / (result.width ?? 1)).toFixed(3)}.`
      )
    }
    case 'desktop_click': {
      const button = str('button')
      const result = desktopClick(
        num('x'),
        num('y'),
        button === 'right' || button === 'middle' ? button : 'left',
        args.double === true
      )
      return result.ok ? textResult('Clicked.') : textResult(result.error ?? 'Failed.', true)
    }
    case 'desktop_move': {
      const result = desktopMove(num('x') ?? 0, num('y') ?? 0)
      return result.ok ? textResult('Moved.') : textResult(result.error ?? 'Failed.', true)
    }
    case 'desktop_type': {
      const result = desktopType(str('text'))
      return result.ok
        ? textResult(`Typed ${result.typed} characters.`)
        : textResult(result.error ?? 'Failed.', true)
    }
    case 'desktop_key': {
      const result = desktopKey(str('keys'))
      return result.ok ? textResult('Pressed.') : textResult(result.error ?? 'Failed.', true)
    }
    case 'desktop_scroll': {
      const result = desktopScroll(num('amount') ?? 0)
      return result.ok ? textResult('Scrolled.') : textResult(result.error ?? 'Failed.', true)
    }
    case 'desktop_windows':
      return textResult(desktopWindows())
    case 'desktop_focus': {
      const result = desktopFocus(num('hwnd') ?? 0)
      return result.ok ? textResult('Focused.') : textResult(result.error ?? 'Failed.', true)
    }
    default:
      return null
  }
}

async function callTool(
  projectId: string,
  name: string,
  args: Record<string, unknown>,
  grants: Grants = NO_GRANTS
): Promise<Record<string, unknown>> {
  // Enforced here rather than asked for in the prompt: a model can talk itself
  // out of an instruction, not out of a refusal.
  const refusal = refuse(name, grants)
  if (refusal) return textResult(refusal, true)

  switch (name) {
    case 'ask_creative_questions': {
      const asked = creative.ask(projectId, grants.terminal ?? null, args.questions)
      return textResult(
        `${asked.length === 1 ? 'The question is' : `${asked.length} questions are`} now in front of the developer. The answers will arrive in this chat by themselves, possibly much later. Carry on with anything that does not depend on them; when nothing is left, say briefly what is waiting and end your turn. Do not repeat the questions in your reply.`
      )
    }
    case 'list_creative_decisions':
      return textResult(describeDecisions(creative.list(projectId)))
    case 'record_creative_decision': {
      const item = creative.record(projectId, args)
      return textResult(`Recorded as ${item.id}: ${item.title}.`)
    }
  }

  const agentTool = await callAgentTool(name, args)
  if (agentTool) return agentTool

  if (WORKBENCH_TOOL_NAMES.has(name)) {
    const project = loadState().projects.find((p) => p.id === projectId)
    return callWorkbenchTool(name, args, project?.path, textResult)
  }

  if (name === 'generate_image') {
    const state = loadState()
    const project = state.projects.find((p) => p.id === projectId)
    if (!project) return textResult('That project no longer exists.', true)
    if (!hasReplicateKey()) {
      return textResult(
        'No Replicate API token set. Add one in Deeproject under Settings → Replicate.',
        true
      )
    }

    const folder = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'generated'
    const outDir = isAbsolute(folder) ? folder : join(project.path, folder)
    // Generated files land in the project like any other asset, and nowhere else.
    if (!isInside(project.path, outDir)) {
      return textResult('That folder is outside the project.', true)
    }

    const prompt = typeof args.prompt === 'string' ? args.prompt : ''
    const baseName =
      typeof args.name === 'string' && args.name.trim() ? slug(args.name) : slug(prompt) || 'image'

    const result = await generateImage({
      prompt,
      model: typeof args.model === 'string' ? args.model : state.settings.imageModel || undefined,
      input:
        args.options && typeof args.options === 'object' && !Array.isArray(args.options)
          ? (args.options as Record<string, unknown>)
          : undefined,
      outDir,
      baseName
    })

    if (!result.ok) return textResult(result.error ?? 'The image could not be generated.', true)
    return textResult({
      model: result.model,
      files: result.files,
      // Named so the next step is obvious: these paths go straight into
      // upload_roblox_asset.
      note: 'Saved into the project. Pass one of these paths to upload_roblox_asset to get an rbxassetid://.'
    })
  }

  if (name === 'arma_extract') {
    const project = loadState().projects.find((p) => p.id === projectId)
    if (!project) return textResult('That project no longer exists.', true)
    const folder = typeof args.into === 'string' && args.into.trim() ? args.into.trim() : 'arma-extracted'
    const outDir = isAbsolute(folder) ? folder : join(project.path, folder)
    if (!isInside(project.path, outDir)) return textResult('That folder is outside the project.', true)
    const result = extract(
      typeof args.source === 'string' ? args.source : undefined,
      typeof args.filter === 'string' ? args.filter : '',
      outDir
    )
    return 'error' in result ? textResult(result.error, true) : textResult(result)
  }

  if (name === 'upload_roblox_asset') {
    const project = loadState().projects.find((p) => p.id === projectId)
    if (!project) return textResult('That project no longer exists.', true)
    if (!hasRobloxApiKey()) {
      return textResult('No Roblox API key set. Add one in Deeproject under Settings → Roblox.', true)
    }
    const creatorId = project.roblox.creatorId?.trim()
    if (!creatorId) {
      return textResult(
        'This project has no Roblox creator set. Add a user or group id in its Roblox tab.',
        true
      )
    }

    const raw = typeof args.path === 'string' ? args.path : ''
    if (!raw) return textResult('A file path is required.', true)
    const filePath = isAbsolute(raw) ? raw : join(project.path, raw)
    // Uploading is public and irreversible, so keep it inside the project.
    if (!isInside(project.path, filePath)) {
      return textResult('That file is outside the project folder.', true)
    }

    const result = await uploadAsset({
      filePath,
      creator: { type: project.roblox.creatorType, id: creatorId },
      displayName: typeof args.name === 'string' ? args.name : undefined,
      description: typeof args.description === 'string' ? args.description : undefined,
      assetType: typeof args.asset_type === 'string' ? args.asset_type : undefined
    })

    return result.ok
      ? textResult({
          file: result.file,
          assetType: result.assetType,
          assetId: result.assetId,
          reference: `rbxassetid://${result.assetId}`
        })
      : textResult(result.error ?? 'Upload failed.', true)
  }

  const forum = forumFor(projectId)
  // create_task_from_report reads the forum before it writes to Notion, so it
  // belongs on this side of the fence too.
  const needsForum = name.includes('bug_report') || name === 'create_task_from_report'

  if (needsForum && !forum) {
    return textResult(
      'This project has no Discord forum linked, or no Discord bot token is set in Deeproject.',
      true
    )
  }

  if (forum) {
    switch (name) {
      case 'list_bug_reports': {
        const board = await listPosts(forum, args.include_closed === true)
        if (!board.ok) return textResult(board.error ?? 'Could not read the forum.', true)
        const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
        const tag = typeof args.tag === 'string' ? args.tag.trim().toLowerCase() : ''
        const posts = board.posts.filter((post) => {
          if (tag && !post.tags.some((t) => t.toLowerCase() === tag)) return false
          if (!query) return true
          return (
            post.title.toLowerCase().includes(query) ||
            post.excerpt.toLowerCase().includes(query) ||
            post.tags.some((t) => t.toLowerCase().includes(query))
          )
        })
        return textResult({
          channel: board.channelName,
          availableTags: board.tags.map((t) => t.name),
          count: posts.length,
          reports: posts.map((p) => ({
            id: p.id,
            title: p.title,
            tags: p.tags,
            excerpt: p.excerpt,
            author: p.author,
            replies: p.messageCount,
            closed: p.archived,
            url: p.url
          }))
        })
      }

      case 'get_bug_report': {
        const id = typeof args.id === 'string' ? args.id : ''
        if (!id) return textResult('A report id is required.', true)
        const limit = typeof args.reply_limit === 'number' ? args.reply_limit : 30
        const post = await getPost(id, limit)
        return post.ok ? textResult(post) : textResult(post.error, true)
      }

      case 'create_bug_report': {
        const result = await createPost(forum, {
          title: typeof args.title === 'string' ? args.title : '',
          body: typeof args.body === 'string' ? args.body : '',
          tags: readStrings(args.tags)
        })
        return result.ok
          ? textResult({ created: true, id: result.id, url: result.url })
          : textResult(result.error ?? 'Could not open the report.', true)
      }

      case 'reply_to_bug_report': {
        const id = typeof args.id === 'string' ? args.id : ''
        if (!id) return textResult('A report id is required.', true)
        const result = await replyToPost(id, typeof args.body === 'string' ? args.body : '')
        return result.ok
          ? textResult('Replied.')
          : textResult(result.error ?? 'Could not reply.', true)
      }

      case 'update_bug_report': {
        const id = typeof args.id === 'string' ? args.id : ''
        if (!id) return textResult('A report id is required.', true)
        const notes: string[] = []

        if (typeof args.title === 'string') {
          const result = await setPostTitle(id, args.title)
          if (!result.ok) return textResult(result.error ?? 'Could not rename.', true)
          notes.push(`renamed to "${args.title}"`)
        }

        const replacement = readStrings(args.tags)
        const add = readStrings(args.add_tags) ?? []
        const remove = readStrings(args.remove_tags) ?? []
        if (replacement) {
          const result = await setPostTagsByName(forum, id, replacement)
          if (!result.ok) return textResult(result.error ?? 'Could not retag.', true)
          notes.push(`tags set to ${replacement.join(', ') || '(none)'}`)
        } else if (add.length > 0 || remove.length > 0) {
          const result = await amendPostTags(forum, id, add, remove)
          if (!result.ok) return textResult(result.error ?? 'Could not retag.', true)
          notes.push(`tags now ${result.tags?.join(', ') || '(none)'}`)
        }

        if (typeof args.closed === 'boolean') {
          const result = await setPostArchived(id, args.closed)
          if (!result.ok) return textResult(result.error ?? 'Could not change state.', true)
          notes.push(args.closed ? 'closed' : 'reopened')
        }
        if (notes.length === 0) {
          return textResult('Pass title, add_tags/remove_tags, tags and/or closed.', true)
        }
        return textResult(`Updated: ${notes.join('; ')}.`)
      }

      case 'create_task_from_report': {
        const notionTarget = targetFor(projectId)
        if (!notionTarget) {
          return textResult('This project has no Notion board linked to copy the report onto.', true)
        }
        const id = typeof args.id === 'string' ? args.id : ''
        if (!id) return textResult('A report id is required.', true)
        const board = await listPosts(forum, true)
        if (!board.ok) return textResult(board.error ?? 'Could not read the forum.', true)
        const post = board.posts.find((p) => p.id === id)
        if (!post) return textResult(`No report with id ${id}.`, true)

        // The excerpt on the board is truncated, so read the report properly:
        // a task carrying half the repro steps is worse than no task.
        const full = await getPost(id, args.include_replies === true ? 30 : 0)

        const title =
          typeof args.title === 'string' && args.title.trim()
            ? args.title.trim()
            : post.tags.length > 0
              ? `[${post.tags.join('/')}] ${post.title}`
              : post.title

        const lines: string[] = []
        lines.push(full.ok && full.body ? full.body : post.excerpt)
        lines.push('')
        lines.push('## Reported on Discord')
        const author = (full.ok ? full.author : null) ?? post.author
        if (author) lines.push(`- Reporter: ${author}`)
        if (post.tags.length > 0) lines.push(`- Forum tags: ${post.tags.join(', ')}`)
        if (post.url) lines.push(`- Thread: ${post.url}`)
        if (full.ok && full.attachments.length > 0) {
          lines.push('- Attachments:')
          for (const url of full.attachments) lines.push(`  - ${url}`)
        }
        if (args.include_replies === true && full.ok && full.replies.length > 0) {
          lines.push('')
          lines.push('## Discussion')
          for (const reply of full.replies) lines.push(`- **${reply.author}**: ${reply.content}`)
        }

        const result = await createTask(notionTarget, {
          title,
          body: lines.join('\n'),
          status: typeof args.status === 'string' ? args.status : undefined,
          values: readValues(args.values)
        })
        return result.ok
          ? textResult(
              `Created Notion task "${title}".${result.url ? ` ${result.url}` : ''}${ignoredNote(result.ignored)}`
            )
          : textResult(result.error ?? 'Could not create the task.', true)
      }
    }
  }

  const target = targetFor(projectId)
  if (!target) {
    return textResult(
      'This project has no Notion board linked, or no Notion token is set in Deeproject.',
      true
    )
  }

  switch (name) {
    case 'list_tasks': {
      const board = await listTasks(target)
      if (!board.ok) return textResult(board.error ?? 'Could not read the board.', true)
      const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
      const includeDone = args.include_done !== false
      const tasks = board.tasks.filter((task) => {
        if (!includeDone && task.done) return false
        if (!query) return true
        return (
          task.title.toLowerCase().includes(query) ||
          (task.status ?? '').toLowerCase().includes(query)
        )
      })
      return textResult({
        board: board.title,
        kind: board.kind,
        statusOptions: board.statusOptions,
        // The whole editable schema, so a task can be filled in properly at
        // creation instead of being guessed at and corrected.
        fields: board.fields.map((f) => ({
          name: f.name,
          type: f.type,
          options: f.options.map((o) => o.name)
        })),
        count: tasks.length,
        tasks
      })
    }

    case 'create_task': {
      const title = typeof args.title === 'string' ? args.title.trim() : ''
      if (!title) return textResult('A non-empty title is required.', true)
      const result = await createTask(target, {
        title,
        body: typeof args.body === 'string' ? args.body : undefined,
        status: typeof args.status === 'string' ? args.status : undefined,
        done: typeof args.done === 'boolean' ? args.done : undefined,
        values: readValues(args.values)
      })
      return result.ok
        ? textResult(
            `Created task "${title}".${result.url ? ` ${result.url}` : ''}${ignoredNote(result.ignored)}`
          )
        : textResult(result.error ?? 'Could not create the task.', true)
    }

    case 'update_task': {
      const id = typeof args.id === 'string' ? args.id : ''
      if (!id) return textResult('A task id is required.', true)
      const patch: NotionTaskPatch = {}
      if (typeof args.title === 'string') patch.title = args.title
      if (typeof args.done === 'boolean') patch.done = args.done
      if (typeof args.status === 'string') patch.status = args.status
      const values = readValues(args.values)
      if (values) patch.values = values
      if (typeof args.append_body === 'string') patch.appendBody = args.append_body
      if (Object.keys(patch).length === 0) {
        return textResult(
          'Pass at least one of title, done, status, values or append_body.',
          true
        )
      }
      const result = await updateTask(target, id, patch)
      return result.ok
        ? textResult(`Updated.${ignoredNote(result.ignored)}`)
        : textResult(result.error ?? 'Could not update the task.', true)
    }

    case 'delete_task': {
      const id = typeof args.id === 'string' ? args.id : ''
      if (!id) return textResult('A task id is required.', true)
      const result = await deleteTask(target, id)
      return result.ok
        ? textResult('Deleted.')
        : textResult(result.error ?? 'Could not delete the task.', true)
    }

    default:
      return textResult(`Unknown tool: ${name}`, true)
  }
}

async function handleRpc(
  projectId: string,
  message: JsonRpcRequest,
  grants: Grants = NO_GRANTS
): Promise<Record<string, unknown> | null> {
  const { method, id } = message
  // Notifications carry no id and expect no response.
  const isNotification = id === undefined || id === null

  const reply = (result: unknown): Record<string, unknown> | null =>
    isNotification ? null : { jsonrpc: '2.0', id, result }

  const fail = (code: number, msg: string): Record<string, unknown> | null =>
    isNotification ? null : { jsonrpc: '2.0', id, error: { code, message: msg } }

  switch (method) {
    case 'initialize': {
      const asked = (message.params?.protocolVersion as string) ?? PROTOCOL_VERSION
      return reply({
        protocolVersion: SUPPORTED_PROTOCOLS.has(asked) ? asked : PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'deeproject-tasks', version: app.getVersion() },
        instructions:
          "These tools reach the Notion task board and the Discord bug-report forum linked to this project in Deeproject. Call list_tasks or list_bug_reports first: as well as the ids you will need, they report what a task or report can carry — list_tasks returns the board's `fields`, every column with its allowed options, and list_bug_reports returns the forum's `availableTags`. Fill those in when you create something rather than filing a bare title and correcting it afterwards. get_bug_report returns a report in full with its replies. Creative decisions belong to the developer: put them with ask_creative_questions, which shows a form in their session, and read what is settled with list_creative_decisions. That history lives in Deeproject, so never keep a creative decisions file in the project."
      })
    }

    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null

    case 'ping':
      return reply({})

    case 'tools/list':
      // A withheld tool is not advertised either. Offering an ability that will
      // be refused just spends a turn discovering the refusal.
      return reply({ tools: visibleTools(grants) })

    case 'tools/call': {
      const name = message.params?.name as string
      const args = (message.params?.arguments as Record<string, unknown>) ?? {}
      if (!name) return fail(-32602, 'Missing tool name')
      try {
        return reply(await callTool(projectId, name, args, grants))
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err)
        return reply(textResult(text, true))
      }
    }

    case 'resources/list':
      return reply({ resources: [] })

    case 'prompts/list':
      return reply({ prompts: [] })

    default:
      return fail(-32601, `Method not found: ${method}`)
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (chunk) => {
      data += chunk
      // Nothing legitimate is this large; refuse rather than buffer forever.
      if (data.length > 4 * 1024 * 1024) reject(new Error('payload too large'))
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const match = url.pathname.match(/^\/mcp\/([\w-]+)$/)

  const auth = req.headers.authorization ?? ''
  const hook = url.pathname.match(/^\/hook\/([^/]+)$/)
  if (hook && req.method === 'POST' && auth === `Bearer ${secret}`) {
    const event = JSON.parse(await readBody(req)) as Record<string, unknown>
    const terminalId = decodeURIComponent(hook[1])
    const answer = creative.onHook(terminalId, event)
    // An empty answer means "no opinion".
    if (answer) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer))
    else res.writeHead(200).end()
    claudeHooks.emit('event', terminalId, event)
    return
  }
  if (!match || auth !== `Bearer ${secret}`) {
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'not found' }))
    return
  }
  const projectId = match[1]
  // A triage run is handed a different URL, and that is what decides whether
  // it may talk to the reporters.
  // The URL is the capability: a session can only use what the config file it
  // was launched with points at, and it cannot edit that file into more.
  const granted = new Set((url.searchParams.get('grant') ?? '').split(',').filter(Boolean))
  const grants: Grants = {
    draft: url.searchParams.get('mode') === 'draft',
    desktop: granted.has('desktop'),
    terminal: url.searchParams.get('terminal') ?? undefined
  }

  if (req.method === 'DELETE') {
    res.writeHead(200).end()
    return
  }
  if (req.method !== 'POST') {
    // No server-initiated stream is offered, so GET has nothing to give.
    res.writeHead(405, { Allow: 'POST, DELETE' }).end()
    return
  }

  let parsed: JsonRpcRequest | JsonRpcRequest[]
  try {
    parsed = JSON.parse(await readBody(req))
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }))
    return
  }

  const batch = Array.isArray(parsed) ? parsed : [parsed]
  const responses: Record<string, unknown>[] = []
  for (const message of batch) {
    const response = await handleRpc(projectId, message, grants)
    if (response) responses.push(response)
  }

  if (responses.length === 0) {
    // Everything was a notification.
    res.writeHead(202).end()
    return
  }

  const body = JSON.stringify(Array.isArray(parsed) ? responses : responses[0])
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

export function startMcpServer(): Promise<void> {
  return new Promise((resolve) => {
    if (server) return resolve()
    secret = randomBytes(24).toString('hex')
    const created = createServer((req, res) => {
      void onRequest(req, res).catch((err) => {
        console.error('[mcp]', err)
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
    })

    created.on('error', (err) => {
      console.error('[mcp] server error', err)
      server = null
      port = 0
      resolve()
    })

    // Port 0 lets the OS pick; loopback only so nothing off-machine can reach it.
    created.listen(0, '127.0.0.1', () => {
      const address = created.address()
      port = typeof address === 'object' && address ? address.port : 0
      server = created
      resolve()
    })
  })
}

export function stopMcpServer(): void {
  server?.close()
  server = null
  port = 0
}

/** Write (and return) the --mcp-config file for one project. */
/**
 * Write the --mcp-config a session is launched with.
 *
 * The grants live in the URL rather than in the file as a flag, because the
 * server reads the URL and the session cannot rewrite what the server sees.
 * Each grant set gets its own file so a run never picks up another one's.
 */
/** What a config file hands a session, beyond the project tools. */
export interface SessionGrants extends Partial<Grants> {
  /** Add Playwright's browser server alongside ours. */
  browser?: boolean
}

/**
 * Playwright MCP, pinned.
 *
 * Pinned rather than `@latest` so a session never starts on a version nobody
 * has run here, and so npx resolves it from its cache instead of asking the
 * registry every time a terminal opens. Bump it deliberately.
 */
const PLAYWRIGHT_MCP = '@playwright/mcp@0.0.82'

/**
 * Which installed browser Playwright should drive.
 *
 * Playwright can fetch its own Chromium, but that is a few hundred megabytes
 * downloaded on some session's first click. Chrome is usually already here, and
 * Edge always is on Windows, so one of those is used as installed.
 */
function playwrightBrowser(): 'chrome' | 'msedge' {
  const roots = [
    process.env['PROGRAMFILES'],
    process.env['PROGRAMFILES(X86)'],
    process.env['LOCALAPPDATA']
  ]
  const chrome = roots.some(
    (r) => r && existsSync(join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  )
  return chrome ? 'chrome' : 'msedge'
}

/**
 * The browser server entry for a session's config.
 *
 * - `--isolated` keeps the profile in memory. The agent starts signed out of
 *   everything and none of your own sign-ins are reachable from it; it also
 *   means two sessions browsing at once do not fight over one profile lock.
 * - Headed, so there is a window to watch.
 * - Screenshots go under the app's data folder rather than the project, so a
 *   session looking at a page does not leave images in the repository.
 * - `cmd /c` because Claude Code spawns stdio servers without a shell, and on
 *   Windows `npx` is a batch file that only a shell can run.
 */
function playwrightServer(): Record<string, unknown> {
  const out = join(app.getPath('userData'), 'playwright')
  mkdirSync(out, { recursive: true })
  return {
    type: 'stdio',
    command: 'cmd',
    args: [
      '/c',
      'npx',
      '-y',
      PLAYWRIGHT_MCP,
      '--browser',
      playwrightBrowser(),
      '--isolated',
      '--output-dir',
      out
    ]
  }
}

export function writeConfig(projectId: string, grants: SessionGrants = {}): string {
  const dir = join(app.getPath('userData'), 'mcp')
  mkdirSync(dir, { recursive: true })

  const params = new URLSearchParams()
  if (grants.draft) params.set('mode', 'draft')
  if (grants.desktop) params.set('grant', 'desktop')
  if (grants.terminal) params.set('terminal', grants.terminal)

  const suffix = [
    grants.terminal ? grants.terminal.replace(/[^\w-]/g, '_') : null,
    grants.draft ? 'draft' : null,
    grants.browser ? 'browser' : null,
    grants.desktop ? 'desktop' : null
  ]
    .filter(Boolean)
    .join('-')
  const file = join(dir, `${projectId}${suffix ? `-${suffix}` : ''}.json`)
  const query = params.toString()
  const servers: Record<string, unknown> = {
    'deeproject-tasks': {
      type: 'http',
      url: `http://127.0.0.1:${port}/mcp/${projectId}${query ? `?${query}` : ''}`,
      headers: { Authorization: `Bearer ${secret}` }
    }
  }
  if (grants.browser) servers['playwright'] = playwrightServer()
  writeFileSync(file, JSON.stringify({ mcpServers: servers }, null, 2), 'utf8')
  return file
}

/** True when this project has anything for an agent to reach. */
export function hasIntegrations(projectId: string): boolean {
  return Boolean(
    targetFor(projectId) ||
      forumFor(projectId) ||
      hasRobloxApiKey() ||
      hasReplicateKey() ||
      armaAvailable()
  )
}

/** True when the command's first word invokes the Claude CLI. */
export function isClaudeCommand(command: string): boolean {
  const first = command.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  const bare = first.replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|ps1)$/, '')
  return bare === 'claude'
}

/**
 * Append `--mcp-config` to a Claude invocation so the session can reach this
 * project's task tools. Any other command is returned untouched.
 */
export function augmentClaudeCommand(
  command: string | null,
  projectId: string | null,
  terminalId: string
): string | null {
  if (!command || !projectId || !mcpReady()) return command
  if (!isClaudeCommand(command)) return command
  // Already wired up by the user; don't fight their flags.
  if (/--mcp-config\b/.test(command)) return command
  /*
    Browser and desktop control are granted here and only here — to a terminal
    a person opened and is sitting in front of. The triage watcher and the
    radar build their own config and never ask for either, so a run that fires
    on a timer at three in the morning cannot reach the mouse.
  */
  const settings = loadState().settings
  const grants: SessionGrants = {
    browser: settings.browserToolsEnabled === true,
    desktop: settings.desktopToolsEnabled === true,
    terminal: terminalId
  }

  try {
    const file = writeConfig(projectId, grants)
    return `${command} --mcp-config "${file}"`
  } catch (err) {
    console.error('[mcp] could not write config', err)
    return command
  }
}
