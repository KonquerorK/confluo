import React, { useState, useRef, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient, useQuery } from '@tanstack/react-query'
import { Send, Square } from 'lucide-react'
import * as api from '../../lib/api'
import { useStore } from '../../lib/store'

interface ComposerProps {
  conversationId: string
}

export default function Composer({ conversationId }: ComposerProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [message, setMessage] = useState('')
  const { isStreaming, setIsStreaming } = useStore()

  const { data: models = [] } = useQuery({
    queryKey: ['models'],
    queryFn: api.listModels,
  })

  const { data: settings } = useQuery({
    queryKey: ['settings'],
    queryFn: api.getSettings,
  })

  const selectedModel = settings?.general.default_model || (models[0]?.id ?? '')

  const sendMutation = useMutation({
    mutationFn: () => {
      setIsStreaming(true)
      return api.sendMessage(conversationId, selectedModel, message)
    },
    onSuccess: () => {
      setMessage('')
      queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] })
      setIsStreaming(false)
    },
    onError: () => {
      setIsStreaming(false)
    },
  })

  const stopMutation = useMutation({
    mutationFn: api.stopGeneration,
    onSuccess: () => {
      setIsStreaming(false)
    },
  })

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 200) + 'px'
    }
  }, [message])

  const handleSend = () => {
    if (message.trim() && !isStreaming) {
      sendMutation.mutate()
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const sendOnEnter = settings?.general.send_on_enter ?? true
    if (e.key === 'Enter' && sendOnEnter && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  return (
    <div className="border-t border-border p-4">
      <textarea
        ref={textareaRef}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t('type_message')}
        disabled={isStreaming}
        rows={1}
        className="w-full px-4 py-2 rounded-lg bg-muted text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-accent resize-none disabled:opacity-50"
      />
      <div className="flex justify-end gap-2 mt-2">
        {isStreaming ? (
          <button
            onClick={() => stopMutation.mutate()}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 text-white hover:opacity-90"
          >
            <Square size={18} />
            {t('stop_generation')}
          </button>
        ) : (
          <button
            onClick={handleSend}
            disabled={!message.trim() || isStreaming}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-accent text-white hover:opacity-90 disabled:opacity-50"
          >
            <Send size={18} />
            {t('send_message')}
          </button>
        )}
      </div>
    </div>
  )
}
