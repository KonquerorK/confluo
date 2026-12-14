import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from './lib/store'
import { initMockApi } from './lib/mock'
import Sidebar from './components/layout/Sidebar'
import Chat from './components/layout/Chat'
import CommandPalette from './components/CommandPalette'

export default function App() {
  const { t } = useTranslation()
  const [initialized, setInitialized] = useState(false)
  const { theme, setTheme } = useStore()

  useEffect(() => {
    // Initialize mock API for development
    initMockApi()
    setInitialized(true)

    // Apply theme
    const root = document.documentElement
    if (theme === 'system') {
      const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches
      root.setAttribute('data-theme', isDark ? 'dark' : 'light')
    } else {
      root.setAttribute('data-theme', theme)
    }
  }, [theme])

  if (!initialized) {
    return <div className="flex items-center justify-center w-screen h-screen">{t('loading')}</div>
  }

  return (
    <div data-theme={theme} className="flex h-screen bg-background text-foreground">
      <Sidebar />
      <Chat />
      <CommandPalette />
    </div>
  )
}
