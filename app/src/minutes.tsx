import { ArrowLeftIcon, PlayIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'

import {
  type Assistant,
  type Minutes,
  type MinutesView,
  type SharedText,
  askAssistant,
  cancelSignIn,
  finishSignIn,
  loadAssistants,
  loadMinutes,
  openShared,
  saveShared,
  startSignIn,
  stopMinutes,
  writeMinutes,
} from './api'
import { clock, minutesRequest, secondsAt, writingRequest } from './format'
import { Button, CopyButton, ErrorNote } from './parts'

const NAMES: Record<Assistant, string> = { claude: 'Claude', chatgpt: 'ChatGPT' }
const POLL_MS = 1000

/** What was handed to an AI in the browser. */
export type Request = { assistant: Assistant; prompt: string; opened: boolean }

/** The minutes of a meeting, and the work on them, which goes on when the screen is left. */
export function useMinutes(id: number) {
  const [view, setView] = useState<MinutesView>()
  const [failed, setFailed] = useState(false)
  // Goes up when the user acts, so that an answer from before that is dropped.
  const turn = useRef(0)
  const load = async () => {
    const mine = turn.current
    try {
      const next = await loadMinutes(id)
      if (turn.current === mine) {
        setView(next)
        setFailed(false)
      }
    } catch (e) {
      console.error(e)
      if (turn.current === mine) setFailed(true)
    }
  }
  const writing = view?.work.state === 'writing'
  useEffect(() => {
    void load()
    const timer = writing ? setInterval(load, POLL_MS) : undefined
    return () => {
      turn.current += 1
      clearInterval(timer)
    }
  }, [id, writing])

  const act = async (action: Promise<void>) => {
    turn.current += 1
    try {
      await action
    } catch (e) {
      console.error(e)
    }
    await load()
  }
  return {
    view,
    failed,
    write: (assistant: Assistant, transcript: string) => act(writeMinutes(id, assistant, writingRequest(transcript))),
    stop: () => act(stopMinutes(id)),
  }
}

type Sharing =
  | { step: 'idle' | 'opening' | 'saving' | 'sign-in-failed' | 'save-failed' }
  | { step: 'signing-in'; code: string }

/** Saves texts to Artifact Share. The first time, the user has to agree in the browser. */
export function useSharing(id: number, signedIn: boolean) {
  const [state, setState] = useState<Sharing>({ step: 'idle' })
  // Goes up when a try is given up, so that its late answers change nothing.
  const turn = useRef(0)
  useEffect(
    () => () => {
      turn.current += 1
      void cancelSignIn()
    },
    [],
  )

  /** Answers the address, or nothing if it did not work or was given up. */
  const share = async (text: SharedText, markdown: string): Promise<string | undefined> => {
    const mine = ++turn.current
    const givenUp = () => turn.current !== mine
    if (!signedIn) {
      setState({ step: 'opening' })
      try {
        const code = await startSignIn()
        if (givenUp()) return
        setState({ step: 'signing-in', code })
        await finishSignIn()
      } catch (e) {
        console.error(e)
        if (!givenUp()) setState({ step: 'sign-in-failed' })
        return
      }
      if (givenUp()) return
    }
    setState({ step: 'saving' })
    try {
      const url = await saveShared(id, text, markdown)
      if (givenUp()) return
      setState({ step: 'idle' })
      return url
    } catch (e) {
      console.error(e)
      if (!givenUp()) setState({ step: 'save-failed' })
    }
  }
  const giveUp = () => {
    turn.current += 1
    void cancelSignIn()
    setState({ step: 'idle' })
  }
  return { state, share, giveUp }
}

function useAssistants(): Assistant[] | undefined {
  const [assistants, setAssistants] = useState<Assistant[]>()
  useEffect(() => {
    let current = true
    loadAssistants().then(
      (found) => current && setAssistants(found),
      () => current && setAssistants([]),
    )
    return () => {
      current = false
    }
  }, [])
  return assistants
}

type SharingWork = ReturnType<typeof useSharing>

/** What the user has to do for Artifact Share, or what went wrong with it. */
export function SharingNotice({ sharing }: { sharing: SharingWork }) {
  switch (sharing.state.step) {
    case 'signing-in': {
      const { code } = sharing.state
      return (
        <section className="notice" aria-label="Artifact Share へのログイン">
          <div>
            <h2 aria-live="polite">ブラウザで許可してください</h2>
            <p>
              Artifact Share の画面に、右のコードが出ていることを確かめて許可します。初めての PC では「新しいクライアントを作成」を選びます
            </p>
          </div>
          <p className="sign-in-code">{`${code.slice(0, 4)}-${code.slice(4)}`}</p>
          <Button onClick={sharing.giveUp}>やめる</Button>
        </section>
      )
    }
    case 'sign-in-failed':
      return <ErrorNote>Artifact Share にログインできませんでした。もう一度お試しください</ErrorNote>
    case 'save-failed':
      return <ErrorNote>Artifact Share に保存できませんでした。ネットワークを確かめて、もう一度お試しください</ErrorNote>
    default:
      return null
  }
}

const isBusy = ({ state }: SharingWork) => ['opening', 'signing-in', 'saving'].includes(state.step)

function sharingLabel({ state }: SharingWork, label: string): string {
  return state.step === 'saving' ? '保存しています' : state.step === 'opening' ? 'ブラウザを開いています' : label
}

/** Saves the minutes to Artifact Share and opens them there. */
export function SaveButton({ id, sharing, document, shared, onShared }: {
  id: number
  sharing: SharingWork
  document: () => string
  shared: boolean
  onShared: () => void
}) {
  const open = async () => {
    if (!(await sharing.share('minutes', document()))) return
    onShared()
    await openShared(id, 'minutes').catch(console.error)
  }
  return (
    <Button look="primary" onClick={open} disabled={isBusy(sharing)}>
      <span aria-live="polite">{sharingLabel(sharing, shared ? 'Artifact Share で開く' : 'Artifact Share に保存')}</span>
    </Button>
  )
}

/** Stands where the minutes will be. */
export function MinutesMaker({ title, minutes, sharing, transcript, onAsked }: {
  title: string
  minutes: ReturnType<typeof useMinutes>
  sharing: SharingWork
  /** Not there until the transcript is loaded, or if nobody spoke. */
  transcript: (() => string) | undefined
  onAsked: (request: Request) => void
}) {
  const assistants = useAssistants()
  const [wantsBrowser, setWantsBrowser] = useState(false)
  const work = minutes.view?.work
  if (!minutes.view || !assistants) return null
  if (work?.state === 'writing') return <Writing assistant={work.assistant} onStop={minutes.stop} />

  const askInBrowser = async (assistant: Assistant) => {
    if (!transcript) return
    const url = await sharing.share('transcript', transcript())
    if (!url) return
    const prompt = minutesRequest(title, url)
    const opened = await askAssistant(assistant, prompt).then(
      () => true,
      () => false,
    )
    onAsked({ assistant, prompt, opened })
  }
  const inBrowser = wantsBrowser || assistants.length === 0
  const choices: Assistant[] = inBrowser ? ['claude', 'chatgpt'] : assistants
  const ask = (assistant: Assistant) =>
    inBrowser ? askInBrowser(assistant) : transcript && minutes.write(assistant, transcript())
  const label = (assistant: Assistant) => `${NAMES[assistant]} ${inBrowser ? 'に頼む' : 'で作る'}`

  return (
    <section className="minutes-maker">
      <h2>議事録を作る</h2>
      <p className="lead">
        決まったこと、やること、話したことにまとめます。
        {inBrowser
          ? '文字起こしとメモを、自分だけが見られるファイルとして Artifact Share に保存し、ブラウザの AI に頼みます。'
          : '文字起こしとメモを、この PC でログイン済みの AI に送ります。'}
        音声は送りません。
      </p>
      {work?.state === 'failed' && <WriteError assistant={work.assistant} />}
      <div className="actions">
        {choices.map((assistant, i) => (
          <Button
            key={assistant}
            look={i === 0 ? 'primary' : 'plain'}
            onClick={() => ask(assistant)}
            disabled={!transcript || isBusy(sharing)}
          >
            {i === 0 ? sharingLabel(sharing, label(assistant)) : label(assistant)}
          </Button>
        ))}
        {!inBrowser && (
          <Button look="ghost" onClick={() => setWantsBrowser(true)}>
            ブラウザの AI に頼む
          </Button>
        )}
      </div>
    </section>
  )
}

/** Below finished minutes. */
export function MinutesRedo({ minutes, transcript }: {
  minutes: ReturnType<typeof useMinutes>
  transcript: (() => string) | undefined
}) {
  const assistants = useAssistants()
  const work = minutes.view?.work
  if (work?.state === 'writing') return <Writing assistant={work.assistant} onStop={minutes.stop} />
  return (
    <footer className="minutes-redo">
      {work?.state === 'failed' && <WriteError assistant={work.assistant} />}
      <p className="facts">
        Artifact Share には、自分だけが見られるファイルとして保存します。共有する相手は、そこで選びます
      </p>
      <div className="actions">
        {assistants?.map((assistant) => (
          <Button
            key={assistant}
            onClick={() => transcript && minutes.write(assistant, transcript())}
            disabled={!transcript}
          >
            {NAMES[assistant]} で作り直す
          </Button>
        ))}
      </div>
    </footer>
  )
}

function Writing({ assistant, onStop }: { assistant: Assistant; onStop: () => void }) {
  return (
    <section className="notice" aria-label="議事録づくり">
      <div>
        <h2 aria-live="polite">{NAMES[assistant]} が議事録を書いています</h2>
        <p>長い会議では数分かかります。ほかの画面に移っても続きます</p>
      </div>
      <Button onClick={onStop}>やめる</Button>
    </section>
  )
}

function WriteError({ assistant }: { assistant: Assistant }) {
  const name = NAMES[assistant]
  return (
    <ErrorNote>
      {name} で議事録を作れませんでした。{name} にログインしているか、使える量が残っているかを確かめてください
    </ErrorNote>
  )
}

export function MinutesDocument({ minutes, onPlay }: { minutes: Minutes; onPlay: (seconds: number) => void }) {
  const time = (at: string | null) => {
    const seconds = at ? secondsAt(at) : undefined
    return seconds === undefined ? null : <PlayFrom seconds={seconds} onPlay={onPlay} />
  }
  return (
    <div className="minutes-document">
      <p>{minutes.overview}</p>
      <h2>決まったこと</h2>
      {minutes.decisions.length === 0 && <p className="facts">ありません</p>}
      <ul>
        {minutes.decisions.map((decision, i) => (
          <li key={i}>
            <span>{decision.text}</span>
            {time(decision.at)}
          </li>
        ))}
      </ul>
      <h2>やること</h2>
      {minutes.todos.length === 0 ? (
        <p className="facts">ありません</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">やること</th>
              <th scope="col">担当</th>
              <th scope="col">期限</th>
              <th scope="col">
                <span className="hidden">時刻</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {minutes.todos.map((todo, i) => (
              <tr key={i}>
                <td>{todo.what}</td>
                <td>{todo.who}</td>
                <td>{todo.due}</td>
                <td>{time(todo.at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2>話したこと</h2>
      {minutes.topics.map((topic, i) => (
        <section key={i}>
          <h3>
            <span>{topic.title}</span>
            {time(topic.at)}
          </h3>
          <ul className="points">
            {topic.points.map((point, j) => (
              <li key={j}>{point}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

/** A time in the recording, which plays from there. */
export function PlayFrom({ seconds, onPlay }: { seconds: number; onPlay: (seconds: number) => void }) {
  return (
    <button type="button" className="play-from" aria-label={`${clock(seconds)} から聞く`} onClick={() => onPlay(seconds)}>
      <PlayIcon weight="fill" size={10} />
      {clock(seconds)}
    </button>
  )
}

/** After the AI was opened. The user still has to send the request there. */
export function AskedScreen({ request, onBack }: { request: Request; onBack: () => void }) {
  const name = NAMES[request.assistant]
  const [opened, setOpened] = useState(request.opened)
  const reopen = () =>
    askAssistant(request.assistant, request.prompt).then(
      () => setOpened(true),
      () => setOpened(false),
    )
  return (
    <main className="page">
      <div className="column asked">
        <Button look="ghost" onClick={onBack}>
          <ArrowLeftIcon />
          会議に戻る
        </Button>
        <h1>{opened ? `${name} を開きました。依頼を送信してください` : `依頼を ${name} に貼り付けてください`}</h1>
        {opened ? (
          <p className="lead">入力欄に次の依頼が入っています。空のときは、コピーして貼り付けてください。</p>
        ) : (
          <ErrorNote>ブラウザを開けませんでした。次の依頼をコピーして、{name} に貼り付けてください</ErrorNote>
        )}
        <pre>{request.prompt}</pre>
        <div className="actions">
          <CopyButton look="primary" label="依頼をコピー" text={() => request.prompt} />
          <Button onClick={reopen}>{name} をもう一度開く</Button>
        </div>
        <p className="facts">
          {name} が文字起こしを読めないときは、{name} の設定で Artifact Share をコネクタに追加してください。
        </p>
      </div>
    </main>
  )
}
