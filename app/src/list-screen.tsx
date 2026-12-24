import { useState } from 'react'

import { AgentSkillSection } from './agent-skill'
import { type Meeting, type Setup, startMeeting } from './api'
import { duration, startedAt, titleOf } from './format'
import { Button, ErrorNote } from './parts'
import { SetupSteps } from './setup-steps'
import { UpdateNotice } from './update-notice'

export function ListScreen({ meetings, setup, error, onStarted, onOpen, onTried }: {
  meetings: Meeting[] | undefined
  setup: Setup | undefined
  error: string | undefined
  onStarted: (id: number) => Promise<void>
  onOpen: (id: number) => void
  onTried: () => Promise<void>
}) {
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState(false)

  const start = async () => {
    setStarting(true)
    setStartError(false)
    try {
      await onStarted(await startMeeting())
    } catch (e) {
      console.error(e)
      setStartError(true)
    } finally {
      setStarting(false)
    }
  }

  return (
    <main className="list-screen">
      <section className="start">
        <div>
          <h1>会議を録音して文字にする</h1>
          <p>マイクと、この PC から聞こえる音を録音します。始める前に、参加者の同意を取ってください</p>
        </div>
        <Button look="primary" onClick={start} disabled={starting}>
          {starting ? '準備しています' : '録音を始める'}
        </Button>
        {startError && <ErrorNote>録音を始められませんでした。もう一度お試しください</ErrorNote>}
      </section>
      {setup?.update_ready && <UpdateNotice />}
      {setup && <SetupSteps setup={setup} onTried={onTried} />}
      <section>
        <h2>これまでの会議</h2>
        {error && <ErrorNote>会議を読み込めませんでした。アプリを開き直してください</ErrorNote>}
        {meetings?.length === 0 && <p className="empty">録音した会議が、ここに新しい順で並びます</p>}
        <ul className="meetings">
          {meetings?.map((meeting) => (
            <li key={meeting.id}>
              <button type="button" onClick={() => onOpen(meeting.id)}>
                <span className="meeting-title">{titleOf(meeting)}</span>
                <span className="meeting-facts">
                  {startedAt(meeting.id)}
                  {meeting.seconds !== null && `、${duration(meeting.seconds)}`}
                </span>
                <StatusTag meeting={meeting} />
              </button>
            </li>
          ))}
        </ul>
      </section>
      <AgentSkillSection />
    </main>
  )
}

function StatusTag({ meeting }: { meeting: Meeting }) {
  if (meeting.failure) return <span className="tag attention">文字起こしできませんでした</span>
  switch (meeting.status.state) {
    case 'transcribed':
      return <span className="tag done">文字起こしあり</span>
    case 'transcribing':
      return <span className="tag">文字起こし中 {Math.round(meeting.status.progress * 100)}%</span>
    default:
      return <span className="tag">文字起こしの順番待ち</span>
  }
}
