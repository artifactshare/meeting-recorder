import { CheckCircleIcon } from '@phosphor-icons/react'
import { useCallback, useEffect, useState } from 'react'

import { type AgentSkill, installAgentSkill, loadAgentSkill, removeAgentSkill } from './api'
import { Button, ErrorNote } from './parts'

/** Lets the AI agents on this PC read the meetings. Shows nothing where there is no agent. */
export function AgentSkillSection() {
  const [skill, setSkill] = useState<AgentSkill>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => loadAgentSkill().then(setSkill, console.error), [])
  useEffect(() => void load(), [load])

  if (!skill || skill.agents.length === 0) return null
  const change = async (work: () => Promise<void>) => {
    setBusy(true)
    setFailed(false)
    try {
      await work()
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
    await load()
    setBusy(false)
  }
  const agents = skill.agents.join('、')
  return (
    <section className="offer" aria-labelledby="agent-skill">
      <div>
        <h2 id="agent-skill">AI エージェントから会議を読む</h2>
        {skill.installed ? (
          <p className="setup-done" role="status">
            <CheckCircleIcon weight="fill" />
            {agents} で「今日の会議で決まったことは？」のように聞けます
          </p>
        ) : (
          <p>
            {agents} に、会議の探し方と読み方を教えるファイルを入れます。読んだ文字起こしと議事録は、その AI のサービスに送られます。音声は送りません
          </p>
        )}
      </div>
      {skill.installed ? (
        <Button onClick={() => change(removeAgentSkill)} disabled={busy}>
          読めないようにする
        </Button>
      ) : (
        <Button onClick={() => change(installAgentSkill)} disabled={busy}>
          読めるようにする
        </Button>
      )}
      {failed && (
        <ErrorNote>
          変えられませんでした。Mac では、アプリを「アプリケーション」フォルダに入れてから、もう一度お試しください
        </ErrorNote>
      )}
    </section>
  )
}
