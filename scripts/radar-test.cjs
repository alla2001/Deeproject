/**
 * Checks the half of the radar that is arithmetic.
 *
 *   node scripts/radar-test.cjs
 *
 * The model's judgement cannot be unit-tested, but everything leading up to it
 * can: which posts are recent enough, which are moving rather than merely large,
 * which are the same post twice, and whether the digest that comes back keeps
 * its numbers honest. Runs under plain node — none of this touches Electron.
 */
const { execFileSync } = require('node:child_process')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const outDir = join(root, 'node_modules', '.cache', 'radar-test')
mkdirSync(outDir, { recursive: true })
writeFileSync(
  join(outDir, 'tsconfig.json'),
  JSON.stringify({
    compilerOptions: {
      outDir,
      rootDir: join(root, 'src'),
      module: 'commonjs',
      target: 'es2022',
      moduleResolution: 'node',
      skipLibCheck: true,
      esModuleInterop: true,
      strict: true,
      baseUrl: root,
      paths: { '@shared/*': ['src/shared/*'] },
      typeRoots: [join(root, 'node_modules', '@types')],
      types: ['node']
    },
    files: [join(root, 'src', 'main', 'radarScore.ts')]
  })
)
execFileSync(
  process.execPath,
  [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(outDir, 'tsconfig.json')],
  { stdio: 'inherit', cwd: root }
)
const { shortlist, heat } = require(join(outDir, 'main', 'radarScore.js'))

let failures = 0
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : ` (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`}`
  )
}

const NOW = 1_700_000_000_000
const hoursAgo = (h) => NOW - h * 3_600_000

function post(over) {
  return {
    id: Math.random().toString(36).slice(2),
    subreddit: 'gamedev',
    title: 'a post about something',
    body: '',
    author: 'someone',
    ups: 100,
    comments: 10,
    createdAt: hoursAgo(6),
    flair: null,
    url: 'https://reddit.com/x',
    isLink: false,
    ...over
  }
}

const opts = { lookbackHours: 36, limit: 50, now: NOW }

console.log('what is moving beats what is merely large:')
const settled = post({ id: 'settled', title: 'settled thread', ups: 3000, comments: 40, createdAt: hoursAgo(30) })
const climbing = post({ id: 'climbing', title: 'climbing thread', ups: 300, comments: 120, createdAt: hoursAgo(2) })
check('the newer, faster post outranks the bigger one', heat(climbing, NOW) > heat(settled, NOW), true)

const ranked = shortlist([settled, climbing], opts).candidates
check('and comes first in the shortlist', ranked[0].id, 'climbing')

console.log('\nconversation counts for more than agreement:')
const voted = post({ id: 'voted', title: 'everyone agreed', ups: 800, comments: 5, createdAt: hoursAgo(4) })
const argued = post({ id: 'argued', title: 'everyone argued', ups: 300, comments: 200, createdAt: hoursAgo(4) })
check('the argument outranks the applause', heat(argued, NOW) > heat(voted, NOW), true)

console.log('\nthe obvious noise never reaches the model:')
const cases = [
  ['a weekly thread', post({ title: 'Weekly Discussion Thread' })],
  ['a megathread', post({ title: 'Screenshot Saturday Megathread' })],
  ['a job ad', post({ title: '[Hiring] Unity dev for a small project' })],
  ['a team-wanted post', post({ title: 'Looking for a programmer to join my team' })],
  ['a post nobody touched', post({ ups: 1, comments: 0 })],
  ['anything older than the window', post({ createdAt: hoursAgo(50) })]
]
for (const [label, p] of cases) {
  check(`${label} is dropped`, shortlist([p], opts).candidates.length, 0)
}

// A clip of a mechanic is a screenshot post with an empty body, and it is
// exactly what a radar looking for ideas is after. Dropping visual posts for
// having no text threw away the payload, so they now reach the model and are
// judged on their title and on what the comments react to.
console.log('\nvisual posts reach the model rather than being filtered out:')
const discussed = post({ flair: 'Screenshot', ups: 400, comments: 90, createdAt: hoursAgo(3) })
check('one people are talking under is kept', shortlist([discussed], opts).candidates.length, 1)
const quiet = post({ flair: 'Video', ups: 260, comments: 4, createdAt: hoursAgo(3) })
const quietOut = shortlist([quiet], opts).candidates
check('and so is a quiet one, since the clip is the point', quietOut.length, 1)
check('with its flair passed along', quietOut[0].flair, 'Video')

console.log('\nthe same story in three subreddits appears once:')
const crossposts = [
  post({ id: 'a', subreddit: 'gamedev', title: 'Steam is changing how wishlists affect visibility', ups: 400, comments: 90, createdAt: hoursAgo(3) }),
  post({ id: 'b', subreddit: 'IndieDev', title: 'Steam changing how wishlists affect visibility', ups: 900, comments: 200, createdAt: hoursAgo(3) }),
  post({ id: 'c', subreddit: 'gamedesign', title: 'Wishlists affect visibility on Steam, changing', ups: 120, comments: 20, createdAt: hoursAgo(3) }),
  post({ id: 'other', title: 'A completely unrelated postmortem about audio design', ups: 300, comments: 80, createdAt: hoursAgo(3) })
]
const deduped = shortlist(crossposts, opts).candidates
check('three copies become one', deduped.filter((c) => 'abc'.includes(c.id)).length, 1)
check('the busiest copy is the one kept', deduped.find((c) => 'abc'.includes(c.id)).id, 'b')
check('the unrelated post is untouched', deduped.some((c) => c.id === 'other'), true)

console.log('\nthe numbers handed over are the ones a model needs:')
const one = shortlist([post({ ups: 240, comments: 60, createdAt: hoursAgo(4) })], opts).candidates[0]
check('age in hours', one.ageHours, 4)
check('upvotes per hour', one.upsPerHour, 60)
check('comments per hour', one.commentsPerHour, 15)
check('comments per upvote', one.discussionRatio, 0.25)

console.log('\nthe cap is respected:')
// Genuinely different subjects, not the same sentence numbered — otherwise the
// deduplication correctly collapses them and the cap is never exercised.
const SUBJECTS = [
  'shader compilation stutter',
  'wishlist conversion after a festival',
  'controller rebinding on console',
  'procedural dungeon corridors',
  'ragdoll physics jitter',
  'audio occlusion in caves',
  'save migration between versions',
  'lightmap bake times',
  'netcode rollback tuning',
  'inventory drag and drop',
  'crowd pathfinding cost',
  'localisation string growth',
  'texture streaming budget',
  'daily retention after tutorial',
  'gacha pity mechanics',
  'terrain LOD popping',
  'input latency on mobile',
  'boss telegraph readability',
  'store page capsule testing',
  'refund rate after launch'
]
const many = SUBJECTS.flatMap((subject, i) => [
  post({ id: `p${i}a`, title: `Solving ${subject} the hard way`, ups: 100 + i * 3, createdAt: hoursAgo(3) }),
  post({ id: `p${i}b`, title: `Numbers from six months of ${subject}`, ups: 101 + i * 3, createdAt: hoursAgo(3) })
])
const capped = shortlist(many, { ...opts, limit: 10 })
check('only the cap is handed over', capped.candidates.length, 10)
check('and the total considered is reported honestly', capped.considered, 40)
check('highest heat first', capped.candidates[0].id, 'p19b')

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
