import { MicrophoneIcon } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'

import { type Notice, answerNotice, loadNotice } from './api'
import { Button, ErrorNote } from './parts'

const POLL_MS = 1000
const APPS = { zoom: 'Zoom ', teams: 'Teams ', browser: 'ブラウザ' }

/** The small window over a meeting in another app. */
export function NoticeScreen() {
  const [notice, setNotice] = useState<Notice>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    // The window closes when there is nothing to say any more. Until then, the last words stay.
    const load = () => loadNotice().then((loaded) => loaded && setNotice(loaded), console.error)
    void load()
    const timer = setInterval(load, POLL_MS)
    return () => clearInterval(timer)
  }, [])

  if (!notice) return null
  const answer = async (accept: boolean) => {
    setBusy(true)
    setFailed(false)
    try {
      await answerNotice(accept)
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
    setBusy(false)
  }
  const isStart = notice.kind === 'started'
  return (
    <main className="notice-window">
      <h1>{isStart ? '会議を録音しますか？' : '会議が終わったようです'}</h1>
      {failed ? (
        <ErrorNote>{isStart ? '録音を始められませんでした' : '録音を止められませんでした'}。もう一度お試しください</ErrorNote>
      ) : (
        <p>
          {isStart
            ? `${APPS[notice.app]}がマイクを使っています。参加者の同意を取ってから始めてください`
            : 'まもなく録音を止めて、文字起こしを始めます'}
        </p>
      )}
      <div className="actions">
        {isStart ? (
          <>
            <Button look="primary" onClick={() => answer(true)} disabled={busy}>
              <MicrophoneIcon weight="fill" />
              録音を始める
            </Button>
            <Button look="ghost" onClick={() => answer(false)} disabled={busy}>
              録音しない
            </Button>
          </>
        ) : (
          <>
            <Button onClick={() => answer(false)} disabled={busy}>
              録音を続ける
            </Button>
            <Button look="ghost" onClick={() => answer(true)} disabled={busy}>
              今すぐ止める
            </Button>
          </>
        )}
      </div>
    </main>
  )
}
