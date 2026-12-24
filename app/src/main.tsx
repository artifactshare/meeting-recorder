import { IconContext } from '@phosphor-icons/react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './app'
import { NoticeScreen } from './notice-screen'
import '@fontsource-variable/geist'
import '@fontsource-variable/noto-sans-jp'
import './app.css'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root')
createRoot(root).render(
  <StrictMode>
    <IconContext value={{ weight: 'bold', size: 16 }}>
      {location.hash === '#notice' ? <NoticeScreen /> : <App />}
    </IconContext>
  </StrictMode>,
)
