import { CheckCircleIcon } from '@phosphor-icons/react'
import { type ReactNode, useState } from 'react'

import { type Setup, tryRecording } from './api'
import { Button, ErrorNote } from './parts'

/** What to do before the first meeting. Goes away when all is done. */
export function SetupSteps({ setup, onTried }: { setup: Setup; onTried: () => Promise<void> }) {
  const { model, mic_heard } = setup
  if (model.state === 'ready' && mic_heard) return null
  return (
    <section className="setup-steps">
      <h2>はじめに</h2>
      <ul className="setup">
        <Step name="録音の確認" done={mic_heard}>
          <TryRecording onTried={onTried} />
        </Step>
        <Step name="文字起こしの準備" done={model.state === 'ready'}>
          {model.state !== 'ready' && (
            <div className="setup-download">
              <p>
                {model.state === 'waiting'
                  ? 'ダウンロードが止まっています。ネットワークと PC の空き容量を確かめてください。自動でやり直します'
                  : '約 470 MB をダウンロードしています。終わる前でも録音できます'}
              </p>
              <progress aria-label="ダウンロードの進み具合" value={model.share} max={1} />
              <span className="time">{Math.floor(model.share * 100)}%</span>
            </div>
          )}
        </Step>
      </ul>
    </section>
  )
}

function Step({ name, done, children }: { name: string; done: boolean; children: ReactNode }) {
  return (
    <li>
      <h3>{name}</h3>
      {done ? (
        <p className="setup-done">
          <CheckCircleIcon weight="fill" />
          できました
        </p>
      ) : (
        children
      )}
    </li>
  )
}

function TryRecording({ onTried }: { onTried: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'trying' | 'silent' | 'failed'>('idle')
  const run = async () => {
    setState('trying')
    try {
      const heard = await tryRecording()
      await onTried()
      setState(heard ? 'idle' : 'silent')
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  return (
    <>
      <p aria-live="polite">
        {state === 'trying'
          ? '確かめています。録音してよいか聞かれたら、許可してください'
          : 'マイクの音が入るかを確かめます。ここで試した音は残しません'}
      </p>
      <Button onClick={run} disabled={state === 'trying'}>
        {state === 'trying' ? '確認中' : '確かめる'}
      </Button>
      {state === 'silent' && (
        <ErrorNote>
          マイクの音が入りませんでした。PC の設定でマイクが許可されているか、ミュートになっていないかを確かめてから、もう一度お試しください
        </ErrorNote>
      )}
      {state === 'failed' && <ErrorNote>録音を始められませんでした。もう一度お試しください</ErrorNote>}
    </>
  )
}
