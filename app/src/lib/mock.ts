import type {
  ConversationSummary,
  ConversationDetail,
  ProviderEntry,
  ModelEntry,
  ProviderTestResult,
  ServerStatus,
  AppSettings,
  MessageNode,
  Role,
  ChatChunkEvent,
  ChatDoneEvent,
} from './contract'
import { generateId } from './utils'

// Mock data storage
const mockStore = {
  conversations: new Map<string, { summary: ConversationSummary; detail: ConversationDetail }>(),
  providers: new Map<string, ProviderEntry>(),
  settings: null as AppSettings | null,
  chatListeners: new Map<string, { onChunk: (e: ChatChunkEvent) => void; onDone: (e: ChatDoneEvent) => void }>(),
}

export function initMockApi() {
  // Initialize with default data
  const defaultProvider: ProviderEntry = {
    id: 'openai-default',
    kind: 'openai',
    name: 'OpenAI',
    base_url: 'https://api.openai.com/v1',
    api_key_set: false,
  }

  mockStore.providers.set(defaultProvider.id, defaultProvider)

  mockStore.settings = {
    appearance: {
      theme: 'dark',
      accent_color: '#f2622e',
      font_ui: 'Inter',
      font_mono: 'JetBrains Mono',
      font_size: 14,
      density: 'comfortable',
    },
    general: {
      language: 'fr',
      send_on_enter: true,
      default_model: null,
    },
    server: {
      enabled: false,
      port: 11500,
      require_token: false,
      token: '',
    },
    privacy: {
      privacy_mode: false,
    },
  }
}

export async function mockNewConversation(): Promise<string> {
  const id = generateId()
  const now = new Date().toISOString()

  const summary: ConversationSummary = {
    id,
    title: 'New Conversation',
    created_at: now,
    updated_at: now,
    pinned: false,
    preview: '',
  }

  const detail: ConversationDetail = {
    id,
    title: 'New Conversation',
    messages: [],
  }

  mockStore.conversations.set(id, { summary, detail })
  return id
}

export async function mockListConversations(query?: string): Promise<ConversationSummary[]> {
  let results = Array.from(mockStore.conversations.values()).map((c) => c.summary)

  if (query) {
    const q = query.toLowerCase()
    results = results.filter((c) => c.title.toLowerCase().includes(q) || c.preview.toLowerCase().includes(q))
  }

  return results.sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
}

export async function mockGetConversation(id: string): Promise<ConversationDetail> {
  const data = mockStore.conversations.get(id)
  if (!data) throw new Error(`Conversation ${id} not found`)
  return data.detail
}

export async function mockRenameConversation(id: string, title: string): Promise<void> {
  const data = mockStore.conversations.get(id)
  if (!data) throw new Error(`Conversation ${id} not found`)
  data.summary.title = title
  data.detail.title = title
  data.summary.updated_at = new Date().toISOString()
}

export async function mockDeleteConversation(id: string): Promise<void> {
  mockStore.conversations.delete(id)
}

export async function mockPinConversation(id: string, pinned: boolean): Promise<void> {
  const data = mockStore.conversations.get(id)
  if (!data) throw new Error(`Conversation ${id} not found`)
  data.summary.pinned = pinned
}

export async function mockSendMessage(
  conversationId: string,
  model: string,
  content: string,
  _parentMessageId?: string
): Promise<void> {
  const data = mockStore.conversations.get(conversationId)
  if (!data) throw new Error(`Conversation ${conversationId} not found`)

  // Add user message
  const userMsg: MessageNode = {
    id: generateId(),
    conversation_id: conversationId,
    parent_id: _parentMessageId || null,
    role: 'user' as Role,
    content: [{ type: 'text', text: content }],
    model: null,
    created_at: new Date().toISOString(),
    children: [],
  }

  if (!_parentMessageId) {
    data.detail.messages.push(userMsg)
  } else {
    const parent = findMessage(data.detail.messages, _parentMessageId)
    if (parent) parent.children.push(userMsg)
  }

  // Simulate assistant response with streaming
  const assistantMsgId = generateId()
  const assistantMsg: MessageNode = {
    id: assistantMsgId,
    conversation_id: conversationId,
    parent_id: userMsg.id,
    role: 'assistant' as Role,
    content: [{ type: 'text', text: '' }],
    model,
    created_at: new Date().toISOString(),
    children: [],
  }

  userMsg.children.push(assistantMsg)

  // Simulate streaming with mock chunks
  const response = `Mock response from ${model}: I'm a mock assistant responding to: "${content}"\n\nThis is a simulated response for development purposes.`

  for (const char of response) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    const listeners = mockStore.chatListeners.get(conversationId)
    if (listeners) {
      listeners.onChunk({
        conversation_id: conversationId,
        message_id: assistantMsgId,
        delta: { type: 'text_delta', text: char },
      })
      if (assistantMsg.content[0].type === 'text') {
        assistantMsg.content[0].text += char
      }
    }
  }

  const listeners = mockStore.chatListeners.get(conversationId)
  if (listeners) {
    listeners.onDone({
      conversation_id: conversationId,
      message_id: assistantMsgId,
      finish_reason: 'stop',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
  }
}

function findMessage(messages: MessageNode[], id: string): MessageNode | null {
  for (const msg of messages) {
    if (msg.id === id) return msg
    const found = findMessage(msg.children, id)
    if (found) return found
  }
  return null
}

export async function mockGetProviders(): Promise<ProviderEntry[]> {
  return Array.from(mockStore.providers.values())
}

export async function mockSaveProvider(provider: ProviderEntry): Promise<void> {
  mockStore.providers.set(provider.id, provider)
}

export async function mockDeleteProvider(id: string): Promise<void> {
  mockStore.providers.delete(id)
}

export async function mockTestProvider(_id: string): Promise<ProviderTestResult> {
  return {
    success: true,
    message: 'Mock provider test passed',
  }
}

export async function mockListModels(): Promise<ModelEntry[]> {
  return [
    {
      id: 'openai/gpt-4o',
      source: 'cloud',
      name: 'GPT-4 Omni',
      capabilities: {
        vision: true,
        tools: true,
        reasoning: false,
        max_context: 128000,
      },
    },
    {
      id: 'anthropic/claude-3-sonnet',
      source: 'cloud',
      name: 'Claude 3 Sonnet',
      capabilities: {
        vision: true,
        tools: true,
        reasoning: true,
        max_context: 200000,
      },
    },
  ]
}

export async function mockGetSettings(): Promise<AppSettings> {
  if (!mockStore.settings) throw new Error('Settings not initialized')
  return mockStore.settings
}

export async function mockSaveSettings(settings: AppSettings): Promise<void> {
  mockStore.settings = settings
}

export async function mockServerStatus(): Promise<ServerStatus> {
  return {
    running: false,
    port: 11500,
    models_loaded: 0,
  }
}

export async function mockOnChatChunk(
  callback: (event: ChatChunkEvent) => void
): Promise<() => void> {
  const id = generateId()
  const listeners = mockStore.chatListeners.get(id) || { onChunk: callback, onDone: () => {} }
  listeners.onChunk = callback
  mockStore.chatListeners.set(id, listeners)

  return () => {
    mockStore.chatListeners.delete(id)
  }
}

export async function mockOnChatDone(
  callback: (event: ChatDoneEvent) => void
): Promise<() => void> {
  const id = generateId()
  const listeners = mockStore.chatListeners.get(id) || { onChunk: () => {}, onDone: callback }
  listeners.onDone = callback
  mockStore.chatListeners.set(id, listeners)

  return () => {
    mockStore.chatListeners.delete(id)
  }
}
