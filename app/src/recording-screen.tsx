import { useEffect, useState } from 'react'

import { type Meeting, type Status, stopMeeting } from './api'
import { clock, titleOf } from './format'
import { Button, CopyButton, ErrorNote, MemoField, TitleField, useNotes } from './parts'

type Recording = Extract<Status, { state: 'recording' }>

/** A working microphone always picks up some noise, so this long without any means a problem. */
const SILENT_MIC_MS = 10_000

const CONSENT_REQUEST =
  'この会議を録音して、文字起こしを作らせてください。音声は私の PC の中だけに保存します。差し支えがあればお知らせください。'

export function RecordingScreen({ meeting, status, onStopping }: {
  meeting: Meeting
  status: Recording
  onStopping: () => void
}) {
  const { notes, change, error } = useNotes(meeting.id)
  const [stopping, setStopping] = useState(false)
  const [stopFailed, setStopFailed] = useState(false)
  const micIsSilent = useStaysTrue(status.mic_level === 0, SILENT_MIC_MS)

  const stop = async () => {
    setStopping(true)
    setStopFailed(false)
    onStopping()
    try {
      await stopMeeting(meeting.id)
    } catch (e) {
      console.error(e)
      setStopping(false)
      setStopFailed(true)
    }
  }

  return (
    <main className="recording-screen">
      <header className="top-bar">
        <TitleField notes={notes} fallback={titleOf({ ...meeting, title: '' })} onChange={(title) => change({ title })} />
        <CopyButton label="同意のお願いをコピー" text={() => CONSENT_REQUEST} />
      </header>
      <div className="recording-body">
        <MemoField notes={notes} onChange={(memo) => change({ memo })} error={error} />
        <p className="hint">文字起こしは、録音を止めたあとに自動で作ります。録音中にウィンドウを閉じても、録音は続きます</p>
      </div>
      {micIsSilent && (
        <ErrorNote>マイクの音が入っていません。マイクがミュートになっていないか、録音が許可されているかを確かめてください</ErrorNote>
      )}
      {stopFailed && <ErrorNote>録音を止められませんでした。もう一度「停止」を押してください</ErrorNote>}
      <footer className="recording-bar">
        <p className="recording-time">
          <span className="recording-dot" aria-hidden="true" />
          録音中 <span className="time">{clock(status.seconds)}</span>
        </p>
        <Level name="自分" level={status.mic_level} />
        <Level name="相手" level={status.system_level} />
        <Button look="danger" onClick={stop} disabled={stopping}>
          {stopping ? '止めています' : '停止'}
        </Button>
      </footer>
    </main>
  )
}

const BARS = 8

function Level({ name, level }: { name: string; level: number }) {
  // From -60 dBFS, a silent room, to -12 dBFS, a loud voice.
  const share = level > 0 ? (20 * Math.log10(level) + 60) / 48 : 0
  const lit = Math.round(Math.min(Math.max(share, 0), 1) * BARS)
  return (
    <div className="level">
      <span>{name}</span>
      <span className="level-bars" role="img" aria-label={lit > 0 ? '音が入っています' : '音はありません'}>
        {Array.from({ length: BARS }, (_, i) => (
          <span key={i} className={i < lit ? 'lit' : undefined} />
        ))}
      </span>
    </div>
  )
}

function useStaysTrue(value: boolean, ms: number): boolean {
  const [stayed, setStayed] = useState(false)
  useEffect(() => {
    if (!value) return setStayed(false)
    const timer = setTimeout(() => setStayed(true), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return stayed
}
