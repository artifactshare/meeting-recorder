import { PauseIcon, PlayIcon, TrashIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'

import { type Detail, type Meeting, deleteMeeting, loadDetail } from './api'
import { clock, duration, plainText, speaker, startedAt, titleOf } from './format'
import { Button, CopyButton, ErrorNote, MemoField, TitleField, TopBar, useNotes } from './parts'

export function ReviewScreen({ meeting, onBack }: { meeting: Meeting; onBack: () => void }) {
  const { notes, change, error } = useNotes(meeting.id)
  const [detail, setDetail] = useState<Detail>()
  const [failed, setFailed] = useState(false)
  const player = usePlayer(detail?.audio)

  useEffect(() => {
    let current = true
    loadDetail(meeting.id).then(
      (loaded) => current && setDetail(loaded),
      () => current && setFailed(true),
    )
    return () => {
      current = false
    }
  }, [meeting.id])

  const title = titleOf({ id: meeting.id, title: notes?.title ?? meeting.title })
  const segments = detail?.segments ?? []
  const playing = segments.findLast((s) => s.start <= player.time)

  return (
    <>
      <TopBar onBack={onBack}>
        <DeleteButton title={title} onDelete={() => deleteMeeting(meeting.id)} onDeleted={onBack} />
        <CopyButton
          look="primary"
          label="文字起こしをコピー"
          text={() => plainText(title, segments, notes?.memo ?? '')}
          disabled={!detail}
        />
      </TopBar>
      <main className="review-screen">
        <div className="transcript">
          <TitleField notes={notes} fallback={titleOf({ ...meeting, title: '' })} onChange={(t) => change({ title: t })} />
          <p className="review-facts">
            {startedAt(meeting.id)}、{duration(meeting.seconds ?? 0)}。音声と文字は、この PC だけにあります
          </p>
          {failed && <ErrorNote>文字起こしを読み込めませんでした。アプリを開き直してください</ErrorNote>}
          {detail && segments.length === 0 && <p className="empty">話し声は見つかりませんでした</p>}
          <ol>
            {segments.map((segment) => (
              <li
                key={`${segment.source}${segment.start}`}
                aria-current={player.started && segment === playing ? 'true' : undefined}
              >
                <button
                  type="button"
                  className="time"
                  aria-label={`${clock(segment.start)} から聞く`}
                  onClick={() => player.playFrom(segment.start)}
                >
                  {clock(segment.start)}
                </button>
                <span className={`speaker ${segment.source}`}>{speaker(segment.source)}</span>
                <p>{segment.text}</p>
              </li>
            ))}
          </ol>
        </div>
        <aside>
          <MemoField notes={notes} onChange={(memo) => change({ memo })} error={error} />
          <Player player={player} length={meeting.seconds ?? 0} />
        </aside>
      </main>
    </>
  )
}

/** Plays the microphone and the system audio together. */
function usePlayer(files: Detail['audio'] | undefined) {
  const tracks = useRef<[HTMLAudioElement, HTMLAudioElement]>(undefined)
  const [playing, setPlaying] = useState(false)
  const [started, setStarted] = useState(false)
  const [failed, setFailed] = useState(false)
  const [time, setTime] = useState(0)

  useEffect(() => {
    if (!files) return
    const pair: [HTMLAudioElement, HTMLAudioElement] = [new Audio(files[0]), new Audio(files[1])]
    const [lead, other] = pair
    tracks.current = pair
    lead.ontimeupdate = () => {
      setTime(lead.currentTime)
      // The two elements drift apart a little. A smaller difference is not audible.
      if (Math.abs(lead.currentTime - other.currentTime) > 0.1) other.currentTime = lead.currentTime
    }
    lead.onended = () => setPlaying(false)
    lead.onerror = other.onerror = () => setFailed(true)
    return () => {
      for (const track of pair) {
        track.onerror = null
        track.pause()
        track.removeAttribute('src')
        track.load()
      }
      tracks.current = undefined
    }
  }, [files])

  const seek = (seconds: number) => {
    for (const track of tracks.current ?? []) track.currentTime = seconds
    setTime(seconds)
  }
  const play = async () => {
    setStarted(true)
    setPlaying(true)
    try {
      await Promise.all((tracks.current ?? []).map((track) => track.play()))
    } catch (e) {
      // Pausing before the audio is loaded also ends here.
      if (!(e instanceof DOMException && e.name === 'AbortError')) setFailed(true)
      setPlaying(false)
    }
  }
  const pause = () => {
    for (const track of tracks.current ?? []) track.pause()
    setPlaying(false)
  }
  const playFrom = (seconds: number) => {
    seek(seconds)
    void play()
  }
  return { playing, started, failed, time, seek, play, pause, playFrom, ready: files !== undefined }
}

function Player({ player, length }: { player: ReturnType<typeof usePlayer>; length: number }) {
  return (
    <div className="player">
      <h2>音声</h2>
      {player.failed ? (
        <ErrorNote>音声を再生できませんでした</ErrorNote>
      ) : (
        <div className="player-controls">
          <Button
            aria-label={player.playing ? '一時停止' : '音声を聞く'}
            onClick={player.playing ? player.pause : player.play}
            disabled={!player.ready}
          >
            {player.playing ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
          </Button>
          <input
            type="range"
            aria-label="再生する位置"
            aria-valuetext={clock(player.time)}
            min={0}
            max={length}
            step={1}
            value={player.time}
            disabled={!player.ready}
            onChange={(e) => player.seek(e.target.valueAsNumber)}
          />
          <span className="time">
            {clock(player.time)} / {clock(length)}
          </span>
        </div>
      )}
    </div>
  )
}

function DeleteButton({ title, onDelete, onDeleted }: {
  title: string
  onDelete: () => Promise<void>
  onDeleted: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [failed, setFailed] = useState(false)
  const remove = async () => {
    try {
      await onDelete()
      onDeleted()
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
  }
  return (
    <>
      <Button onClick={() => dialog.current?.showModal()}>
        <TrashIcon />
        削除
      </Button>
      <dialog ref={dialog} aria-labelledby="delete-title" onClose={() => setFailed(false)}>
        <h2 id="delete-title">「{title}」を削除しますか？</h2>
        <p>音声、文字起こし、メモをこの PC から消します。元に戻せません。</p>
        {failed && <ErrorNote>削除できませんでした。もう一度お試しください</ErrorNote>}
        <div className="dialog-actions">
          <Button onClick={() => dialog.current?.close()}>やめる</Button>
          <Button look="danger" onClick={remove}>
            削除する
          </Button>
        </div>
      </dialog>
    </>
  )
}
