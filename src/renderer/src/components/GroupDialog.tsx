import { useState } from 'react'
import { useStore } from '../state'
import { Field, Modal } from './ui'

/**
 * Name a group: a new one (optionally starting with a project in it), or an
 * existing one being renamed.
 */
export function GroupDialog({
  groupId,
  projectId
}: {
  groupId?: string
  projectId?: string
}): JSX.Element {
  const group = useStore((s) => s.groups.find((g) => g.id === groupId))
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const createGroup = useStore((s) => s.createGroup)
  const renameGroup = useStore((s) => s.renameGroup)
  const close = useStore((s) => s.setModal)

  const [name, setName] = useState(group?.name ?? '')
  const trimmed = name.trim()

  function save(): void {
    if (!trimmed) return
    if (group) renameGroup(group.id, trimmed)
    else createGroup(trimmed, project?.id)
    close(null)
  }

  const title = group
    ? `Rename “${group.name}”`
    : project
      ? `New group with ${project.name}`
      : 'New group'

  return (
    <Modal
      title={title}
      onClose={() => close(null)}
      footer={
        <>
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button className="btn btn--primary" disabled={!trimmed} onClick={save}>
            {group ? 'Rename' : 'Create'}
          </button>
        </>
      }
    >
      <Field label="Group name">
        <input
          autoFocus
          value={name}
          placeholder="e.g. Roblox, Arma, Clients"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save()
          }}
        />
      </Field>
      {!group && (
        <p className="muted">
          Drag projects onto the group to put them in it, or right-click a project and pick the group
          from its menu.
        </p>
      )}
    </Modal>
  )
}
