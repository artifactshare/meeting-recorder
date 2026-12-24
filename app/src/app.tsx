import { useCallback, useEffect, useState } from 'react'

import { type Meeting, type Setup, listMeetings, loadSetup } from './api'
import { FinishingScreen } from './finishing-screen'
import { ListScreen } from './list-screen'
import { RecordingScreen } from './recording-screen'
import { ReviewScreen } from './review-screen'

/** Fast enough for the level meters. */
const RECORDING_POLL_MS = 200
const POLL_MS = 1000

export function App() {
  const [meetings, setMeetings] = useState<Meeting[]>()
  const [setup, setSetup] = useState<Setup>()
  const [error, setError] = useState<string>()
  const [openId, setOpenId] = useState<number>()
  const recording = meetings?.find((m) => m.status.state === 'recording')

  const refresh = useCallback(async () => {
    try {
      const [nextMeetings, nextSetup] = await Promise.all([listMeetings(), loadSetup()])
      setMeetings(nextMeetings)
      setSetup(nextSetup)
      setError(undefined)
    } catch (e) {
      setError(String(e))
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
  const back = () => setOpenId(undefined)

  // A recording takes the screen, also after the app was restarted in the middle of it.
  const meeting = recording ?? meetings?.find((m) => m.id === openId)
  if (!meeting) {
    return (
      <ListScreen
        meetings={meetings}
        setup={setup}
        error={error}
        onStarted={open}
        onOpen={setOpenId}
        onTried={refresh}
      />
    )
  }
  switch (meeting.status.state) {
    case 'recording':
      return (
        <RecordingScreen
          key={meeting.id}
          meeting={meeting}
          status={meeting.status}
          onStopping={() => setOpenId(meeting.id)}
        />
      )
    case 'transcribed':
      return <ReviewScreen
          key={meeting.id}
          meeting={meeting}
          signedIn={setup?.signed_in ?? false}
          onBack={back}
        />
    default:
      return (
        <FinishingScreen
          key={meeting.id}
          meeting={meeting}
          modelReady={setup?.model.state === 'ready'}
          onBack={back}
          onRetried={refresh}
        />
      )
  }
}
