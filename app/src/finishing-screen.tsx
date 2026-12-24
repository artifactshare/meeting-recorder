import { type Meeting, retryTranscript } from './api'
import { duration, startedAt } from './format'
import { Button, MemoField, TitleField, useNotes } from './parts'

export function FinishingScreen({ meeting, modelReady, onRetried }: {
  meeting: Meeting
  modelReady: boolean
  onRetried: () => Promise<void>
}) {
  const { notes, change, error } = useNotes(meeting.id)
  const retry = async () => {
    await retryTranscript(meeting.id)
    await onRetried()
  }

  return (
    <main className="page">
      <div className="column finishing">
        <TitleField notes={notes} meeting={meeting} onChange={(title) => change({ title })} />
        <p className="facts">
          {startedAt(meeting.id)}
          {meeting.seconds !== null && `、${duration(meeting.seconds)}`}
        </p>
        {meeting.failure ? (
          <section>
            <h2>文字にできませんでした</h2>
            <p className="lead">録音は残っています。ほかのアプリを閉じてから、もう一度お試しください。</p>
            <Button look="primary" onClick={retry}>
              やり直す
            </Button>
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
