import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Generates images through Replicate.
 *
 * The point is not the pictures on their own: a session that can make a texture
 * can also upload it with `upload_roblox_asset` and hand back an
 * `rbxassetid://`, which turns "I need a placeholder icon for this" from a
 * context switch into a tool call.
 *
 * Replicate answers a prediction request with a job, not an image, so every
 * generation is a create-then-poll. `Prefer: wait` collapses that into one
 * request when the model is quick, and the poll below covers when it is not.
 */

const API = 'https://api.replicate.com/v1'
/** Image models are slow; this is long enough for the big ones. */
const POLL_TIMEOUT_MS = 180_000
const POLL_INTERVAL_MS = 2000
/** Seconds Replicate will hold the initial request open before answering. */
const WAIT_SECONDS = 60

/**
 * OpenAI’s image model, as Replicate hosts it — what “ChatGPT image
 * generation” means from here, and billed by Replicate like anything else on
 * it. The 1.5 matters:  beside it is only proxied and
 * demands an OpenAI key of your own.
 *
 * Configurable because model names on Replicate come and go, and a wrong one
 * should be a setting to change rather than a rebuild.
 */
export const DEFAULT_IMAGE_MODEL = 'openai/gpt-image-1.5'

// ---- api key ---------------------------------------------------------------

let keyCache: string | null = null
let keyLoaded = false

function keyPath(): string {
  return join(app.getPath('userData'), 'replicate-key.bin')
}

export function setReplicateKey(key: string | null): boolean {
  const file = keyPath()
  keyCache = key && key.trim() ? key.trim() : null
  keyLoaded = true
  try {
    if (!keyCache) {
      if (existsSync(file)) unlinkSync(file)
      return true
    }
    if (safeStorage.isEncryptionAvailable()) {
      writeFileSync(file, safeStorage.encryptString(keyCache))
    } else {
      // Better to store it than to silently drop the user's key.
      writeFileSync(file, Buffer.from(`plain:${keyCache}`, 'utf8'))
    }
    return true
  } catch (err) {
    console.error('[replicate] could not persist key', err)
    return false
  }
}

export function getReplicateKey(): string | null {
  if (keyLoaded) return keyCache
  keyLoaded = true
  const file = keyPath()
  try {
    if (!existsSync(file)) {
      keyCache = null
      return null
    }
    const raw = readFileSync(file)
    const asText = raw.toString('utf8')
    keyCache = asText.startsWith('plain:')
      ? asText.slice('plain:'.length)
      : safeStorage.decryptString(raw)
  } catch (err) {
    console.error('[replicate] could not read key', err)
    keyCache = null
  }
  return keyCache
}

export function hasReplicateKey(): boolean {
  return Boolean(getReplicateKey())
}

/**
 * OpenAI's key, for the models Replicate only proxies.
 *
 * `openai/gpt-image-1` is hosted on Replicate but declares `openai_api_key` as
 * a required input: Replicate runs the request, OpenAI bills it. Keeping the
 * key here means the agent never sees it — it asks for an image, and the key is
 * attached on the way out.
 */
let openAiCache: string | null = null
let openAiLoaded = false

function openAiPath(): string {
  return join(app.getPath('userData'), 'openai-key.bin')
}

export function setOpenAiKey(key: string | null): boolean {
  const file = openAiPath()
  openAiCache = key && key.trim() ? key.trim() : null
  openAiLoaded = true
  try {
    if (!openAiCache) {
      if (existsSync(file)) unlinkSync(file)
      return true
    }
    if (safeStorage.isEncryptionAvailable()) {
      writeFileSync(file, safeStorage.encryptString(openAiCache))
    } else {
      writeFileSync(file, Buffer.from(`plain:${openAiCache}`, 'utf8'))
    }
    return true
  } catch (err) {
    console.error('[replicate] could not persist the OpenAI key', err)
    return false
  }
}

export function getOpenAiKey(): string | null {
  if (openAiLoaded) return openAiCache
  openAiLoaded = true
  const file = openAiPath()
  try {
    if (!existsSync(file)) {
      openAiCache = null
      return null
    }
    const raw = readFileSync(file)
    const asText = raw.toString('utf8')
    openAiCache = asText.startsWith('plain:')
      ? asText.slice('plain:'.length)
      : safeStorage.decryptString(raw)
  } catch (err) {
    console.error('[replicate] could not read the OpenAI key', err)
    openAiCache = null
  }
  return openAiCache
}

export function hasOpenAiKey(): boolean {
  return Boolean(getOpenAiKey())
}

/**
 * Whether a model wants an OpenAI key of its own.
 *
 * Asked of the model rather than guessed from its name: `openai/gpt-image-1.5`
 * is hosted by Replicate and needs nothing extra, while `openai/gpt-image-1`
 * beside it is only proxied and declares `openai_api_key` as required. The
 * owner tells you nothing. The answer is cached per model, so this costs one
 * request the first time a model is used and nothing afterwards.
 */
const needsKeyCache = new Map<string, boolean>()

export async function modelNeedsOpenAiKey(model: string): Promise<boolean> {
  const cached = needsKeyCache.get(model)
  if (cached !== undefined) return cached

  const key = getReplicateKey()
  if (!key) return false
  try {
    const response = await fetch(`${API}/models/${model}`, {
      headers: { Authorization: `Bearer ${key}` }
    })
    if (!response.ok) return false
    const data = (await response.json()) as any
    const required: unknown =
      data?.latest_version?.openapi_schema?.components?.schemas?.Input?.required
    const needs = Array.isArray(required) && required.includes('openai_api_key')
    needsKeyCache.set(model, needs)
    return needs
  } catch {
    // Unreachable: assume not, and let the real request report the problem.
    return false
  }
}

/** Cheap credential check for the settings screen. */
export async function verifyReplicateKey(): Promise<{ ok: boolean; user?: string; error?: string }> {
  const key = getReplicateKey()
  if (!key) return { ok: false, error: 'No Replicate API token set.' }
  try {
    const response = await fetch(`${API}/account`, {
      headers: { Authorization: `Bearer ${key}` }
    })
    if (response.status === 401) return { ok: false, error: 'Replicate rejected the token.' }
    if (!response.ok) return { ok: false, error: `Replicate returned ${response.status}.` }
    const data = (await response.json()) as { username?: string; name?: string }
    return { ok: true, user: data.username ?? data.name ?? 'account' }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Could not reach Replicate: ${message}` }
  }
}

// ---- generation ------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface GenerateOptions {
  prompt: string
  /** owner/name on Replicate. Defaults to OpenAI's image model. */
  model?: string
  /** Extra model inputs — aspect ratio, quality, and so on. */
  input?: Record<string, unknown>
  /** Where the images land. Created if missing. */
  outDir: string
  /** Base name for the files; an index is appended when there are several. */
  baseName: string
}

export interface GenerateResult {
  ok: boolean
  files?: string[]
  model?: string
  error?: string
}

/** Whatever shape the model returns, reduced to a list of URLs. */
function outputUrls(output: unknown): string[] {
  if (typeof output === 'string') return [output]
  if (Array.isArray(output)) {
    return output.filter((o): o is string => typeof o === 'string')
  }
  // Some models answer with an object holding the image under a key.
  if (output && typeof output === 'object') {
    for (const value of Object.values(output as Record<string, unknown>)) {
      const found = outputUrls(value)
      if (found.length > 0) return found
    }
  }
  return []
}

function extensionOf(url: string): string {
  const match = url.split('?')[0].match(/\.(png|jpe?g|webp|gif)$/i)
  return match ? `.${match[1].toLowerCase()}` : '.png'
}

/** Turn Replicate's error shapes into one sentence worth reading. */
function readError(status: number, body: any): string {
  if (status === 401) return 'Replicate rejected the API token. Check it in Settings → Replicate.'
  if (status === 402) return 'Replicate refused the request for billing reasons — check the account has credit.'
  if (status === 404) {
    return 'No such model on Replicate. Check the model name in Settings → Replicate; official model names look like "owner/name".'
  }
  if (status === 422) {
    // The useful part of a validation failure is which input it disliked.
    const detail = body?.detail
    return typeof detail === 'string'
      ? `Replicate rejected the inputs: ${detail}`
      : 'Replicate rejected the inputs for this model.'
  }
  return body?.detail ?? body?.title ?? `Replicate returned ${status}.`
}

/**
 * Generate one or more images and write them next to the project.
 *
 * Returns the paths written, so the caller can hand them straight to something
 * that takes a file — the Roblox uploader, or a terminal.
 */
export async function generateImage(opts: GenerateOptions): Promise<GenerateResult> {
  const key = getReplicateKey()
  if (!key) {
    return { ok: false, error: 'No Replicate API token set. Add one in Settings → Replicate.' }
  }
  const prompt = opts.prompt.trim()
  if (!prompt) return { ok: false, error: 'A prompt is required.' }

  const model = (opts.model ?? DEFAULT_IMAGE_MODEL).trim()
  if (!/^[\w.-]+\/[\w.-]+$/.test(model)) {
    return { ok: false, error: `"${model}" is not a Replicate model name; it should be owner/name.` }
  }

  // Some models are proxied rather than hosted: Replicate runs the request and
  // the other provider bills it, so it is rejected without a key of your own.
  const input: Record<string, unknown> = { prompt, ...(opts.input ?? {}) }
  if (await modelNeedsOpenAiKey(model)) {
    const openAi = getOpenAiKey()
    if (!openAi) {
      return {
        ok: false,
        error: `${model} runs on Replicate but is billed by OpenAI, and needs an OpenAI API key of its own. Add one in Settings → Replicate, or use openai/gpt-image-1.5, which Replicate hosts itself and which needs only the Replicate token.`
      }
    }
    input.openai_api_key = openAi
  }

  const headers = {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    // Ask Replicate to hold the request open until the job is done, so a quick
    // model needs no polling at all.
    Prefer: `wait=${WAIT_SECONDS}`
  }

  let prediction: any
  try {
    const response = await fetch(`${API}/models/${model}/predictions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ input })
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) return { ok: false, error: readError(response.status, body) }
    prediction = body
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Could not reach Replicate: ${message}` }
  }

  // `Prefer: wait` returns a finished prediction when the model is fast enough;
  // otherwise it comes back still running and has to be followed.
  const deadline = Date.now() + POLL_TIMEOUT_MS
  while (prediction?.status === 'starting' || prediction?.status === 'processing') {
    if (Date.now() > deadline) {
      return { ok: false, error: 'The image was still generating after three minutes; gave up.' }
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
    try {
      const poll = await fetch(`${API}/predictions/${prediction.id}`, {
        headers: { Authorization: `Bearer ${key}` }
      })
      if (!poll.ok) return { ok: false, error: `Replicate returned ${poll.status} while polling.` }
      prediction = await poll.json()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { ok: false, error: `Lost contact with Replicate: ${message}` }
    }
  }

  if (prediction?.status !== 'succeeded') {
    return {
      ok: false,
      error: prediction?.error
        ? `The model failed: ${prediction.error}`
        : `The generation ended as "${prediction?.status ?? 'unknown'}".`
    }
  }

  const urls = outputUrls(prediction.output)
  if (urls.length === 0) {
    return { ok: false, error: 'The model returned no image.' }
  }

  try {
    mkdirSync(opts.outDir, { recursive: true })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Could not create ${opts.outDir}: ${message}` }
  }

  const files: string[] = []
  for (const [i, url] of urls.entries()) {
    try {
      const image = await fetch(url)
      if (!image.ok) return { ok: false, error: `Could not download the image (${image.status}).` }
      const buffer = Buffer.from(await image.arrayBuffer())
      const suffix = urls.length > 1 ? `-${i + 1}` : ''
      const file = join(opts.outDir, `${opts.baseName}${suffix}${extensionOf(url)}`)
      writeFileSync(file, buffer)
      files.push(file)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { ok: false, error: `Could not save the image: ${message}` }
    }
  }

  return { ok: true, files, model }
}
