import { useCallback, useEffect, useState } from 'react'

import { type Meeting, type Setup, listMeetings, loadSetup } from './api'
import { FinishingScreen } from './finishing-screen'
import { NewMeetingScreen } from './new-meeting-screen'
import { RecordingScreen } from './recording-screen'
import { ReviewScreen } from './review-screen'
import { Sidebar } from './sidebar'

/** Fast enough for the level meters. */
const RECORDING_POLL_MS = 200
const POLL_MS = 1000

export function App() {
  const [meetings, setMeetings] = useState<Meeting[]>()
  const [setup, setSetup] = useState<Setup>()
  const [error, setError] = useState(false)
  const [openId, setOpenId] = useState<number>()
  const recording = meetings?.find((m) => m.status.state === 'recording')

  const refresh = useCallback(async () => {
    try {
      const [nextMeetings, nextSetup] = await Promise.all([listMeetings(), loadSetup()])
      setMeetings(nextMeetings)
      setSetup(nextSetup)
      setError(false)
    } catch (e) {
      console.error(e)
      setError(true)
    }
  }, [])

  const poll = recording ? RECORDING_POLL_MS : POLL_MS
  useEffect(() => {
    void refresh()
    const timer = setInterval(refresh, poll)
    return () => clearInterval(timer)
  }, [refresh, poll])

  const open = async (id: number) => {
    await refresh()
    setOpenId(id)
  }
  const leave = () => setOpenId(undefined)

  // A recording takes the screen, also after the app was restarted in the middle of it.
  if (recording?.status.state === 'recording') {
    const { id, status } = recording
    return <RecordingScreen key={id} meeting={recording} status={status} onStopping={() => setOpenId(id)} />
  }
  const meeting = meetings?.find((m) => m.id === openId)
  return (
    <>
      <Sidebar meetings={meetings ?? []} openId={meeting?.id} onOpen={setOpenId} />
      {!meeting ? (
        <NewMeetingScreen setup={setup} error={error} onStarted={open} onTried={refresh} />
      ) : meeting.status.state === 'transcribed' ? (
        <ReviewScreen
          key={meeting.id}
          meeting={meeting}
          signedIn={setup?.signed_in ?? false}
          onDeleted={leave}
        />
      ) : (
        <FinishingScreen
          key={meeting.id}
          meeting={meeting}
          modelReady={setup?.model.state === 'ready'}
          onRetried={refresh}
        />
      )}
    </>
  )
}
