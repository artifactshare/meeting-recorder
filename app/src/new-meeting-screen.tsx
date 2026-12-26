import { MicrophoneIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import { AgentSkillSection } from './agent-skill'
import { type Setup, startMeeting } from './api'
import { Button, CopyButton, ErrorNote } from './parts'
import { SetupSteps } from './setup-steps'
import { UpdateNotice } from './update-notice'

const consentRequest = (hasPages: boolean) =>
  `この会議を録音して、文字起こしを作らせてください。音声は私の PC の中だけに保存します。${
    hasPages ? '文字起こしは、私だけが見られる Web ページに置きます。' : ''
  }差し支えがあればお知らせください。`

export function NewMeetingScreen({ setup, error, onStarted, onTried }: {
  setup: Setup | undefined
  /** The meetings could not be read. */
  error: boolean
  onStarted: () => Promise<void>
  onTried: () => Promise<void>
}) {
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState(false)

  const start = async () => {
    setStarting(true)
    setStartError(false)
    try {
      await startMeeting()
      await onStarted()
    } catch (e) {
      console.error(e)
      setStartError(true)
    } finally {
      setStarting(false)
    }
  }

  return (
    <main className="page new-meeting">
      <div className="column">
        <h1>会議を録音する</h1>
        <p className="lead">
          自分の声と、この PC から聞こえる相手の声を録音します。始める前に、参加者の同意を取ってください。
        </p>
        <div className="actions">
          <Button look="primary" size="large" onClick={start} disabled={starting}>
            <MicrophoneIcon weight="fill" />
            {starting ? '準備しています' : '録音を始める'}
          </Button>
          <ConsentButton size="large" hasPages={setup?.has_pages ?? false} />
        </div>
        <p className="facts">
          このアプリを開いておくと、Zoom、Teams、ブラウザの会議が始まったときに、録音するかを聞きます。会議が終わると、録音は自動で止まります
        </p>
        {startError && <ErrorNote>録音を始められませんでした。もう一度お試しください</ErrorNote>}
        {error && <ErrorNote>会議を読み込めませんでした。アプリを開き直してください</ErrorNote>}
        {setup?.update_ready && <UpdateNotice />}
        {setup && <SetupSteps setup={setup} onTried={onTried} />}
        <AgentSkillSection />
      </div>
    </main>
  )
}

export function ConsentButton({ size, hasPages }: { size?: 'large'; hasPages: boolean }) {
  return <CopyButton look="ghost" size={size} label="同意のお願いをコピー" text={() => consentRequest(hasPages)} />
}
