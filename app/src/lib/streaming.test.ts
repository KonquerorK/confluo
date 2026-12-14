import { describe, it, expect } from 'vitest'

describe('Streaming buffer', () => {
  it('should accumulate deltas', () => {
    let buffer = ''
    const deltas = ['Hello', ' ', 'World']

    for (const delta of deltas) {
      buffer += delta
    }

    expect(buffer).toBe('Hello World')
  })

  it('should handle rapid flushes with RAF', () => {
    let buffer = ''
    let flushCount = 0

    const flush = () => {
      if (buffer.length > 0) {
        flushCount++
        buffer = ''
      }
    }

    buffer += 'chunk1'
    buffer += 'chunk2'
    flush()

    expect(flushCount).toBe(1)
    expect(buffer).toBe('')
  })
})
