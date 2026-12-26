import { useEffect, useState } from 'react'

import { type Meeting, type Notes, type Todo, loadNotes, openTodos } from './api'
import { sinceText, startedAt, titleOf } from './format'

type Followed = {
  /** What was still to do after that meeting. */
  todos: Todo[]
  speakers: string[]
}
const NOTHING: Followed = { todos: [], speakers: [] }

/** What the meeting takes over from the one that it continues. Not there until it is loaded. */
export function useFollowed(notes: Notes | undefined): Followed | undefined {
  const [loaded, setLoaded] = useState<Followed & { id: number }>()
  const id = notes?.follows
  useEffect(() => {
    if (!id) return
    let current = true
    Promise.all([openTodos(id), loadNotes(id)])
      .then(([todos, { speakers }]) => ({ todos, speakers: speakers.filter((name) => name.trim()) }))
      .catch((e) => {
        console.error(e)
        return NOTHING
      })
      .then((followed) => current && setLoaded({ id, ...followed }))
    return () => {
      current = false
    }
  }, [id])
  if (!notes) return undefined
  if (!id) return NOTHING
  return loaded?.id === id ? loaded : undefined
}

/** Lets the user say which meeting this one continues. */
export function FollowField({ meeting, meetings, notes, onChange }: {
  meeting: Meeting
  meetings: Meeting[]
  notes: Notes | undefined
  onChange: (part: Pick<Notes, 'follows' | 'title'>) => void
}) {
  const earlier = meetings.filter((m) => m.id < meeting.id && m.status.state === 'transcribed')
  if (!notes || earlier.length === 0) return null
  const choose = (follows: number | null) => {
    const title = earlier.find((m) => m.id === follows)?.title ?? ''
    onChange({ follows, title: notes.title.trim() ? notes.title : title })
  }
  // A meeting that was deleted is no longer among them.
  const chosen = earlier.some((m) => m.id === notes.follows) ? String(notes.follows) : ''
  return (
    <label className="follow">
      <span>前回の会議</span>
      <select value={chosen} onChange={(e) => choose(Number(e.target.value) || null)}>
        <option value="">なし</option>
        {earlier.map((m) => (
          <option key={m.id} value={m.id}>
            {m.title.trim() ? `${startedAt(m.id)} ${titleOf(m)}` : startedAt(m.id)}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Something to go through during the meeting. */
export function OpenTodos({ todos }: { todos: Todo[] }) {
  if (todos.length === 0) return null
  return (
    <section className="open-todos">
      <h2>前回までのやること</h2>
      <ul>
        {todos.map((todo, i) => (
          <li key={i}>
            <span>{todo.what}</span>
            <span className="facts">
              担当 {todo.who}、期限 {todo.due}
              {todo.since !== null && `、${sinceText(todo.since)}`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
