import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RedditPost } from '@shared/types'

/**
 * Reads game-development subreddits.
 *
 * Anonymous access is no longer possible: every JSON endpoint answers 403 to an
 * unauthenticated client, and the RSS feeds that still work carry no score or
 * comment count — which is exactly the data a trend radar runs on. So this uses
 * the supported route, a "script" app and the client-credentials grant, which
 * needs a two-minute setup once and then works properly.
 */

const AUTH_URL = 'https://www.reddit.com/api/v1/access_token'
const API = 'https://oauth.reddit.com'
/** Reddit asks for this shape and rate-limits generic agents harder. */
const USER_AGENT = 'windows:com.deeproject.radar:v0.1 (by /u/deeproject)'
/** Reddit allows 100 requests a minute; a small gap keeps us far under. */
const REQUEST_GAP_MS = 350

// ---- credentials -----------------------------------------------------------

export interface RedditCredentials {
  clientId: string
  clientSecret: string
}

let credCache: RedditCredentials | null = null
let credLoaded = false

function credPath(): string {
  return join(app.getPath('userData'), 'reddit-app.bin')
}

export function setRedditCredentials(creds: RedditCredentials | null): boolean {
  const file = credPath()
  const clean =
    creds && creds.clientId.trim() && creds.clientSecret.trim()
      ? { clientId: creds.clientId.trim(), clientSecret: creds.clientSecret.trim() }
      : null
  credCache = clean
  credLoaded = true
  tokenCache = null
  try {
    if (!clean) {
      if (existsSync(file)) unlinkSync(file)
      return true
    }
    const payload = JSON.stringify(clean)
    if (safeStorage.isEncryptionAvailable()) {
      writeFileSync(file, safeStorage.encryptString(payload))
    } else {
      writeFileSync(file, Buffer.from(`plain:${payload}`, 'utf8'))
    }
    return true
  } catch (err) {
    console.error('[reddit] could not persist credentials', err)
    return false
  }
}

export function getRedditCredentials(): RedditCredentials | null {
  if (credLoaded) return credCache
  credLoaded = true
  const file = credPath()
  try {
    if (!existsSync(file)) {
      credCache = null
      return null
    }
    const raw = readFileSync(file)
    const asText = raw.toString('utf8')
    const json = asText.startsWith('plain:')
      ? asText.slice('plain:'.length)
      : safeStorage.decryptString(raw)
    credCache = JSON.parse(json) as RedditCredentials
  } catch (err) {
    console.error('[reddit] could not read credentials', err)
    credCache = null
  }
  return credCache
}

export function hasRedditCredentials(): boolean {
  return Boolean(getRedditCredentials())
}

// ---- token -----------------------------------------------------------------

let tokenCache: { token: string; expiresAt: number } | null = null

async function getToken(): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  if (tokenCache && Date.now() < tokenCache.expiresAt) {
    return { ok: true, token: tokenCache.token }
  }
  const creds = getRedditCredentials()
  if (!creds) {
    return { ok: false, error: 'No Reddit app credentials set. Add them in Settings → Radar.' }
  }
  try {
    const basic = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64')
    const response = await fetch(AUTH_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT
      },
      body: 'grant_type=client_credentials'
    })
    if (response.status === 401) {
      return {
        ok: false,
        error: 'Reddit rejected the app credentials. Check the id and secret in Settings → Radar.'
      }
    }
    if (!response.ok) {
      return { ok: false, error: `Reddit returned ${response.status} asking for a token.` }
    }
    const data = (await response.json()) as { access_token?: string; expires_in?: number }
    if (!data.access_token) return { ok: false, error: 'Reddit returned no token.' }
    tokenCache = {
      token: data.access_token,
      // Renewed a minute early rather than discovering expiry mid-sweep.
      expiresAt: Date.now() + Math.max(60, (data.expires_in ?? 3600) - 60) * 1000
    }
    return { ok: true, token: data.access_token }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Could not reach Reddit: ${message}` }
  }
}

/** Cheap credential check for the settings screen. */
export async function verifyReddit(): Promise<{ ok: boolean; error?: string }> {
  const token = await getToken()
  return token.ok ? { ok: true } : { ok: false, error: token.error }
}

// ---- fetching --------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */

function normalise(raw: any, subreddit: string): RedditPost | null {
  if (!raw || raw.stickied || raw.over_18) return null
  const title = String(raw.title ?? '').trim()
  if (!title) return null
  const createdAt = Number(raw.created_utc ?? 0) * 1000
  if (!createdAt) return null

  return {
    id: String(raw.id),
    subreddit,
    title,
    // Trimmed here rather than in the prompt: the useful part of a postmortem is
    // near the top, and the whole thing would crowd every other post out of the
    // candidate list.
    body: String(raw.selftext ?? '').slice(0, 1500),
    author: String(raw.author ?? 'unknown'),
    ups: Number(raw.ups ?? 0),
    comments: Number(raw.num_comments ?? 0),
    createdAt,
    flair: raw.link_flair_text ? String(raw.link_flair_text) : null,
    url: `https://www.reddit.com${raw.permalink ?? ''}`,
    /** An outbound link is usually a video or image rather than a write-up. */
    isLink: !raw.is_self
  }
}

/**
 * Recent posts from one subreddit.
 *
 * `new` rather than `hot`, deliberately. Hot is already ranked by popularity,
 * and the whole point of this exercise is not to trust that ranking.
 */
export async function fetchSubreddit(
  subreddit: string,
  limit = 100
): Promise<{ ok: true; posts: RedditPost[] } | { ok: false; error: string }> {
  const token = await getToken()
  if (!token.ok) return { ok: false, error: token.error }

  try {
    const response = await fetch(
      `${API}/r/${encodeURIComponent(subreddit)}/new?limit=${Math.min(100, limit)}&raw_json=1`,
      { headers: { Authorization: `Bearer ${token.token}`, 'User-Agent': USER_AGENT } }
    )
    if (response.status === 429) {
      return { ok: false, error: 'Reddit rate-limited the request; try again in a minute.' }
    }
    if (response.status === 403 || response.status === 404) {
      return { ok: false, error: `r/${subreddit} is private, banned or misspelled.` }
    }
    if (!response.ok) return { ok: false, error: `r/${subreddit} returned ${response.status}.` }

    const data = (await response.json()) as any
    const children: any[] = data?.data?.children ?? []
    const posts = children
      .map((c) => normalise(c?.data, subreddit))
      .filter((p): p is RedditPost => p !== null)
    return { ok: true, posts }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Could not read r/${subreddit}: ${message}` }
  }
}

/** Every subreddit in turn, keeping well inside Reddit's rate limit. */
export async function fetchMany(
  subreddits: string[]
): Promise<{ posts: RedditPost[]; errors: string[] }> {
  const posts: RedditPost[] = []
  const errors: string[] = []
  for (const sub of subreddits) {
    const result = await fetchSubreddit(sub)
    if (result.ok) posts.push(...result.posts)
    else errors.push(result.error)
    await new Promise((r) => setTimeout(r, REQUEST_GAP_MS))
  }
  return { posts, errors }
}
