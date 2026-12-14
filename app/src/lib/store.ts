import { create } from 'zustand'
import type { Theme } from './contract'

export interface UiState {
  // Theme & appearance
  theme: Theme
  setTheme: (theme: Theme) => void

  // Chat UI state
  currentConversationId: string | null
  setCurrentConversationId: (id: string | null) => void

  activeLeafId: string | null
  setActiveLeafId: (id: string | null) => void

  // Modal states
  showSettings: boolean
  setShowSettings: (show: boolean) => void

  showCommandPalette: boolean
  setShowCommandPalette: (show: boolean) => void

  // Sidebar state
  sidebarCollapsed: boolean
  setSidebarCollapsed: (collapsed: boolean) => void

  // Settings tabs
  settingsTab: 'appearance' | 'general' | 'server' | 'privacy' | 'providers'
  setSettingsTab: (tab: 'appearance' | 'general' | 'server' | 'privacy' | 'providers') => void

  // Streaming state
  isStreaming: boolean
  setIsStreaming: (streaming: boolean) => void

  currentChunkBuffer: string
  setCurrentChunkBuffer: (buffer: string) => void
}

export const useStore = create<UiState>((set) => ({
  theme: 'dark',
  setTheme: (theme) => set({ theme }),

  currentConversationId: null,
  setCurrentConversationId: (id) => set({ currentConversationId: id }),

  activeLeafId: null,
  setActiveLeafId: (id) => set({ activeLeafId: id }),

  showSettings: false,
  setShowSettings: (show) => set({ showSettings: show }),

  showCommandPalette: false,
  setShowCommandPalette: (show) => set({ showCommandPalette: show }),

  sidebarCollapsed: false,
  setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),

  settingsTab: 'appearance',
  setSettingsTab: (tab) => set({ settingsTab: tab }),

  isStreaming: false,
  setIsStreaming: (streaming) => set({ isStreaming: streaming }),

  currentChunkBuffer: '',
  setCurrentChunkBuffer: (buffer) => set({ currentChunkBuffer: buffer }),
}))
