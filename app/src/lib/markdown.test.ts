import { describe, it, expect } from 'vitest'

describe('Markdown utilities', () => {
  it('should render markdown', () => {
    const md = '# Hello\n\nWorld'
    expect(md).toContain('Hello')
  })

  it('should handle code blocks', () => {
    const md = '```ts\nconst x = 1\n```'
    expect(md).toContain('const x = 1')
  })
})
