import { IconContext } from '@phosphor-icons/react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './app'
import './app.css'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root')
createRoot(root).render(
  <StrictMode>
    <IconContext value={{ weight: 'bold', size: 18 }}>
      <App />
    </IconContext>
  </StrictMode>,
)
