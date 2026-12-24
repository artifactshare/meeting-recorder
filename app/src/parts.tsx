import { ArrowLeftIcon, CheckIcon, CopyIcon, PencilSimpleIcon } from '@phosphor-icons/react'
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from 'react'

import { type Notes, loadNotes, saveNotes } from './api'

type Look = 'plain' | 'primary' | 'danger'

export function Button({ look = 'plain', ...props }: ComponentProps<'button'> & { look?: Look }) {
  return <button type="button" className={`button ${look}`} {...props} />
}

export function CopyButton({ label, text, look, disabled }: {
  label: string
  text: () => string
  look?: Look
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
  return (
    <Button look={look} onClick={copy} disabled={disabled}>
      {state === 'copied' ? <CheckIcon /> : <CopyIcon />}
      <span aria-live="polite">
        {state === 'copied' ? 'コピーしました' : state === 'failed' ? 'コピーできませんでした' : label}
      </span>
    </Button>
  )
}

export function TopBar({ onBack, backLabel = '会議の一覧', title, children }: {
  onBack: () => void
  backLabel?: string
  title?: string
  children?: ReactNode
}) {
  return (
    <header className="top-bar">
      <Button look="plain" onClick={onBack}>
        <ArrowLeftIcon />
        {backLabel}
      </Button>
      {title && <span className="top-bar-title">{title}</span>}
      <div className="top-bar-actions">{children}</div>
    </header>
  )
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="error-note">
      {children}
    </p>
  )
}

const SAVE_AFTER_MS = 400

/** The title and memo of a meeting, written to disk while the user types. */
export function useNotes(id: number) {
  const [notes, setNotes] = useState<Notes>()
  const [error, setError] = useState<string>()
  const unsaved = useRef<Notes>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const flush = useRef(async () => {
    clearTimeout(timer.current)
    const next = unsaved.current
    if (!next) return
    unsaved.current = undefined
    try {
      await saveNotes(id, next)
      setError(undefined)
    } catch (e) {
      unsaved.current ??= next
      setError(String(e))
    }
  }).current

  useEffect(() => {
    let current = true
    loadNotes(id).then(
      (loaded) => current && setNotes(loaded),
      (e) => current && setError(String(e)),
    )
    return () => {
      current = false
      void flush()
    }
  }, [id, flush])

  const change = (part: Partial<Notes>) => {
    if (!notes) return
    const next = { ...notes, ...part }
    setNotes(next)
    unsaved.current = next
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, SAVE_AFTER_MS)
  }

  return { notes, change, error }
}

export function TitleField({ notes, fallback, onChange }: {
  notes: Notes | undefined
  fallback: string
  onChange: (title: string) => void
}) {
  return (
    <label className="title-field">
      <input
        aria-label="会議の名前"
        value={notes?.title ?? ''}
        placeholder={fallback}
        disabled={!notes}
        onChange={(e) => onChange(e.target.value)}
      />
      <PencilSimpleIcon />
    </label>
  )
}

export function MemoField({ notes, onChange, error }: {
  notes: Notes | undefined
  onChange: (memo: string) => void
  error: string | undefined
}) {
  return (
    <div className="memo">
      <label htmlFor="memo">メモ</label>
      <textarea
        id="memo"
        value={notes?.memo ?? ''}
        placeholder="決まったことや、あとで確かめたいこと"
        disabled={!notes}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && <ErrorNote>メモを保存できませんでした。PC の空き容量を確かめてください</ErrorNote>}
    </div>
  )
}
