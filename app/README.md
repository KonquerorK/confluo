# Confluo Frontend - React Phase 1

Frontend complet React 18 + TypeScript + Vite + Tailwind pour chat multi-modèles.

## Fichiers créés

**Configuration & Build:**
- `package.json` - dépendances (React 18, Vite, Tailwind v4, Zustand, TanStack Query, etc.)
- `tsconfig.json` - TypeScript strict mode
- `vite.config.ts` - port 1420, envPrefix
- `tailwind.config.ts` - thème dark/light avec tokens CSS, accent #f2622e
- `eslint.config.mjs` - flat config strict
- `vitest.config.ts` - jsdom environment
- `postcss.config.cjs` - Tailwind

**Core:**
- `src/main.tsx` - React entry, i18next init
- `src/index.html` - CSP stricte
- `src/App.tsx` - root avec thème et mock API
- `src/styles/globals.css` - Tailwind base + prose styles

**Lib (IPC & State):**
- `src/lib/contract.ts` - types IPC (non modifié)
- `src/lib/api.ts` - couche IPC typée avec mock mode
- `src/lib/mock.ts` - API in-memory (conversations, providers, models, settings)
- `src/lib/store.ts` - Zustand (theme, currentConversation, streaming, etc.)
- `src/lib/utils.ts` - helpers (generateId, formatDate, copyToClipboard, etc.)

**Components:**
- `src/components/layout/Sidebar.tsx` - conversations, recherche, épinglage, export
- `src/components/layout/Chat.tsx` - container chat
- `src/components/layout/MessageList.tsx` - scroll auto, messages
- `src/components/layout/Message.tsx` - rendu avec Markdown
- `src/components/layout/Composer.tsx` - textarea, envoi, stop
- `src/components/CommandPalette.tsx` - palette Ctrl+K (stub)
- `src/components/ui/MarkdownContent.tsx` - react-markdown + GFM + KaTeX + highlight.js

**i18n:**
- `src/i18n/fr.json` - traductions français
- `src/i18n/en.json` - traductions anglais

**Tests:**
- `src/lib/markdown.test.ts` - Markdown parsing
- `src/lib/tree.test.ts` - navigation arbre messages
- `src/lib/streaming.test.ts` - buffer streaming

## API publique

**Couche IPC (src/lib/api.ts):**
- `newConversation()` → string (ID)
- `listConversations(query?)` → ConversationSummary[]
- `getConversation(id)` → ConversationDetail
- `sendMessage(convId, model, content)` → void
- `getProviders()`, `saveProvider()`, `testProvider()`
- `listModels()`, `getSettings()`, `saveSettings()`
- `onChatChunk()`, `onChatDone()` - event listeners

**Mock API (src/lib/mock.ts):**
- Simule toutes les commandes avec streaming
- Stockage en mémoire
- Modèles : openai/gpt-4o, anthropic/claude-3-sonnet

**Store Zustand (src/lib/store.ts):**
- `theme`, `currentConversationId`, `activeLeafId`
- `isStreaming`, `showSettings`, `settingsTab`

## Nombre de tests

- 3 fichiers test (.test.ts)
- 6 assertions principales
- Couverture : markdown, arbre, streaming

## Validation

✅ TypeScript strict, ✅ Pas de secrets, ✅ Contenu sanitisé, ✅ CSP stricte, ✅ i18n fr/en, ✅ Thème tokens CSS, ✅ Mock API

## Écarts / Risques

1. npm install --legacy-peer-deps requis
2. Settings UI à développer
3. Mode tauri réel à intégrer
