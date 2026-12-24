import { PauseIcon, PlayIcon, TrashIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'

import { type Detail, type Meeting, type SharedText, deleteMeeting, loadDetail, openShared } from './api'
import { clock, duration, markdown, minutesMarkdown, namer, plainText, startedAt, titleOf, voicesIn } from './format'
import { AskedScreen, MinutesDocument, MinutesPanel, type Request, useMinutes } from './minutes'
import { Button, CopyButton, ErrorNote, MemoField, TitleField, TopBar, useNotes } from './parts'

export function ReviewScreen({ meeting, signedIn, onBack }: {
  meeting: Meeting
  signedIn: boolean
  onBack: () => void
}) {
  const { notes, change, error } = useNotes(meeting.id)
  const [detail, setDetail] = useState<Detail>()
  const [failed, setFailed] = useState(false)
  const [request, setRequest] = useState<Request>()
  const [tab, setTab] = useState<'minutes' | 'transcript'>('minutes')
  const minutes = useMinutes(meeting.id)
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
  const nameOf = namer(segments, notes?.speakers ?? [])
  const playing = segments.findLast((s) => s.start <= player.time)

  const asked = (next: Request) => {
    player.pause()
    setDetail((loaded) => loaded && { ...loaded, transcript_shared: true })
    setRequest(next)
  }
  const written = minutes.view?.minutes ?? undefined
  const document = written && (() => minutesMarkdown(meeting, title, written))
  const shown = written ? tab : 'transcript'
  if (request) return <AskedScreen request={request} title={title} onBack={() => setRequest(undefined)} />

  return (
    <>
      <TopBar onBack={onBack}>
        <DeleteButton
          title={title}
          shared={detail ? detail.transcript_shared || detail.minutes_shared : false}
          onDelete={() => deleteMeeting(meeting.id)}
          onDeleted={onBack}
        />
        <CopyButton
          key={shown}
          label={shown === 'minutes' ? '議事録をコピー' : '文字起こしをコピー'}
          text={() => (shown === 'minutes' && document ? document() : plainText(title, segments, notes))}
          disabled={!detail}
        />
      </TopBar>
      <main className="review-screen">
        <div className="transcript">
          <TitleField notes={notes} fallback={titleOf({ ...meeting, title: '' })} onChange={(t) => change({ title: t })} />
          <p className="review-facts">
            {startedAt(meeting.id)}、{duration(meeting.seconds ?? 0)}。
            <Whereabouts id={meeting.id} detail={detail} written={written !== undefined} />
          </p>
          {failed && <ErrorNote>文字起こしを読み込めませんでした。アプリを開き直してください</ErrorNote>}
          {minutes.failed && <ErrorNote>議事録を読み込めませんでした。アプリを開き直してください</ErrorNote>}
          {written && (
            <div className="tabs" role="group" aria-label="表示する内容">
              <button type="button" aria-pressed={shown === 'minutes'} onClick={() => setTab('minutes')}>
                議事録
              </button>
              <button type="button" aria-pressed={shown === 'transcript'} onClick={() => setTab('transcript')}>
                文字起こし
              </button>
            </div>
          )}
          {written && shown === 'minutes' && <MinutesDocument minutes={written} onPlay={player.playFrom} />}
          {shown === 'transcript' && detail && segments.length === 0 && <p className="empty">話し声は見つかりませんでした</p>}
          {shown === 'transcript' && notes && (
            <VoiceNames
              voices={voicesIn(segments)}
              names={notes.speakers}
              onChange={(speakers) => change({ speakers })}
            />
          )}
          {shown === 'transcript' && (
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
                  <span className={`speaker ${segment.source}`}>{nameOf(segment)}</span>
                  <p>{segment.text}</p>
                </li>
              ))}
            </ol>
          )}
        </div>
        <aside>
          <MemoField notes={notes} onChange={(memo) => change({ memo })} error={error} />
          <Player player={player} length={meeting.seconds ?? 0} />
          <MinutesPanel
            id={meeting.id}
            title={title}
            signedIn={signedIn}
            minutes={minutes}
            shared={detail?.minutes_shared ?? false}
            transcript={
              notes && segments.length > 0 ? () => markdown(meeting, title, segments, notes) : undefined
            }
            document={document}
            onAsked={asked}
            onShared={() => setDetail((loaded) => loaded && { ...loaded, minutes_shared: true })}
          />
        </aside>
      </main>
    </>
  )
}

/** Lets the user name the voices from the PC. The transcript shows the names at once. */
function VoiceNames({ voices, names, onChange }: {
  voices: string[]
  names: string[]
  onChange: (names: string[]) => void
}) {
  if (voices.length === 0) return null
  return (
    <div className="voice-names" role="group" aria-labelledby="voice-names">
      <span id="voice-names">相手の名前</span>
      {voices.map((voice, i) => (
        <input
          key={voice}
          aria-label={`${voice}の名前`}
          value={names[i] ?? ''}
          placeholder={voice}
          onChange={(e) => onChange(voices.map((_, j) => (j === i ? e.target.value : (names[j] ?? ''))))}
        />
      ))}
    </div>
  )
}

/** Tells where the texts and the audio are. */
function Whereabouts({ id, detail, written }: { id: number; detail: Detail | undefined; written: boolean }) {
  const link = (text: SharedText, name: string) => (
    <button type="button" className="link" onClick={() => openShared(id, text).catch(console.error)}>
      {name}
    </button>
  )
  if (detail?.transcript_shared || detail?.minutes_shared) {
    return (
      <>
        音声はこの PC だけに、{detail.transcript_shared && link('transcript', '文字起こし')}
        {detail.transcript_shared && detail.minutes_shared && 'と'}
        {detail.minutes_shared && link('minutes', '議事録')}は Artifact Share にもあります
      </>
    )
  }
  return written ? '音声は、この PC だけにあります' : '音声と文字は、この PC だけにあります'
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

function DeleteButton({ title, shared, onDelete, onDeleted }: {
  title: string
  shared: boolean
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
        <p>音声、文字起こし、メモ、議事録をこの PC から消します。元に戻せません。</p>
        {shared && <p>Artifact Share に保存したものは残ります。</p>}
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
