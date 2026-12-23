import { type Meeting, retryTranscript } from './api'
import { duration, titleOf } from './format'
import { Button, TopBar } from './parts'

export function FinishingScreen({ meeting, modelReady, onBack, onRetried }: {
  meeting: Meeting
  modelReady: boolean
  onBack: () => void
  onRetried: () => Promise<void>
}) {
  const length = meeting.seconds === null ? '' : `${duration(meeting.seconds)}の会議`

  const retry = async () => {
    await retryTranscript(meeting.id)
    await onRetried()
  }

  return (
    <>
      <TopBar onBack={onBack} title={titleOf(meeting)} />
      <main className="finishing-screen">
        {meeting.failure ? (
          <>
            <h1>文字起こしを作れませんでした</h1>
            <p>録音は残っています。ほかのアプリを閉じてから、もう一度お試しください。</p>
            <details>
              <summary>詳しい内容</summary>
              <pre>{meeting.failure}</pre>
            </details>
            <div className="finishing-actions">
              <Button look="primary" onClick={retry}>
                もう一度作る
              </Button>
            </div>
          </>
        ) : meeting.status.state !== 'transcribing' ? (
          <>
            <h1>文字起こしの順番を待っています</h1>
            <p>
              録音は保存できています。{modelReady ? '前の会議が終わりしだい' : '文字起こしの準備が終わりしだい'}、自動で始めます。
            </p>
          </>
        ) : (
          <>
            <h1>文字起こしを作っています</h1>
            <p>この画面を離れても続きます。アプリを終了すると、次に開いたときに最初から作り直します。</p>
            <progress aria-label="文字起こしの進み具合" value={meeting.status.progress} max={1} />
            <p className="finishing-facts">
              <span>{length}</span>
              <span>{remaining(meeting.remaining_seconds)}</span>
            </p>
          </>
        )}
      </main>
    </>
  )
}

function remaining(seconds: number | null): string {
  if (seconds === null) return '残り時間を調べています'
  return seconds < 60 ? 'まもなく終わります' : `残り約 ${Math.ceil(seconds / 60)} 分`
}
