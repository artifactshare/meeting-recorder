import { useCallback, useEffect, useState } from 'react'

import { type Meeting, type Setup, listMeetings, loadSetup, onNewMeeting } from './api'
import { FinishingScreen } from './finishing-screen'
import { NewMeetingScreen } from './new-meeting-screen'
import { usePages } from './pages'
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
      // Comes up once the recording ends, whoever ends it.
      const current = nextMeetings.find((m) => m.status.state === 'recording')
      if (current) setOpenId(current.id)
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

  const failingPages = usePages(meetings, setup)
  const hasPages = setup?.has_pages ?? false
  const leave = () => setOpenId(undefined)

  useEffect(() => onNewMeeting(() => setOpenId(undefined)), [])

  // A recording takes the screen, also after the app was restarted in the middle of it.
  if (recording?.status.state === 'recording') {
    return (
      <RecordingScreen
        key={recording.id}
        meeting={recording}
        meetings={meetings ?? []}
        status={recording.status}
        hasPages={hasPages}
      />
    )
  }
  const meeting = meetings?.find((m) => m.id === openId)
  return (
    <>
      <Sidebar meetings={meetings ?? []} openId={meeting?.id} onOpen={setOpenId} />
      {!meeting ? (
        <NewMeetingScreen setup={setup} error={error} onStarted={refresh} onTried={refresh} />
      ) : meeting.status.state === 'transcribed' ? (
        <ReviewScreen
          key={meeting.id}
          meeting={meeting}
          meetings={meetings ?? []}
          signedIn={setup?.signed_in ?? false}
          hasPages={hasPages}
          pageFails={failingPages.has(meeting.id)}
          onDeleted={leave}
          onRedone={refresh}
        />
      ) : (
        <FinishingScreen
          key={meeting.id}
          meeting={meeting}
          modelReady={setup?.model.state === 'ready'}
          hasPages={hasPages}
          onChanged={refresh}
        />
      )}
    </>
  )
}
