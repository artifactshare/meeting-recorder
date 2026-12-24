import { PlusIcon } from '@phosphor-icons/react'

import type { Meeting } from './api'
import { groups, listFacts, titleOf } from './format'

/** All meetings, at the left of every screen but the one that records. */
export function Sidebar({ meetings, openId, onOpen }: {
  meetings: Meeting[]
  openId: number | undefined
  onOpen: (id: number | undefined) => void
}) {
  return (
    <nav className="sidebar" aria-label="会議">
      <button
        type="button"
        className="sidebar-new"
        aria-current={openId === undefined ? 'page' : undefined}
        onClick={() => onOpen(undefined)}
      >
        <PlusIcon />
        新しい会議
      </button>
      {groups(meetings).map(([name, members]) => (
        <section key={name}>
          <h2>{name}</h2>
          <ul>
            {members.map((meeting) => (
              <li key={meeting.id}>
                <button
                  type="button"
                  aria-current={meeting.id === openId ? 'page' : undefined}
                  onClick={() => onOpen(meeting.id)}
                >
                  <span className="sidebar-title">{titleOf(meeting)}</span>
                  <Facts meeting={meeting} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  )
}

function Facts({ meeting }: { meeting: Meeting }) {
  if (meeting.failure) return <span className="sidebar-facts attention">文字にできませんでした</span>
  switch (meeting.status.state) {
    case 'transcribed':
      return <span className="sidebar-facts">{listFacts(meeting)}</span>
    case 'transcribing':
      return <span className="sidebar-facts">文字起こし中 {Math.round(meeting.status.progress * 100)}%</span>
    default:
      return <span className="sidebar-facts">文字起こしの順番待ち</span>
  }
}
