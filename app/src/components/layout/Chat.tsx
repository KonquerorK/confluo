import React, { useState, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import * as api from '../../lib/api'
import { useStore } from '../../lib/store'
import MessageList from './MessageList'
import Composer from './Composer'

export default function Chat() {
  const { t } = useTranslation()
  const { currentConversationId } = useStore()

  const { data: conversation, isLoading, error } = useQuery({
    queryKey: ['conversation', currentConversationId],
    queryFn: () => {
      if (!currentConversationId) return null
      return api.getConversation(currentConversationId)
    },
    enabled: !!currentConversationId,
  })

  if (!currentConversationId) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-background">
        <div className="text-muted-foreground text-lg">{t('new_conversation')}</div>
      </div>
    )
  }

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center bg-background">
        <div className="text-muted-foreground">{t('loading')}</div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex-1 flex items-center justify-center bg-background">
        <div className="text-red-600">{t('error')}</div>
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col h-screen bg-background">
      {/* Header */}
      <div className="border-b border-border p-4">
        <h1 className="text-lg font-semibold text-foreground">{conversation?.title || 'Chat'}</h1>
      </div>

      {/* Messages */}
      <MessageList conversation={conversation} />

      {/* Composer */}
      <Composer conversationId={currentConversationId} />
    </div>
  )
}
