import { RecordIcon, StopIcon } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'

import { type Meeting, type Status, stopMeeting } from './api'
import { FollowField, OpenTodos, useFollowed } from './follow'
import { clock, startedAt } from './format'
import { ConsentButton } from './new-meeting-screen'
import { UploadField } from './pages'
import { Button, ErrorNote, MemoField, TitleField, useNotes } from './parts'

type Recording = Extract<Status, { state: 'recording' }>

/** A working microphone always picks up some noise, so this long without any means a problem. */
const SILENT_MIC_MS = 10_000

export function RecordingScreen({ meeting, meetings, status, hasPages }: {
  meeting: Meeting
  meetings: Meeting[]
  status: Recording
  hasPages: boolean
}) {
  const { notes, change, error } = useNotes(meeting.id)
  const followed = useFollowed(notes)
  const [stopping, setStopping] = useState(false)
  const [stopFailed, setStopFailed] = useState(false)
  const micIsSilent = useStaysTrue(status.mic_level === 0, SILENT_MIC_MS)

  const stop = async () => {
    setStopping(true)
    setStopFailed(false)
    try {
      await stopMeeting(meeting.id)
    } catch (e) {
      console.error(e)
      setStopping(false)
      setStopFailed(true)
    }
  }

  return (
    <div className="screen">
      <main className="page recording">
        <div className="column">
          <TitleField notes={notes} meeting={meeting} onChange={(title) => change({ title })} />
          <div className="recording-facts">
            <p className="facts">{startedAt(meeting.id)} から</p>
            <ConsentButton hasPages={hasPages && notes?.uploads === true} />
          </div>
          <FollowField meeting={meeting} meetings={meetings} notes={notes} onChange={change} />
          {hasPages && <UploadField upload={meeting.upload} notes={notes} onChange={change} />}
          <OpenTodos todos={followed?.todos ?? []} />
          <MemoField notes={notes} onChange={(memo) => change({ memo })} error={error} />
        </div>
      </main>
      {(micIsSilent || stopFailed) && (
        <div className="bar-notes">
          {micIsSilent && (
            <ErrorNote>マイクの音が入っていません。マイクがミュートになっていないか、録音が許可されているかを確かめてください</ErrorNote>
          )}
          {stopFailed && <ErrorNote>録音を止められませんでした。もう一度「録音を終える」を押してください</ErrorNote>}
        </div>
      )}
      <footer className="bar recording-bar" aria-label="録音">
        <p className="recording-time">
          <RecordIcon />
          <span>録音中</span>
          <span className="time">{clock(status.seconds)}</span>
        </p>
        <Level name="自分" level={status.mic_level} />
        <Level name="相手" level={status.system_level} />
        <p className="recording-hint">ウィンドウを閉じても続きます。文字起こしは、終えたあとに作ります</p>
        <Button look="danger" size="large" onClick={stop} disabled={stopping}>
          <StopIcon weight="fill" />
          {stopping ? '止めています' : '録音を終える'}
        </Button>
      </footer>
    </div>
  )
}

const BARS = 12

function Level({ name, level }: { name: string; level: number }) {
  // From -60 dBFS, a silent room, to -12 dBFS, a loud voice.
  const share = level > 0 ? (20 * Math.log10(level) + 60) / 48 : 0
  const lit = Math.round(Math.min(Math.max(share, 0), 1) * BARS)
  return (
    <div className="level">
      <span>{name}</span>
      <span className="level-bars" role="img" aria-label={lit > 0 ? `${name}の声が入っています` : `${name}の声は入っていません`}>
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
