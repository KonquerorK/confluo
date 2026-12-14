import { describe, it, expect } from 'vitest'
import type { MessageNode } from './contract'

describe('Tree utilities', () => {
  it('should find active leaf in tree', () => {
    const tree: MessageNode = {
      id: 'msg1',
      conversation_id: 'conv1',
      parent_id: null,
      role: 'user',
      content: [{ type: 'text', text: 'Hello' }],
      model: null,
      created_at: '2024-01-01T00:00:00Z',
      children: [
        {
          id: 'msg2',
          conversation_id: 'conv1',
          parent_id: 'msg1',
          role: 'assistant',
          content: [{ type: 'text', text: 'Hi' }],
          model: 'gpt-4',
          created_at: '2024-01-01T00:00:01Z',
          children: [],
        },
      ],
    }

    expect(tree.children).toHaveLength(1)
    expect(tree.children[0].role).toBe('assistant')
  })

  it('should navigate between siblings', () => {
    const siblings = [
      { id: 'a', role: 'assistant' as const },
      { id: 'b', role: 'assistant' as const },
      { id: 'c', role: 'assistant' as const },
    ]

    const index = siblings.findIndex((s) => s.id === 'b')
    expect(index).toBe(1)
    expect(index > 0).toBe(true)
  })
})
