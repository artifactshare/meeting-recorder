import { CheckIcon, CopyIcon, WarningCircleIcon } from '@phosphor-icons/react'
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from 'react'

import { type Meeting, type Notes, loadNotes, saveNotes } from './api'
import { titleOf } from './format'

type Look = 'plain' | 'primary' | 'danger' | 'ghost'

export function Button({ look = 'plain', size, ...props }: ComponentProps<'button'> & { look?: Look; size?: 'large' | 'icon' }) {
  return <button type="button" className={['button', look, size].filter(Boolean).join(' ')} {...props} />
}

export function CopyButton({ label, text, look, size, disabled }: {
  label: string
  text: () => string
  look?: Look
  /** `icon` shows no words, so the label becomes a hint. */
  size?: 'large' | 'icon'
  disabled?: boolean
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 3000)
    return () => clearTimeout(timer)
  }, [state])
  const copy = () =>
    navigator.clipboard.writeText(text()).then(
      () => setState('copied'),
      () => setState('failed'),
    )
  const answers = { idle: label, copied: 'コピーしました', failed: 'コピーできません' }
  const icons = { idle: <CopyIcon />, copied: <CheckIcon />, failed: <WarningCircleIcon /> }
  if (size === 'icon') {
    return (
      <>
        <Button look={look} size={size} aria-label={label} title={answers[state]} onClick={copy} disabled={disabled}>
          {icons[state]}
        </Button>
        <span className={state === 'failed' ? 'attention' : 'hidden'} role="status">
          {state !== 'idle' && answers[state]}
        </span>
      </>
    )
  }
  return (
    <Button look={look} size={size} onClick={copy} disabled={disabled}>
      {/* All answers lie on top of each other, so that the button keeps its width. */}
      <span className="answers">
        {(['idle', 'copied', 'failed'] as const).map((name) => (
          <span key={name} aria-hidden={name !== state}>
            {icons[name]}
            {answers[name]}
          </span>
        ))}
      </span>
      <span className="hidden" role="status">
        {state !== 'idle' && answers[state]}
      </span>
    </Button>
  )
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="error-note">
      <WarningCircleIcon />
      <span>{children}</span>
    </p>
  )
}

const SAVE_AFTER_MS = 400

/** Writes the latest value to disk while the user types, and at the latest when the screen is left. */
export function useAutosave<T>(save: (value: T) => Promise<void>) {
  const [error, setError] = useState<string>()
  const unsaved = useRef<T>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const flush = useRef(async () => {
    clearTimeout(timer.current)
    const next = unsaved.current
    if (next === undefined) return
    unsaved.current = undefined
    try {
      await save(next)
      setError(undefined)
    } catch (e) {
      unsaved.current ??= next
      setError(String(e))
    }
  }).current
  useEffect(() => () => void flush(), [flush])

  const queue = (value: T) => {
    unsaved.current = value
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, SAVE_AFTER_MS)
  }
  return { queue, flush, error }
}

/** The title and memo of a meeting. */
export function useNotes(id: number) {
  const [notes, setNotes] = useState<Notes>()
  const [unread, setUnread] = useState<string>()
  const { queue, error } = useAutosave((next: Notes) => saveNotes(id, next))

  useEffect(() => {
    let current = true
    loadNotes(id).then(
      (loaded) => current && setNotes(loaded),
      (e) => current && setUnread(String(e)),
    )
    return () => {
      current = false
    }
  }, [id])

  const change = (part: Partial<Notes>) => {
    if (!notes) return
    const next = { ...notes, ...part }
    setNotes(next)
    queue(next)
  }

  return { notes, change, error: error ?? unread }
}

/** The title of the screen, which the user can change in place. */
export function TitleField({ notes, meeting, onChange }: {
  notes: Notes | undefined
  meeting: Meeting
  onChange: (title: string) => void
}) {
  return (
    <h1 className="title-field">
      <input
        aria-label="会議の名前"
        value={notes?.title ?? meeting.title}
        placeholder={titleOf({ ...meeting, title: '' })}
        disabled={!notes}
        onChange={(e) => onChange(e.target.value)}
      />
    </h1>
  )
}

export function MemoField({ notes, onChange, error }: {
  notes: Notes | undefined
  onChange: (memo: string) => void
  error: string | undefined
}) {
  return (
    <>
      <textarea
        className="memo"
        aria-label="メモ"
        value={notes?.memo ?? ''}
        placeholder="決まったことや、あとで確かめたいこと"
        disabled={!notes}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && <ErrorNote>メモを保存できませんでした。PC の空き容量を確かめてください</ErrorNote>}
    </>
  )
}
