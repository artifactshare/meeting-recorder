import { type ReactNode, useEffect, useRef, useState } from 'react'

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
import { minutesRequest, secondsAt, writingRequest } from './format'
import { Button, CopyButton, ErrorNote, TopBar } from './parts'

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
function useSharing(id: number, signedIn: boolean) {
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

export function MinutesPanel({ id, title, signedIn, minutes, shared, transcript, document, onAsked, onShared }: {
  id: number
  title: string
  signedIn: boolean
  minutes: ReturnType<typeof useMinutes>
  /** Whether the minutes were saved to Artifact Share. */
  shared: boolean
  /** Not there until the transcript is loaded. */
  transcript: (() => string) | undefined
  /** The finished minutes as a document. */
  document: (() => string) | undefined
  onAsked: (request: Request) => void
  onShared: () => void
}) {
  const [assistants, setAssistants] = useState<Assistant[]>()
  const [inBrowser, setInBrowser] = useState(false)
  const sharing = useSharing(id, signedIn)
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

  const { step } = sharing.state
  const busy = step === 'opening' || step === 'saving'
  const work = minutes.view?.work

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
  const open = async () => {
    if (!document || !(await sharing.share('minutes', document()))) return
    onShared()
    await openShared(id, 'minutes').catch(console.error)
  }

  if (sharing.state.step === 'signing-in') {
    const { code } = sharing.state
    return (
      <Panel title="ブラウザで許可してください">
        <p className="sign-in-code">{`${code.slice(0, 4)}-${code.slice(4)}`}</p>
        <p className="minutes-hint">
          Artifact Share の画面に、このコードが出ていることを確かめて許可します。初めての PC では「新しいクライアントを作成」を選びます
        </p>
        <Button onClick={sharing.giveUp}>やめる</Button>
      </Panel>
    )
  }
  if (work?.state === 'writing') {
    return (
      <Panel title={`${NAMES[work.assistant]} が議事録を書いています`}>
        <p className="minutes-hint">長い会議では数分かかります。この画面を離れても続きます</p>
        <Button onClick={minutes.stop}>やめる</Button>
      </Panel>
    )
  }

  const problem = (
    <>
      {work?.state === 'failed' && (
        <ErrorNote>
          {NAMES[work.assistant]} で議事録を作れませんでした。{NAMES[work.assistant]} にログインしているか、使える量が残っているかを確かめてください
        </ErrorNote>
      )}
      {step === 'sign-in-failed' && (
        <ErrorNote>Artifact Share にログインできませんでした。もう一度お試しください</ErrorNote>
      )}
      {step === 'save-failed' && (
        <ErrorNote>Artifact Share に保存できませんでした。ネットワークを確かめて、もう一度お試しください</ErrorNote>
      )}
    </>
  )
  const saving = (label: string) => (
    <span aria-live="polite">
      {step === 'saving' ? '保存しています' : step === 'opening' ? 'ブラウザを開いています' : label}
    </span>
  )

  if (document) {
    return (
      <Panel title="議事録">
        <p className="minutes-hint">
          {shared
            ? 'Artifact Share に保存してあります。共有する相手は Artifact Share で選びます'
            : '自分だけが見られるファイルとして保存し、ブラウザで開きます。共有する相手はそこで選びます'}
        </p>
        {problem}
        <Button look="primary" onClick={open} disabled={busy}>
          {saving(shared ? 'Artifact Share で開く' : 'Artifact Share に保存')}
        </Button>
        {assistants?.map((assistant) => (
          <Button
            key={assistant}
            onClick={() => transcript && minutes.write(assistant, transcript())}
            disabled={!transcript || busy}
          >
            {NAMES[assistant]} で作り直す
          </Button>
        ))}
      </Panel>
    )
  }
  if (assistants && (inBrowser || assistants.length === 0)) {
    return (
      <Panel title="議事録を作る">
        <p className="minutes-hint">
          文字起こしとメモを、自分だけが見られるファイルとして Artifact Share に保存し、ブラウザの AI に頼みます。音声は送りません
        </p>
        {problem}
        <Button look="primary" onClick={() => askInBrowser('claude')} disabled={!transcript || busy}>
          {saving('Claude に頼む')}
        </Button>
        <Button onClick={() => askInBrowser('chatgpt')} disabled={!transcript || busy}>
          ChatGPT に頼む
        </Button>
      </Panel>
    )
  }
  return (
    <Panel title="議事録を作る">
      <p className="minutes-hint">文字起こしとメモを、この PC でログイン済みの AI に送ります。音声は送りません</p>
      {problem}
      {(assistants ?? (['claude'] as const)).map((assistant, i) => (
        <Button
          key={assistant}
          look={i === 0 ? 'primary' : 'plain'}
          onClick={() => transcript && minutes.write(assistant, transcript())}
          disabled={!transcript || !assistants}
        >
          {assistants ? `${NAMES[assistant]} で作る` : 'AI を探しています'}
        </Button>
      ))}
      {assistants && (
        <button type="button" className="link" onClick={() => setInBrowser(true)}>
          ブラウザの AI に頼む
        </button>
      )}
    </Panel>
  )
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="minutes" aria-label="議事録づくり">
      <h2 aria-live="polite">{title}</h2>
      {children}
    </section>
  )
}

export function MinutesDocument({ minutes, onPlay }: { minutes: Minutes; onPlay: (seconds: number) => void }) {
  const time = (at: string | null) => {
    const seconds = at ? secondsAt(at) : undefined
    if (seconds === undefined) return null
    return (
      <button type="button" className="link time" aria-label={`${at} から聞く`} onClick={() => onPlay(seconds)}>
        {at}
      </button>
    )
  }
  return (
    <div className="minutes-document">
      <p>{minutes.overview}</p>
      <h2>決まったこと</h2>
      {minutes.decisions.length === 0 && <p className="minutes-hint">ありません</p>}
      <ul>
        {minutes.decisions.map((decision, i) => (
          <li key={i}>
            {decision.text} {time(decision.at)}
          </li>
        ))}
      </ul>
      <h2>やること</h2>
      {minutes.todos.length === 0 ? (
        <p className="minutes-hint">ありません</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">やること</th>
              <th scope="col">担当</th>
              <th scope="col">期限</th>
            </tr>
          </thead>
          <tbody>
            {minutes.todos.map((todo, i) => (
              <tr key={i}>
                <td>
                  {todo.what} {time(todo.at)}
                </td>
                <td>{todo.who}</td>
                <td>{todo.due}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2>話したこと</h2>
      {minutes.topics.map((topic, i) => (
        <section key={i}>
          <h3>
            {topic.title} {time(topic.at)}
          </h3>
          <ul>
            {topic.points.map((point, j) => (
              <li key={j}>{point}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

/** After the AI was opened. The user still has to send the request there. */
export function AskedScreen({ request, title, onBack }: { request: Request; title: string; onBack: () => void }) {
  const name = NAMES[request.assistant]
  const [opened, setOpened] = useState(request.opened)
  const reopen = () =>
    askAssistant(request.assistant, request.prompt).then(
      () => setOpened(true),
      () => setOpened(false),
    )
  return (
    <>
      <TopBar onBack={onBack} backLabel="文字起こし" title={title} />
      <main className="asked-screen">
        <h1>{opened ? `${name} を開きました。依頼を送信してください` : `依頼を ${name} に貼り付けてください`}</h1>
        {opened ? (
          <p>入力欄に次の依頼が入っています。空のときは、コピーして貼り付けてください。</p>
        ) : (
          <ErrorNote>ブラウザを開けませんでした。次の依頼をコピーして、{name} に貼り付けてください</ErrorNote>
        )}
        <pre>{request.prompt}</pre>
        <div className="asked-actions">
          <CopyButton look="primary" label="依頼をコピー" text={() => request.prompt} />
          <Button onClick={reopen}>{name} をもう一度開く</Button>
        </div>
        <p className="asked-hint">
          {name} が文字起こしを読めないときは、{name} の設定で Artifact Share をコネクタに追加してください。
        </p>
      </main>
    </>
  )
}
