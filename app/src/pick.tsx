import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react'

import { dayName, needsCheck } from './format'

export type Choice = { label: string; value: string }

/** The Enter that ends a conversion of Japanese input is not meant for the app. */
export const isComposing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229

/** Shows a short value. A click opens a field for it, with likely values below. */
export function Pick({ label, value, choices, withDate, disabled, onChange }: {
  label: string
  value: string
  choices: Choice[]
  /** Offers a calendar too. */
  withDate?: boolean
  disabled: boolean
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const close = (next?: string) => {
    if (!open) return
    setOpen(false)
    if (next !== undefined && next.trim() !== value) onChange(next.trim() || UNKNOWN)
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        className={value === UNKNOWN ? 'pick unknown' : needsCheck(value) ? 'pick doubt' : 'pick'}
        aria-label={`${label}、${value}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {value}
      </button>
      {open && (
        <Panel
          label={label}
          value={value === UNKNOWN ? '' : value}
          choices={[...choices, { label: UNKNOWN, value: UNKNOWN }].filter((choice) => choice.value !== value)}
          withDate={withDate}
          anchor={button}
          onClose={close}
        />
      )}
    </>
  )
}

export const UNKNOWN = '未定'

function Panel({ label, value, choices, withDate, anchor, onClose }: {
  label: string
  value: string
  choices: Choice[]
  withDate: boolean | undefined
  anchor: { current: HTMLButtonElement | null }
  /** Without a value, nothing changes. */
  onClose: (value?: string) => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const draft = useRef(value)
  const [text, setText] = useState(value)
  const write = (next: string) => {
    draft.current = next
    setText(next)
  }
  const left = useRef(false)
  const finish = (next?: string) => {
    // The focus leaves for the button, which must not count as going on elsewhere.
    left.current = true
    anchor.current?.focus({ preventScroll: true })
    onClose(next)
  }
  const latest = useRef(onClose)
  latest.current = onClose

  useLayoutEffect(() => {
    const box = panel.current
    const from = anchor.current?.getBoundingClientRect()
    if (!box || !from) return
    const GAP = 4
    const EDGE = 8
    box.showPopover()
    const below = from.bottom + GAP
    const fits = below + box.offsetHeight <= innerHeight - EDGE
    box.style.top = `${fits ? below : Math.max(EDGE, from.top - GAP - box.offsetHeight)}px`
    box.style.left = `${Math.max(EDGE, Math.min(from.left, innerWidth - box.offsetWidth - EDGE))}px`
    box.querySelector('input')?.select()
    // Like every other field, it keeps what was typed when the user goes on elsewhere.
    const leave = (e: Event) => {
      if (left.current || (e.target instanceof Node && box.contains(e.target))) return
      left.current = true
      latest.current(draft.current)
    }
    // The event of a scroll that ended just before can still arrive.
    const scroll = (e: Event) => {
      if (anchor.current?.getBoundingClientRect().top !== from.top) leave(e)
    }
    document.addEventListener('pointerdown', leave, true)
    document.addEventListener('focusin', leave)
    document.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('pointerdown', leave, true)
      document.removeEventListener('focusin', leave)
      document.removeEventListener('scroll', scroll, true)
    }
  }, [anchor])

  const move = (e: KeyboardEvent) => {
    if (isComposing(e)) return
    if (e.key === 'Escape') {
      e.preventDefault()
      finish()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (e.target instanceof HTMLInputElement && e.target.type === 'date') return
      e.preventDefault()
      const stops = [...(panel.current?.querySelectorAll<HTMLElement>('[data-stop]') ?? [])]
      const at = stops.indexOf(document.activeElement as HTMLElement)
      stops[at + (e.key === 'ArrowDown' ? 1 : -1)]?.focus()
    }
  }
  return (
    <div ref={panel} popover="manual" className="panel" role="dialog" aria-label={label} onKeyDown={move}>
      <input
        data-stop
        className="field"
        aria-label={label}
        value={text}
        placeholder={`${label}を書く`}
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || isComposing(e)) return
          e.preventDefault()
          finish(draft.current)
        }}
      />
      {choices.map((choice) => (
        <button key={choice.label} data-stop type="button" className="panel-item" onClick={() => finish(choice.value)}>
          <span>{choice.label}</span>
          {choice.value !== choice.label && <span className="facts">{choice.value}</span>}
        </button>
      ))}
      {withDate && (
        <label className="panel-item">
          <span>日付を選ぶ</span>
          <input
            type="date"
            onChange={(e) => e.target.valueAsDate && write(dayName(localDay(e.target.value)))}
          />
        </label>
      )}
    </div>
  )
}

/** `valueAsDate` is midnight in Greenwich. */
function localDay(text: string): Date {
  const [year, month, day] = text.split('-').map(Number)
  return new Date(year ?? 0, (month ?? 1) - 1, day)
}
