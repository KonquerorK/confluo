import React from 'react'
import type { MessageNode } from '../../lib/contract'
import MarkdownContent from '../ui/MarkdownContent'

interface MessageProps {
  message: MessageNode
}

export default function Message({ message }: MessageProps) {
  const isAssistant = message.role === 'assistant'
  const isTool = message.role === 'tool'

  return (
    <div className={`flex gap-4 ${isAssistant ? 'justify-start' : 'justify-end'}`}>
      <div
        className={`max-w-2xl rounded-lg p-4 ${
          isAssistant
            ? 'bg-muted text-foreground'
            : isTool
              ? 'bg-blue-500/20 text-foreground'
              : 'bg-accent text-white'
        }`}
      >
        {message.content.map((block, idx) => {
          if (block.type === 'text') {
            return <MarkdownContent key={idx} content={block.text} />
          }
          if (block.type === 'image') {
            return (
              <img
                key={idx}
                src={block.source.type === 'url' ? block.source.url : `data:image/png;base64,${block.source.data}`}
                alt="Content"
                className="max-w-xs rounded-lg"
              />
            )
          }
          return null
        })}
      </div>
    </div>
  )
}
