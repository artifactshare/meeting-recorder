import { WarningCircleIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'

import { type Meeting, type Notes, type Setup, type Upload, loadDetail, loadMinutes, loadPageStamp, savePage } from './api'
import { minutesMarkdown, namer, pageOf, titleOf } from './format'

/** Someone who corrects the minutes makes many changes. One version of the page is enough for them. */
const QUIET_MS = 10_000
const RETRY_MS = 30_000
const MAX_RETRY_MS = 30 * 60_000

/** Brings the page of a meeting on Artifact Share up to date. One that the user deleted there comes back
 * only with `again`. Answers false for a recording that holds nothing to read. */
export async function updatePage(meeting: Meeting, again: boolean): Promise<boolean> {
  // First, so that a change during the upload leads to another one.
  const stamp = await loadPageStamp(meeting.id)
  const [{ notes, segments }, { minutes }] = await Promise.all([loadDetail(meeting.id), loadMinutes(meeting.id)])
  if (segments.length === 0 && !minutes && !notes.memo.trim()) return false
  const nameOf = namer(segments, notes.speakers)
  const title = titleOf({ id: meeting.id, title: notes.title })
  await savePage({
    id: meeting.id,
    markdown: minutes ? minutesMarkdown(meeting, title, minutes) : pageOf(meeting, title),
    meeting: {
      started_at: new Date(meeting.id).toISOString(),
      seconds: Math.round(meeting.seconds ?? 0),
      transcript: segments.map((s) => ({ start: s.start, speaker: nameOf(s).slice(0, 80), text: s.text })),
      notes: notes.memo,
    },
    stamp,
    again,
  })
  return true
}

type Try = { stamp: string; at: number; wait: number }

/** Keeps the pages of the meetings up to date while the app runs. Answers the meetings that it could not
 * bring there, and tries those again. */
export function usePages(meetings: Meeting[] | undefined, setup: Setup | undefined): ReadonlySet<number> {
  const [failing, setFailing] = useState<ReadonlySet<number>>(new Set())
  const tries = useRef(new Map<number, Try>())
  const busy = useRef(false)

  const isDue = ({ id, status, upload }: Meeting) => {
    if (status.state !== 'transcribed' || !upload?.on || upload.page === 'current' || upload.page === 'gone') return false
    const last = tries.current.get(id)
    if (last?.stamp === upload.stamp) return Date.now() >= last.at + last.wait
    if (upload.page === 'none') return true
    tries.current.set(id, { stamp: upload.stamp, at: Date.now(), wait: QUIET_MS })
    return false
  }
  const update = async (meeting: Meeting, stamp: string) => {
    busy.current = true
    const { id } = meeting
    const isKnown = failing.has(id)
    try {
      if (await updatePage(meeting, false)) tries.current.delete(id)
      else tries.current.set(id, { stamp, at: Date.now(), wait: Infinity })
      if (isKnown) setFailing((ids) => new Set([...ids].filter((other) => other !== id)))
    } catch (e) {
      console.error(e)
      const last = tries.current.get(id)?.wait ?? 0
      tries.current.set(id, { stamp, at: Date.now(), wait: Math.min(Math.max(last * 2, RETRY_MS), MAX_RETRY_MS) })
      if (!isKnown) setFailing((ids) => new Set([...ids, id]))
    } finally {
      busy.current = false
    }
  }

  // The meetings are read again every second.
  useEffect(() => {
    if (!setup?.has_pages || !setup.signed_in || busy.current) return
    const meeting = meetings?.find(isDue)
    if (meeting?.upload) void update(meeting, meeting.upload.stamp)
  }, [meetings])

  return failing
}

export const hasPage = (upload: Upload | null) => upload?.page === 'old' || upload?.page === 'current'

/** Lets the user keep a meeting on this PC. */
export function UploadField({ upload, notes, onChange }: {
  upload: Upload | null
  notes: Notes | undefined
  onChange: (part: Pick<Notes, 'uploads'>) => void
}) {
  if (!notes) return null
  return (
    <label className="upload">
      <input type="checkbox" checked={notes.uploads} onChange={(e) => onChange({ uploads: e.target.checked })} />
      <span>
        この会議を Artifact Share に自動で保存する
        <span className="facts">
          {!notes.uploads && hasPage(upload)
            ? '保存したページは残っています。消すには、Artifact Share で削除してください'
            : '文字起こし、メモ、議事録を保存します。共有するまで、見られるのは自分だけです。音声は保存しません'}
        </span>
      </span>
    </label>
  )
}

/** Tells whether the meeting is on Artifact Share. */
export function PageState({ upload, fails, signedIn }: { upload: Upload; fails: boolean; signedIn: boolean }) {
  const isWarning = upload.on && (upload.page === 'gone' || (upload.page !== 'current' && (fails || !signedIn)))
  return (
    <p className={isWarning ? 'whereabouts warning' : 'whereabouts'}>
      {isWarning && <WarningCircleIcon size={14} />}
      <span role="status">{pageState(upload, fails, signedIn)}</span>
    </p>
  )
}

function pageState({ on, page }: Upload, fails: boolean, signedIn: boolean): string {
  if (!on) return page === 'old' || page === 'current' ? '今後の変更は Artifact Share に保存しません' : 'この PC だけにあります'
  if (page === 'current') return 'Artifact Share に保存済み'
  if (page === 'gone') return 'ページが見つかりません。自動では保存しません'
  if (page === 'none') {
    if (!signedIn) return 'ログインすると、自動で保存します'
    return fails ? 'まだ保存できていません。自動でやり直します' : '保存しています'
  }
  if (!signedIn) return '変更を保存するには、ログインが必要です'
  return fails ? '最新の変更をまだ保存できていません。自動でやり直します' : '変更を保存しています'
}

export function pageLabel({ on, page }: Upload, signedIn: boolean): string {
  if (page === 'old' || page === 'current') return 'Artifact Share で開く'
  if (page === 'gone') return 'もう一度保存'
  if (!on) return 'Artifact Share に保存'
  return signedIn ? '今すぐ保存' : 'ログインして保存'
}
