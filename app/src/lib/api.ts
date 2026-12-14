import { invoke, listen } from '@tauri-apps/api/core'
import type {
  Commands,
  Events,
  ChatChunkEvent,
  ChatDoneEvent,
  ConversationSummary,
  ConversationDetail,
  ProviderEntry,
  ModelEntry,
  ProviderTestResult,
  ServerStatus,
  AppSettings,
} from './contract'

/**
 * Type-safe IPC layer. In Tauri mode, calls the backend.
 * In mock mode (development), uses in-memory simulation.
 */

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public statusCode?: number
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

let mockMode = false

export function setApiMode(mock: boolean) {
  mockMode = mock
}

export function isApiMockMode(): boolean {
  return mockMode
}

// Command wrappers
export async function newConversation(): Promise<string> {
  if (mockMode) {
    const { mockNewConversation } = await import('./mock')
    return mockNewConversation()
  }
  return invoke<string>('new_conversation')
}

export async function listConversations(query?: string): Promise<ConversationSummary[]> {
  if (mockMode) {
    const { mockListConversations } = await import('./mock')
    return mockListConversations(query)
  }
  return invoke<ConversationSummary[]>('list_conversations', { query })
}

export async function getConversation(id: string): Promise<ConversationDetail> {
  if (mockMode) {
    const { mockGetConversation } = await import('./mock')
    return mockGetConversation(id)
  }
  return invoke<ConversationDetail>('get_conversation', { id })
}

export async function renameConversation(id: string, title: string): Promise<void> {
  if (mockMode) {
    const { mockRenameConversation } = await import('./mock')
    return mockRenameConversation(id, title)
  }
  return invoke('rename_conversation', { id, title })
}

export async function deleteConversation(id: string): Promise<void> {
  if (mockMode) {
    const { mockDeleteConversation } = await import('./mock')
    return mockDeleteConversation(id)
  }
  return invoke('delete_conversation', { id })
}

export async function pinConversation(id: string, pinned: boolean): Promise<void> {
  if (mockMode) {
    const { mockPinConversation } = await import('./mock')
    return mockPinConversation(id, pinned)
  }
  return invoke('pin_conversation', { id, pinned })
}

export async function sendMessage(
  conversationId: string,
  model: string,
  content: string,
  parentMessageId?: string
): Promise<void> {
  if (mockMode) {
    const { mockSendMessage } = await import('./mock')
    return mockSendMessage(conversationId, model, content, parentMessageId)
  }
  return invoke('send_message', { conversation_id: conversationId, model, content, parent_message_id: parentMessageId })
}

export async function stopGeneration(): Promise<void> {
  if (mockMode) {
    return
  }
  return invoke('stop_generation')
}

export async function getProviders(): Promise<ProviderEntry[]> {
  if (mockMode) {
    const { mockGetProviders } = await import('./mock')
    return mockGetProviders()
  }
  return invoke<ProviderEntry[]>('get_providers')
}

export async function saveProvider(provider: ProviderEntry): Promise<void> {
  if (mockMode) {
    const { mockSaveProvider } = await import('./mock')
    return mockSaveProvider(provider)
  }
  return invoke('save_provider', provider)
}

export async function deleteProvider(id: string): Promise<void> {
  if (mockMode) {
    const { mockDeleteProvider } = await import('./mock')
    return mockDeleteProvider(id)
  }
  return invoke('delete_provider', { id })
}

export async function testProvider(id: string): Promise<ProviderTestResult> {
  if (mockMode) {
    const { mockTestProvider } = await import('./mock')
    return mockTestProvider(id)
  }
  return invoke<ProviderTestResult>('test_provider', { id })
}

export async function listModels(): Promise<ModelEntry[]> {
  if (mockMode) {
    const { mockListModels } = await import('./mock')
    return mockListModels()
  }
  return invoke<ModelEntry[]>('list_models')
}

export async function getSettings(): Promise<AppSettings> {
  if (mockMode) {
    const { mockGetSettings } = await import('./mock')
    return mockGetSettings()
  }
  return invoke<AppSettings>('get_settings')
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  if (mockMode) {
    const { mockSaveSettings } = await import('./mock')
    return mockSaveSettings(settings)
  }
  return invoke('save_settings', settings)
}

export async function serverStatus(): Promise<ServerStatus> {
  if (mockMode) {
    const { mockServerStatus } = await import('./mock')
    return mockServerStatus()
  }
  return invoke<ServerStatus>('server_status')
}

// Event listeners
export async function onChatChunk(callback: (event: ChatChunkEvent) => void): Promise<() => void> {
  if (mockMode) {
    const { mockOnChatChunk } = await import('./mock')
    return mockOnChatChunk(callback)
  }
  return listen<ChatChunkEvent>('chat:chunk', (event) => {
    callback(event.payload)
  }).then((unlisten) => unlisten)
}

export async function onChatDone(callback: (event: ChatDoneEvent) => void): Promise<() => void> {
  if (mockMode) {
    const { mockOnChatDone } = await import('./mock')
    return mockOnChatDone(callback)
  }
  return listen<ChatDoneEvent>('chat:done', (event) => {
    callback(event.payload)
  }).then((unlisten) => unlisten)
}

export async function onChatTitle(callback: (title: string) => void): Promise<() => void> {
  if (mockMode) {
    return () => {}
  }
  return listen<{ conversation_id: string; title: string }>('chat:title', (event) => {
    callback(event.payload.title)
  }).then((unlisten) => unlisten)
}
