import { ArrowClockwiseIcon, LockSimpleIcon, PauseIcon, PlayIcon, TrashIcon } from '@phosphor-icons/react'
import { type CSSProperties, useEffect, useRef, useState } from 'react'

import { type Detail, type Meeting, type Notes, type SharedText, deleteMeeting, loadDetail, openShared, openTodos, redoTranscript, saveShared } from './api'
import { FollowField, useFollowed } from './follow'
import { clock, duration, markdown, minutesMarkdown, namer, plainText, startedAt, titleOf, voicesIn } from './format'
import {
  AskedScreen,
  MinutesMaker,
  MinutesRedo,
  PlayFrom,
  type Request,
  SaveButton,
  SharingNotice,
  useMinutes,
  useSharing,
} from './minutes'
import { MinutesEditor } from './minutes-editor'
import { PageState, UploadField, hasPage, pageLabel, updatePage } from './pages'
import { Button, CopyButton, ErrorNote, MemoField, TitleField, useNotes } from './parts'

const TABS = { minutes: '議事録', transcript: '文字起こし', memo: 'メモ' }
type Tab = keyof typeof TABS

export function ReviewScreen({ meeting, meetings, signedIn, hasPages, pageFails, onDeleted, onRedone }: {
  meeting: Meeting
  meetings: Meeting[]
  signedIn: boolean
  hasPages: boolean
  /** The page could not be brought to Artifact Share. */
  pageFails: boolean
  onDeleted: () => void
  onRedone: () => Promise<void>
}) {
  const { notes, change, error } = useNotes(meeting.id)
  const followed = useFollowed(notes)
  const [detail, setDetail] = useState<Detail>()
  const [failed, setFailed] = useState(false)
  const [request, setRequest] = useState<Request>()
  const [tab, setTab] = useState<Tab>('minutes')
  const minutes = useMinutes(meeting.id)
  const sharing = useSharing(signedIn)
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
  const voices = voicesIn(segments)
  const nameOf = namer(segments, notes?.speakers ?? [])
  const playing = segments.findLast((s) => s.start <= player.time)

  const asked = (next: Request) => {
    player.pause()
    setDetail((loaded) => loaded && { ...loaded, transcript_shared: true })
    setRequest(next)
  }
  const written = minutes.view?.minutes ?? undefined
  const document = written && (() => minutesMarkdown(meeting, title, written))
  const source =
    notes && followed && segments.length > 0
      ? () => ({ transcript: markdown(meeting, title, segments, notes, followed.todos), carried: followed.todos })
      : undefined
  const follow = async (part: Pick<Notes, 'follows' | 'title'>) => {
    change(part)
    if (!written) return
    // The minutes are there already, so the to-dos of the other meeting change places in them.
    const carried = part.follows ? await openTodos(part.follows).catch(() => []) : []
    minutes.change((m) => ({ ...m, todos: [...carried, ...m.todos.filter((todo) => todo.since === null)] }))
  }
  const hasWords = segments.length > 0 || written !== undefined || !!notes?.memo.trim()
  const upload = hasPages && hasWords ? meeting.upload : null
  const isKept = hasPage(upload) && !upload?.on
  if (request) return <AskedScreen request={request} onBack={() => setRequest(undefined)} />

  return (
    <div className="screen">
      <header className="meeting-bar">
        {upload && (upload.on || hasPage(upload)) ? (
          <PageState upload={upload} fails={pageFails} signedIn={signedIn} />
        ) : (
          <Whereabouts id={meeting.id} detail={detail} />
        )}
        {tab === 'transcript' && <RedoButton onRedo={() => redoTranscript(meeting.id)} onRedone={onRedone} />}
        {tab === 'transcript' && (
          <CopyButton
            look="ghost"
            size="icon"
            label="文字起こしをコピー"
            text={() => plainText(title, segments, notes)}
            disabled={segments.length === 0}
          />
        )}
        {tab === 'minutes' && document && <CopyButton look="ghost" size="icon" label="議事録をコピー" text={document} />}
        <DeleteButton
          title={title}
          shared={detail ? detail.transcript_shared || detail.minutes_shared || hasPage(meeting.upload) : false}
          onDelete={() => deleteMeeting(meeting.id)}
          onDeleted={onDeleted}
        />
        {upload ? (
          <SaveButton
            id={meeting.id}
            sharing={sharing}
            look={written ? 'primary' : 'plain'}
            label={pageLabel(upload, signedIn)}
            save={async () => isKept || upload.page === 'current' || updatePage(meeting, true)}
            onSaved={() => !isKept && !notes?.uploads && change({ uploads: true })}
          />
        ) : (
          document && (
            <SaveButton
              id={meeting.id}
              sharing={sharing}
              look="primary"
              label={detail?.minutes_shared ? 'Artifact Share で開く' : 'Artifact Share に保存'}
              save={() => saveShared(meeting.id, 'minutes', document())}
              onSaved={() => setDetail((loaded) => loaded && { ...loaded, minutes_shared: true })}
            />
          )
        )}
      </header>
      {/* Does not scroll, because the button above asks for it. */}
      <div className="meeting-notes">
        <SharingNotice sharing={sharing} />
      </div>
      <main className="page meeting">
        <div className="column">
          <TitleField notes={notes} meeting={meeting} onChange={(t) => change({ title: t })} />
          <p className="facts">
            {startedAt(meeting.id)}
            {meeting.seconds !== null && `、${duration(meeting.seconds)}`}
          </p>
          <FollowField meeting={meeting} meetings={meetings} notes={notes} onChange={follow} />
          {upload && <UploadField upload={meeting.upload} notes={notes} onChange={change} />}
          <div className="tabs" role="group" aria-label="表示する内容">
            {(Object.keys(TABS) as Tab[]).map((name) => (
              <button key={name} type="button" aria-pressed={tab === name} onClick={() => setTab(name)}>
                {TABS[name]}
              </button>
            ))}
          </div>
          {failed && <ErrorNote>文字起こしを読み込めませんでした。アプリを開き直してください</ErrorNote>}
          {minutes.failed && <ErrorNote>議事録を読み込めませんでした。アプリを開き直してください</ErrorNote>}

          {tab === 'minutes' && written && (
            <>
              {minutes.unsaved && (
                <ErrorNote>直した内容を保存できませんでした。PC の空き容量を確かめてください</ErrorNote>
              )}
              <MinutesEditor
                minutes={written}
                people={['自分', ...voices.map((voice, i) => notes?.speakers[i]?.trim() || voice), ...(followed?.speakers ?? [])]}
                locked={minutes.view?.work.state === 'writing'}
                onChange={minutes.change}
                onPlay={player.playFrom}
              />
              <MinutesRedo minutes={minutes} source={source} uploads={hasPages && notes?.uploads === true} />
            </>
          )}
          {tab === 'minutes' && !written && segments.length > 0 && (
            <MinutesMaker id={meeting.id} title={title} minutes={minutes} sharing={sharing} source={source} onAsked={asked} />
          )}
          {tab !== 'memo' && !written && detail && segments.length === 0 && (
            <p className="lead">話し声は見つかりませんでした。</p>
          )}
          {tab === 'transcript' && (
            <>
              {notes && (
                <VoiceNames
                  voices={voices}
                  isHeard={(voice) => voices.length === 1 || segments.some((s) => s.speaker === voice)}
                  names={notes.speakers}
                  onChange={(speakers) => change({ speakers })}
                />
              )}
              <ol className="transcript">
                {segments.map((segment) => (
                  <li
                    key={`${segment.source}${segment.start}`}
                    aria-current={player.started && segment === playing ? 'true' : undefined}
                  >
                    <span className="speaker">{nameOf(segment)}</span>
                    <p>{segment.text}</p>
                    <PlayFrom seconds={segment.start} onPlay={player.playFrom} />
                  </li>
                ))}
              </ol>
            </>
          )}
          {tab === 'memo' && <MemoField notes={notes} onChange={(memo) => change({ memo })} error={error} />}
        </div>
      </main>
      <Player player={player} length={meeting.seconds ?? 0} />
    </div>
  )
}

/** Lets the user name the voices from the PC. The transcript shows the names at once. */
function VoiceNames({ voices, isHeard, names, onChange }: {
  voices: string[]
  /** A new transcript may no longer hold a voice of the previous one. */
  isHeard: (voice: number) => boolean
  names: string[]
  onChange: (names: string[]) => void
}) {
  if (voices.length === 0) return null
  return (
    <div className="voice-names" role="group" aria-labelledby="voice-names">
      <span id="voice-names">相手の名前</span>
      {voices.map(
        (voice, i) =>
          isHeard(i) && (
            <input
              key={voice}
              aria-label={`${voice}の名前`}
              value={names[i] ?? ''}
              placeholder={voice}
              onChange={(e) => onChange(voices.map((_, j) => (j === i ? e.target.value : (names[j] ?? ''))))}
            />
          ),
      )}
    </div>
  )
}

/** Tells who can see the texts, and where they are besides this PC. */
function Whereabouts({ id, detail }: { id: number; detail: Detail | undefined }) {
  const shared = (['transcript', 'minutes'] as SharedText[]).filter((text) => detail?.[`${text}_shared`])
  return (
    <p className="whereabouts">
      {detail && <LockSimpleIcon size={14} />}
      <span>
        {detail && shared.length === 0 && 'この PC だけにあります'}
        {shared.map((text, i) => (
          <span key={text}>
            {i > 0 && 'と'}
            <button type="button" className="link" onClick={() => openShared(id, text).catch(console.error)}>
              {TABS[text]}
            </button>
          </span>
        ))}
        {shared.length > 0 && 'は Artifact Share にもあります'}
      </span>
    </p>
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
    <footer className="bar player" aria-label="音声">
      {player.failed ? (
        <ErrorNote>音声を再生できませんでした</ErrorNote>
      ) : (
        <>
          <Button
            look="ghost"
            size="icon"
            aria-label={player.playing ? '一時停止' : '音声を聞く'}
            onClick={player.playing ? player.pause : player.play}
            disabled={!player.ready}
          >
            {player.playing ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
          </Button>
          <span className="time">{clock(player.time)}</span>
          <input
            type="range"
            aria-label="再生する位置"
            aria-valuetext={clock(player.time)}
            min={0}
            max={length}
            step={1}
            value={player.time}
            style={{ '--share': length > 0 ? player.time / length : 0 } as CSSProperties}
            disabled={!player.ready}
            onChange={(e) => player.seek(e.target.valueAsNumber)}
          />
          <span className="time">{clock(length)}</span>
          <span className="whereabouts">
            <LockSimpleIcon size={14} />
            音声はこの PC だけ
          </span>
        </>
      )}
    </footer>
  )
}

/** Reads the recording again, for example after an update that understands speech better. */
function RedoButton({ onRedo, onRedone }: { onRedo: () => Promise<void>; onRedone: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [failed, setFailed] = useState(false)
  const redo = async () => {
    try {
      await onRedo()
      await onRedone()
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
  }
  return (
    <>
      <Button look="ghost" title="文字起こしをやり直す" onClick={() => dialog.current?.showModal()}>
        <ArrowClockwiseIcon />
        やり直す
      </Button>
      <dialog ref={dialog} aria-labelledby="redo-title" onClose={() => setFailed(false)}>
        <h2 id="redo-title">録音から文字起こしをやり直しますか？</h2>
        <p>いまのアプリで、最初から文字にします。以前の版で録音した会議は、前より正確になることがあります。</p>
        <p>終わると、いまの文字起こしと入れ替わります。途中でやめれば元に戻せます。相手の名前、メモ、議事録は残ります。</p>
        {failed && <ErrorNote>始められませんでした。もう一度お試しください</ErrorNote>}
        <div className="dialog-actions">
          <Button onClick={() => dialog.current?.close()}>やめる</Button>
          <Button look="primary" onClick={redo}>
            文字起こしをやり直す
          </Button>
        </div>
      </dialog>
    </>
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
      <Button look="ghost" size="icon" aria-label="削除" title="削除" onClick={() => dialog.current?.showModal()}>
        <TrashIcon />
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
