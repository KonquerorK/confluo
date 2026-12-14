import React, { useEffect, useRef } from 'react'
import type { ConversationDetail } from '../../lib/contract'
import Message from './Message'

interface MessageListProps {
  conversation?: ConversationDetail
}

export default function MessageList({ conversation }: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [conversation?.messages])

  if (!conversation || conversation.messages.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-muted-foreground">Start a conversation</div>
      </div>
    )
  }

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
      {conversation.messages.map((msg) => (
        <Message key={msg.id} message={msg} />
      ))}
    </div>
  )
}
