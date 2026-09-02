import type { RedditCandidate, RedditPost } from '@shared/types'

/**
 * Chooses which posts are worth a model's attention.
 *
 * Nothing here decides what is *interesting* — that judgement needs to read the
 * post, and it comes later. This stage does the part arithmetic is actually
 * good at: how fast something is moving for its age, whether anyone is talking
 * or just voting, and which posts are the same post twice. Getting a few
 * hundred posts down to a hundred candidates is what makes the expensive pass
 * affordable, and doing it by velocity rather than score is the first place
 * "popular" and "worth reading" come apart.
 */

/** Below this a post has not had time to show a trend, however good it is. */
const MIN_AGE_HOURS = 0.5
/** Ignore anything with no traction at all; there are thousands of them. */
const MIN_ENGAGEMENT = 3

/**
 * Titles that are almost always noise, whatever their score.
 *
 * Kept deliberately short. Every pattern here is a post a model never gets to
 * judge, so it only holds cases that are noise by construction — a weekly
 * thread, a job ad — rather than anything that merely looks unpromising.
 */
const NOISE_TITLE = [
  /^(daily|weekly|monthly)\s/i,
  /megathread/i,
  /^\[?(hiring|for hire|paid|rev-?share)\]?/i,
  /^who'?s hiring/i,
  /looking for (a )?(team|artist|programmer|composer|partner)/i
]

/**
 * Posts with nothing to read.
 *
 * These are no longer dropped. A clip of a mechanic is a screenshot post with
 * an empty body, and it is precisely what a radar looking for ideas is after —
 * dropping it for having no text was throwing away the payload. Heat still
 * decides whether one is interesting enough to reach the model, and the flair
 * is passed along so it knows it is judging a video by its title and the
 * reaction to it.
 */

function normaliseTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Word overlap, for spotting the same story posted to three subreddits. */
function similarity(a: string, b: string): number {
  const wordsA = new Set(a.split(' ').filter((w) => w.length > 3))
  const wordsB = new Set(b.split(' ').filter((w) => w.length > 3))
  if (wordsA.size === 0 || wordsB.size === 0) return 0
  let shared = 0
  for (const w of wordsA) if (wordsB.has(w)) shared++
  return shared / Math.min(wordsA.size, wordsB.size)
}

export interface ShortlistOptions {
  /** How far back to look. */
  lookbackHours: number
  /** How many candidates to hand the model. */
  limit: number
  now?: number
}

/**
 * Rate of arrival, not total.
 *
 * A day-old post with 900 upvotes is settled; a two-hour-old post with 300 is
 * happening. Only the second is a trend, and only the second is worth being
 * told about today. Comments are weighted well above upvotes because an upvote
 * is agreement and a comment is a conversation, and the conversation is where
 * anything a developer can use actually lives.
 */
export function heat(post: RedditPost, now: number): number {
  const ageHours = Math.max(MIN_AGE_HOURS, (now - post.createdAt) / 3_600_000)
  const upsPerHour = post.ups / ageHours
  const commentsPerHour = post.comments / ageHours
  return upsPerHour + commentsPerHour * 4
}

export function toCandidate(post: RedditPost, now: number): RedditCandidate {
  const ageHours = Math.max(MIN_AGE_HOURS, (now - post.createdAt) / 3_600_000)
  return {
    ...post,
    ageHours: Math.round(ageHours * 10) / 10,
    upsPerHour: Math.round((post.ups / ageHours) * 10) / 10,
    commentsPerHour: Math.round((post.comments / ageHours) * 10) / 10,
    /**
     * Comments per upvote. A high ratio means people are arguing rather than
     * nodding, which is where the useful disagreement is; a very low one is a
     * picture everybody liked and nobody discussed.
     */
    discussionRatio: Math.round((post.comments / Math.max(1, post.ups)) * 100) / 100,
    heat: Math.round(heat(post, now) * 10) / 10
  }
}

/**
 * The shortlist handed to the model: recent, moving, and deduplicated.
 *
 * Returns candidates ordered by heat, plus a count of what was dropped, so the
 * digest can say honestly how much was looked at.
 */
export function shortlist(
  posts: RedditPost[],
  opts: ShortlistOptions
): { candidates: RedditCandidate[]; considered: number; dropped: number } {
  const now = opts.now ?? Date.now()
  const cutoff = now - opts.lookbackHours * 3_600_000

  const kept = posts.filter((post) => {
    if (post.createdAt < cutoff) return false
    if (post.ups + post.comments < MIN_ENGAGEMENT) return false
    if (NOISE_TITLE.some((re) => re.test(post.title))) return false
    return true
  })

  const ranked = [...kept].sort((a, b) => heat(b, now) - heat(a, now))

  // Cross-posts and the same story told twice. Highest heat wins, so the copy
  // that is actually moving is the one that survives.
  const chosen: RedditPost[] = []
  const seen: string[] = []
  for (const post of ranked) {
    const title = normaliseTitle(post.title)
    if (seen.some((s) => similarity(title, s) > 0.6)) continue
    seen.push(title)
    chosen.push(post)
    if (chosen.length >= opts.limit) break
  }

  return {
    candidates: chosen.map((p) => toCandidate(p, now)),
    considered: posts.length,
    dropped: posts.length - chosen.length
  }
}
