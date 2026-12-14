import React from "react"
import { useTranslation } from "react-i18next"
import { Menu, ChevronDown } from "lucide-react"
import { useStore } from "../../lib/store"
import { useQuery } from "@tanstack/react-query"
import * as api from "../../lib/api"
import { useState } from "react"

export default function Sidebar() {
  const { t } = useTranslation()
  const { currentConversationId, setCurrentConversationId, setShowSettings } = useStore()
  const [searchQuery, setSearchQuery] = useState("")

  const { data: conversations = [] } = useQuery({
    queryKey: ["conversations", searchQuery],
    queryFn: () => api.listConversations(searchQuery),
  })

  const newConvMutation = {
    mutate: async () => {
      const id = await api.newConversation()
      setCurrentConversationId(id)
    },
  }

  const pinned = conversations.filter((c) => c.pinned)
  const recent = conversations.filter((c) => !c.pinned).slice(0, 10)

  return (
    <aside className="w-64 bg-background border-r border-border flex flex-col h-screen">
      <div className="p-4 border-b border-border">
        <button
          onClick={() => newConvMutation.mutate()}
          className="w-full px-4 py-2 bg-accent text-white rounded-lg font-medium hover:opacity-90"
        >
          {t("new_conversation")}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-2">
        {conversations.length === 0 && <p className="text-muted-foreground text-sm">{t("no_conversations")}</p>}
        {pinned.map((c) => (
          <div
            key={c.id}
            onClick={() => setCurrentConversationId(c.id)}
            className={`p-3 rounded-lg cursor-pointer truncate ${
              currentConversationId === c.id ? "bg-accent/20" : "hover:bg-muted"
            }`}
          >
            {c.title}
          </div>
        ))}
        {recent.map((c) => (
          <div
            key={c.id}
            onClick={() => setCurrentConversationId(c.id)}
            className={`p-3 rounded-lg cursor-pointer truncate ${
              currentConversationId === c.id ? "bg-accent/20" : "hover:bg-muted"
            }`}
          >
            {c.title}
          </div>
        ))}
      </div>

      <div className="p-4 border-t border-border">
        <button
          onClick={() => setShowSettings(true)}
          className="w-full px-4 py-2 hover:bg-muted rounded-lg text-sm text-muted-foreground"
        >
          {t("settings")}
        </button>
      </div>
    </aside>
  )
}
