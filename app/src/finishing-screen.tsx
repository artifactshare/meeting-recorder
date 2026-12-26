import { useState } from 'react'

import { type Meeting, retryTranscript, takeBackTranscript } from './api'
import { duration, startedAt } from './format'
import { UploadField } from './pages'
import { Button, ErrorNote, MemoField, TitleField, useNotes } from './parts'

export function FinishingScreen({ meeting, modelReady, hasPages, onChanged }: {
  meeting: Meeting
  modelReady: boolean
  hasPages: boolean
  onChanged: () => Promise<void>
}) {
  const { notes, change, error } = useNotes(meeting.id)
  const [stuck, setStuck] = useState(false)
  const retry = async () => {
    await retryTranscript(meeting.id)
    await onChanged()
  }
  const takeBack = async () => {
    try {
      await takeBackTranscript(meeting.id)
      await onChanged()
    } catch (e) {
      console.error(e)
      setStuck(true)
    }
  }
  const back = meeting.has_previous && (
    <>
      <Button onClick={takeBack}>前の文字起こしに戻す</Button>
      {stuck && <ErrorNote>元に戻せませんでした。もう一度お試しください</ErrorNote>}
    </>
  )

  return (
    <main className="page">
      <div className="column finishing">
        <TitleField notes={notes} meeting={meeting} onChange={(title) => change({ title })} />
        <p className="facts">
          {startedAt(meeting.id)}
          {meeting.seconds !== null && `、${duration(meeting.seconds)}`}
        </p>
        {hasPages && <UploadField upload={meeting.upload} notes={notes} onChange={change} />}
        {meeting.failure ? (
          <section>
            <h2>文字にできませんでした</h2>
            <p className="lead">録音{meeting.has_previous && 'と前の文字起こし'}は残っています。ほかのアプリを閉じてから、もう一度お試しください。</p>
            <div className="actions">
              <Button look="primary" onClick={retry}>
                やり直す
              </Button>
              {back}
            </div>
            <details>
              <summary>詳しい内容</summary>
              <pre>{meeting.failure}</pre>
            </details>
          </section>
        ) : meeting.status.state !== 'transcribing' ? (
          <section>
            <h2>文字起こしの順番を待っています</h2>
            <p className="lead">
              録音は保存してあります。{modelReady ? '前の会議が終わりしだい' : '文字起こしの準備が終わりしだい'}、自動で始めます。
            </p>
            {back}
          </section>
        ) : (
          <section>
            <div className="finishing-head">
              <h2>文字起こしをしています</h2>
              <span className="time">{remaining(meeting.remaining_seconds)}</span>
            </div>
            <progress aria-label="文字起こしの進み具合" value={meeting.status.progress} max={1} />
            <p className="lead">
              録音は保存してあります。ほかの画面に移っても続きます。アプリを終了すると、次に開いたときに最初から作り直します。
            </p>
            {back}
          </section>
        )}
        <section className="finishing-memo">
          <h2>メモ</h2>
          <MemoField notes={notes} onChange={(memo) => change({ memo })} error={error} />
        </section>
      </div>
    </main>
  )
}

function remaining(seconds: number | null): string {
  if (seconds === null) return '残り時間を調べています'
  return seconds < 60 ? 'まもなく終わります' : `あと ${Math.ceil(seconds / 60)} 分ほど`
}
