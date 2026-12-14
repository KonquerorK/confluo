import React from 'react'
import { useTranslation } from 'react-i18next'

export default function CommandPalette() {
  const { t } = useTranslation()
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-start justify-center pt-32">
      <div className="bg-background border border-border rounded-lg shadow-lg w-96">
        <input autoFocus type="text" placeholder={t('command_palette')} className="w-full px-4 py-3 bg-muted text-foreground focus:outline-none" />
      </div>
    </div>
  )
}
