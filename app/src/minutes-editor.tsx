import { CheckIcon, PlusIcon, XIcon } from '@phosphor-icons/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import type { Minutes } from './api'
import { confirmed, dueChoices, needsCheck, secondsAt, sinceText } from './format'
import { PlayFrom } from './minutes'
import { Button } from './parts'
import { isComposing, Pick, UNKNOWN } from './pick'

type Change = (change: (minutes: Minutes) => Minutes) => void
type Topic = Minutes['topics'][number]
type Undo = { text: string; run: () => void }

const UNDO_MS = 8000

const inserted = <T,>(list: T[], at: number, item: T) => list.toSpliced(at, 0, item)
const without = <T,>(list: T[], at: number) => list.toSpliced(at, 1)
const changed = <T,>(list: T[], at: number, part: Partial<T>) =>
  list.map((item, i) => (i === at ? { ...item, ...part } : item))

/** The minutes, in which every text can be changed in place. */
export function MinutesEditor({ minutes, people, locked, onChange, onPlay }: {
  minutes: Minutes
  /** Who may have to do something. */
  people: string[]
  /** An assistant writes new minutes, which will replace these. */
  locked: boolean
  onChange: Change
  onPlay: (seconds: number) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const [undo, setUndo] = useState<Undo>()
  // The field that a change adds or leads to. It exists only after the next render.
  const next = useRef<string>(undefined)
  useEffect(() => {
    if (!next.current) return
    const field = root.current?.querySelector<HTMLTextAreaElement>(`[data-field="${next.current}"]`)
    next.current = undefined
    field?.focus()
    field?.setSelectionRange(field.value.length, field.value.length)
  })
  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(undefined), UNDO_MS)
    return () => clearTimeout(timer)
  }, [undo])

  const go = (field: string, change: Parameters<Change>[0]) => {
    next.current = field
    onChange(change)
  }
  const remove = (text: string, field: string, change: Parameters<Change>[0], back: Parameters<Change>[0]) => {
    go(field, change)
    setUndo({
      text,
      run: () => {
        setUndo(undefined)
        onChange(back)
      },
    })
  }
  const time = (at: string | null) => {
    const seconds = at ? secondsAt(at) : undefined
    return seconds === undefined ? null : <PlayFrom seconds={seconds} onPlay={onPlay} />
  }

  const setDecision = (i: number, text: string) =>
    onChange((m) => ({ ...m, decisions: changed(m.decisions, i, { text }) }))
  const addDecision = (i: number) =>
    go(`decision-${i}`, (m) => ({ ...m, decisions: inserted(m.decisions, i, { text: '', at: null }) }))
  const dropDecision = (m: Minutes, i: number) => ({ ...m, decisions: without(m.decisions, i) })

  const setTodo = (i: number, part: Partial<Minutes['todos'][number]>) =>
    onChange((m) => ({ ...m, todos: changed(m.todos, i, part) }))
  const addTodo = (i: number) =>
    go(`todo-${i}`, (m) => ({
      ...m,
      todos: inserted(m.todos, i, { what: '', who: UNKNOWN, due: UNKNOWN, at: null, done: false, since: null }),
    }))
  const dropTodo = (m: Minutes, i: number) => ({ ...m, todos: without(m.todos, i) })

  const inTopic = (m: Minutes, i: number, change: (topic: Topic) => Topic) => ({
    ...m,
    topics: m.topics.map((topic, j) => (j === i ? change(topic) : topic)),
  })
  const setPoint = (i: number, j: number, text: string) =>
    onChange((m) => inTopic(m, i, (t) => ({ ...t, points: t.points.with(j, text) })))
  const addPoint = (i: number, j: number) =>
    go(`point-${i}-${j}`, (m) => inTopic(m, i, (t) => ({ ...t, points: inserted(t.points, j, '') })))
  const dropPoint = (m: Minutes, i: number, j: number) =>
    inTopic(m, i, (t) => ({ ...t, points: without(t.points, j) }))

  const names = [...new Set([...people, ...minutes.todos.map((todo) => todo.who)])]
  const who = names.filter((name) => name !== UNKNOWN && !needsCheck(name)).map((name) => ({ label: name, value: name }))
  const due = dueChoices()

  return (
    <div className="minutes-document" ref={root}>
      <CheckBar minutes={minutes} root={root} />
      <Row
        flagged={needsCheck(minutes.overview)}
        locked={locked}
        onConfirm={() => onChange((m) => ({ ...m, overview: confirmed(m.overview) }))}
      >
        <Text
          field="overview"
          label="要点"
          value={minutes.overview}
          locked={locked}
          onChange={(overview) => onChange((m) => ({ ...m, overview }))}
        />
      </Row>

      <h2>決まったこと</h2>
      {locked && minutes.decisions.length === 0 && <p className="facts">ありません</p>}
      <ul className="lines">
        {minutes.decisions.map((decision, i) => (
          <li key={i}>
            <Row
              name={`決まったこと ${i + 1}`}
              time={time(decision.at)}
              flagged={needsCheck(decision.text)}
              locked={locked}
              onConfirm={() => setDecision(i, confirmed(decision.text))}
              onRemove={() =>
                remove(
                  '決まったことを消しました',
                  `decision-${Math.max(0, i - 1)}`,
                  (m) => dropDecision(m, i),
                  (m) => ({ ...m, decisions: inserted(m.decisions, i, decision) }),
                )
              }
            >
              <Text
                field={`decision-${i}`}
                label={`決まったこと ${i + 1}`}
                value={decision.text}
                placeholder="決まったことを書く"
                locked={locked}
                onChange={(text) => setDecision(i, text)}
                onEnter={() => addDecision(i + 1)}
                onEmpty={() => go(`decision-${Math.max(0, i - 1)}`, (m) => dropDecision(m, i))}
              />
            </Row>
          </li>
        ))}
      </ul>
      {!locked && <AddButton onClick={() => addDecision(minutes.decisions.length)}>決まったことを足す</AddButton>}

      <h2>やること</h2>
      {locked && minutes.todos.length === 0 && <p className="facts">ありません</p>}
      {minutes.todos.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">やること</th>
              <th scope="col">担当</th>
              <th scope="col">期限</th>
              <th scope="col">
                <span className="hidden">時刻と操作</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {minutes.todos.map((todo, i) => {
              const flagged = [todo.what, todo.who, todo.due].some(needsCheck)
              return (
                <tr key={i} data-check={flagged || undefined} className={todo.done ? 'done' : undefined}>
                  <td>
                    <div className="todo">
                      <input
                        type="checkbox"
                        aria-label={`やること ${i + 1} は済んだ`}
                        title="済んだ"
                        checked={todo.done}
                        disabled={locked}
                        onChange={(e) => setTodo(i, { done: e.target.checked })}
                      />
                      <Text
                      field={`todo-${i}`}
                      label={`やること ${i + 1}`}
                      value={todo.what}
                      placeholder="やることを書く"
                      locked={locked}
                      onChange={(what) => setTodo(i, { what })}
                      onEnter={() => addTodo(i + 1)}
                      onEmpty={() => go(`todo-${Math.max(0, i - 1)}`, (m) => dropTodo(m, i))}
                      />
                    </div>
                    {todo.since !== null && <p className="facts since">{sinceText(todo.since)}</p>}
                  </td>
                  <td>
                    <Pick label="担当" value={todo.who} choices={who} disabled={locked} onChange={(v) => setTodo(i, { who: v })} />
                  </td>
                  <td>
                    <Pick
                      label="期限"
                      value={todo.due}
                      choices={due}
                      withDate
                      disabled={locked}
                      onChange={(v) => setTodo(i, { due: v })}
                    />
                  </td>
                  <td>
                    <Tools
                      name={`やること ${i + 1}`}
                      time={time(todo.at)}
                      flagged={flagged}
                      locked={locked}
                      onConfirm={() =>
                        setTodo(i, { what: confirmed(todo.what), who: confirmed(todo.who), due: confirmed(todo.due) })
                      }
                      onRemove={() =>
                        remove(
                          'やることを消しました',
                          `todo-${Math.max(0, i - 1)}`,
                          (m) => dropTodo(m, i),
                          (m) => ({ ...m, todos: inserted(m.todos, i, todo) }),
                        )
                      }
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {!locked && <AddButton onClick={() => addTodo(minutes.todos.length)}>やることを足す</AddButton>}

      <h2>話したこと</h2>
      {minutes.topics.map((topic, i) => (
        <section key={i}>
          <Row
            name={`話題 ${i + 1}`}
            time={time(topic.at)}
            flagged={needsCheck(topic.title)}
            locked={locked}
            onConfirm={() => onChange((m) => inTopic(m, i, (t) => ({ ...t, title: confirmed(t.title) })))}
            onRemove={() =>
              remove(
                '話題を消しました',
                `topic-${Math.max(0, i - 1)}`,
                (m) => ({ ...m, topics: without(m.topics, i) }),
                (m) => ({ ...m, topics: inserted(m.topics, i, topic) }),
              )
            }
          >
            <h3>
              <Text
                field={`topic-${i}`}
                label={`話題 ${i + 1}`}
                value={topic.title}
                placeholder="話題を書く"
                locked={locked}
                onChange={(title) => onChange((m) => inTopic(m, i, (t) => ({ ...t, title })))}
                onEnter={() => addPoint(i, 0)}
              />
            </h3>
          </Row>
          <ul className="points">
            {topic.points.map((point, j) => (
              <li key={j}>
                <Row
                  name={`話題 ${i + 1} の ${j + 1} 行目`}
                  flagged={needsCheck(point)}
                  locked={locked}
                  onConfirm={() => setPoint(i, j, confirmed(point))}
                  onRemove={() =>
                    remove(
                      '話したことを消しました',
                      j > 0 ? `point-${i}-${j - 1}` : `topic-${i}`,
                      (m) => dropPoint(m, i, j),
                      (m) => inTopic(m, i, (t) => ({ ...t, points: inserted(t.points, j, point) })),
                    )
                  }
                >
                  <Text
                    field={`point-${i}-${j}`}
                    label={`話題 ${i + 1} の ${j + 1} 行目`}
                    value={point}
                    placeholder="話したことを書く"
                    locked={locked}
                    onChange={(text) => setPoint(i, j, text)}
                    onEnter={() => addPoint(i, j + 1)}
                    onEmpty={() => go(j > 0 ? `point-${i}-${j - 1}` : `topic-${i}`, (m) => dropPoint(m, i, j))}
                  />
                </Row>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!locked && (
        <AddButton
          onClick={() =>
            go(`topic-${minutes.topics.length}`, (m) => ({
              ...m,
              topics: [...m.topics, { title: '', points: [], at: null }],
            }))
          }
        >
          話題を足す
        </AddButton>
      )}
      {undo && (
        <div className="toast" role="status">
          <span>{undo.text}</span>
          <button type="button" onClick={undo.run}>
            元に戻す
          </button>
        </div>
      )}
    </div>
  )
}

/** Leads through the places of which the assistant was not sure. */
function CheckBar({ minutes, root }: { minutes: Minutes; root: { current: HTMLElement | null } }) {
  const last = useRef<Element>(undefined)
  const count = [
    minutes.overview,
    ...minutes.decisions.map((d) => d.text),
    ...minutes.todos.map((t) => [t.what, t.who, t.due].find(needsCheck) ?? ''),
    ...minutes.topics.flatMap((t) => [t.title, ...t.points]),
  ].filter(needsCheck).length
  if (count === 0) return null
  const goOn = () => {
    const places = [...(root.current?.querySelectorAll('[data-check]') ?? [])]
    const place = places[(places.indexOf(last.current as Element) + 1) % places.length]
    if (!place) return
    last.current = place
    place.scrollIntoView({ block: 'center' })
    place.querySelector<HTMLElement>('textarea')?.focus({ preventScroll: true })
  }
  return (
    <div className="check-bar">
      <p aria-live="polite">AI が自信のないところが {count} か所あります。時刻を押すと、音声で確かめられます</p>
      <Button onClick={goOn}>順に見る</Button>
    </div>
  )
}

/** A text, and what can be done with it at the right. */
function Row({ children, ...tools }: { children: ReactNode } & Parameters<typeof Tools>[0]) {
  return (
    <div className="row" data-check={tools.flagged || undefined}>
      {children}
      <Tools {...tools} />
    </div>
  )
}

function Tools({ name, time, flagged, locked, onConfirm, onRemove }: {
  /** Of what, for those who do not see where the button is. */
  name?: string
  time?: ReactNode
  flagged: boolean
  locked: boolean
  onConfirm: () => void
  onRemove?: () => void
}) {
  return (
    <div className="tools">
      {flagged && !locked && (
        <button type="button" className="confirm" onClick={onConfirm} title="「要確認」の印を消す">
          <CheckIcon size={14} />
          確認した
        </button>
      )}
      {time}
      {onRemove && !locked && (
        <button type="button" className="remove" aria-label={`${name}を消す`} title="消す" onClick={onRemove}>
          <XIcon size={14} />
        </button>
      )}
    </div>
  )
}

/** A text of any length that looks like text until it is used. */
function Text({ field, label, value, placeholder, locked, onChange, onEnter, onEmpty }: {
  field: string
  label: string
  value: string
  placeholder?: string
  locked: boolean
  onChange: (text: string) => void
  /** Without it, Enter starts a new line in the text. */
  onEnter?: () => void
  /** Backspace in the empty field. */
  onEmpty?: () => void
}) {
  return (
    <span className={needsCheck(value) ? 'grow doubt' : 'grow'} data-text={`${value || placeholder} `}>
      <textarea
        data-field={field}
        aria-label={label}
        rows={1}
        value={value}
        placeholder={placeholder}
        readOnly={locked}
        onChange={(e) => onChange(onEnter ? e.target.value.replace(/\s*\n\s*/g, ' ') : e.target.value)}
        onKeyDown={(e) => {
          if (locked || isComposing(e)) return
          if (e.key === 'Enter' && onEnter) {
            e.preventDefault()
            if (value.trim()) onEnter()
          } else if (e.key === 'Backspace' && value === '' && onEmpty) {
            e.preventDefault()
            onEmpty()
          }
        }}
      />
    </span>
  )
}

function AddButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="add" onClick={onClick}>
      <PlusIcon size={14} />
      {children}
    </button>
  )
}
