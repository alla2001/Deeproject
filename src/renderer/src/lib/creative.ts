import { create } from 'zustand'
import type { CreativeAnswer, CreativeDelivery, CreativeItem } from '@shared/types'

/*
  Claude's creative questions, as the sessions show them. Drafts are kept as
  they are typed: a half-written answer survives switching tabs and restarting.
*/

const DRAFTS = 'deeproject.creative.drafts'

interface CreativeStore {
  items: Record<string, CreativeItem[]>
  drafts: Record<string, string>
  /** Projects whose open questions were put off, until a new one is asked. */
  later: Record<string, boolean>
  /** Terminals showing the past decisions. */
  history: Record<string, boolean>
  /** How the last answers sent from a terminal will reach Claude. */
  sent: Record<string, CreativeDelivery>
}

function savedDrafts(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(DRAFTS) ?? '{}') as Record<string, string>
  } catch {
    return {}
  }
}

export const useCreative = create<CreativeStore>(() => ({
  items: {},
  drafts: savedDrafts(),
  later: {},
  history: {},
  sent: {}
}))

const NONE: CreativeItem[] = []

export function openQuestions(items: CreativeItem[] | undefined): CreativeItem[] {
  return items?.filter((i) => i.status === 'open') ?? NONE
}

export function watchCreative(): () => void {
  const off = window.api.creative.onChange(({ projectId, items }) =>
    useCreative.setState((s) => {
      const known = new Set(s.items[projectId]?.map((i) => i.id))
      const isNew = openQuestions(items).some((i) => !known.has(i.id))
      return {
        items: { ...s.items, [projectId]: items },
        later: isNew ? { ...s.later, [projectId]: false } : s.later
      }
    })
  )
  void window.api.creative.all().then((all) => {
    // Anything that arrived by event in the meantime is newer.
    useCreative.setState((s) => ({ items: { ...all, ...s.items } }))
    // Drafts for questions that are gone have nowhere to be shown.
    const open = new Set(Object.values(all).flatMap(openQuestions).map((i) => i.id))
    setDrafts(Object.fromEntries(Object.entries(useCreative.getState().drafts).filter(([id]) => open.has(id))))
  })
  return off
}

function setDrafts(drafts: Record<string, string>): void {
  useCreative.setState({ drafts })
  localStorage.setItem(DRAFTS, JSON.stringify(drafts))
}

export function setDraft(id: string, text: string): void {
  setDrafts({ ...useCreative.getState().drafts, [id]: text })
}

export async function sendAnswers(projectId: string, terminalId: string, answers: CreativeAnswer[]): Promise<void> {
  const delivery = await window.api.creative.answer(projectId, terminalId, answers)
  const drafts = { ...useCreative.getState().drafts }
  for (const { id } of answers) delete drafts[id]
  setDrafts(drafts)
  useCreative.setState((s) => ({ sent: { ...s.sent, [terminalId]: delivery } }))
}
