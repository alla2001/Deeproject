import { create } from 'zustand'
import type { TeamMember, TeamProject, TeamState } from '@shared/types'
import { sameProject } from '@shared/teamMatch'

const EMPTY: TeamState = {
  status: 'off',
  error: null,
  me: '',
  relay: null,
  members: [],
  chats: [],
  mine: {},
  keysByProject: {}
}

export const useTeam = create<TeamState>(() => EMPTY)

/** Follow the main process for as long as the window is open. */
export function watchTeam(): () => void {
  const off = window.api.team.onUpdate((state) => useTeam.setState(state))
  void window.api.team.state().then((state) => useTeam.setState(state))
  return off
}

export interface Colleague {
  member: TeamMember
  project: TeamProject
}

/** Teammates who have the same project, as each of them sees it. */
export function colleaguesOn(state: TeamState, projectId: string): Colleague[] {
  const keys = state.keysByProject[projectId]
  if (!keys) return []
  return state.members.flatMap((member) =>
    member.projects.filter((p) => sameProject(p.keys, keys)).map((project) => ({ member, project }))
  )
}

/** Open, or holding Rojo: someone merely sharing a project is not "in" it. */
export const isPresent = ({ project }: Colleague): boolean => project.open || project.rojo !== null

export function describeActivity(project: TeamProject): string {
  const working = project.sessions.filter((s) => s.working).length
  if (working) return working === 1 ? 'prompt running' : `${working} prompts running`
  if (project.sessions.length) return 'Claude idle'
  return project.open ? 'project open' : 'not open'
}

export function lastPrompt(project: TeamProject): { text: string; at: number } | null {
  const latest = project.sessions
    .filter((s) => s.lastPrompt && s.promptAt)
    .sort((a, b) => b.promptAt! - a.promptAt!)[0]
  return latest ? { text: latest.lastPrompt!, at: latest.promptAt! } : null
}

export function ago(at: number): string {
  const minutes = Math.floor((Date.now() - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.floor(hours / 24)
  return days === 1 ? 'yesterday' : `${days} days ago`
}
