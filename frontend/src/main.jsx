import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'

import AIFAGen from './AIFAGen.jsx'
import SuspendedNotice from './components/common/SuspendedNotice.jsx'
import './index.css'
import './styles/app.css'
import './styles/motion.css'
import { applyTheme, watchSystem } from './lib/theme.js'

// Before the first render, so a dark-mode user never sees a white flash.
applyTheme()
watchSystem(() => {})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AIFAGen />
      <SuspendedNotice />
    </BrowserRouter>
  </StrictMode>
)
