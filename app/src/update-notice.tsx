import { useState } from 'react'

import { updateApp } from './api'
import { Button, ErrorNote } from './parts'

/** Offers a newer version that was already downloaded. */
export function UpdateNotice() {
  const [state, setState] = useState<'idle' | 'updating' | 'failed'>('idle')
  const update = async () => {
    setState('updating')
    try {
      await updateApp()
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  return (
    <section className="update" aria-labelledby="update">
      <div>
        <h2 id="update">新しいバージョンがあります</h2>
        <p>更新すると、アプリがいったん閉じて開き直します。録音した会議はそのまま残ります</p>
      </div>
      <Button onClick={update} disabled={state === 'updating'}>
        {state === 'updating' ? '更新しています' : '更新する'}
      </Button>
      {state === 'failed' && (
        <ErrorNote>更新できませんでした。今のバージョンはそのまま使えます。時間をおいて、もう一度お試しください</ErrorNote>
      )}
    </section>
  )
}
