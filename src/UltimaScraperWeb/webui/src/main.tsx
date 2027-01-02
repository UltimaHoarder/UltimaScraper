import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { defaultThemeId } from './app/theme/theme-registry'
import { loadStoredThemeId } from './app/theme/theme-storage'
import { AppErrorBoundary } from './app/AppErrorBoundary'
import './index.css'
import App from './App.tsx'
import { forgetTokenFromBeforeWebUIServer } from './api/http'
import { initI18n } from './i18n/i18n'

document.documentElement.dataset.theme = loadStoredThemeId(defaultThemeId)
forgetTokenFromBeforeWebUIServer()

// The stored language loads before the first render so it never flashes English.
void initI18n().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </StrictMode>,
  )
})
