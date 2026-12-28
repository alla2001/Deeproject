/*
  Recognising the same project on two machines. Keys are "kind:value"; the
  strongest kind both sides have settles it, so two different repositories that
  happen to share a folder name are not taken for one another.
*/
const KINDS = ['key', 'git', 'roblox', 'name']

export function sameProject(a: string[], b: string[]): boolean {
  for (const kind of KINDS) {
    const left = a.find((k) => k.startsWith(`${kind}:`))
    const right = b.find((k) => k.startsWith(`${kind}:`))
    if (left && right) return left === right
  }
  return false
}
