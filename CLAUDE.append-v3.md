
## Ajouts v3 (à coller à la fin de CLAUDE.md)

### Mise en page
- Une **colonne centrale unique** (`max-w-[44rem]`) pour messages + composer, **centrée dans l'espace libre** ; panneaux latéraux = **cartes flottantes** séparées ; test d'alignement automatisé.

### Modèles
- Toute requête avec outils passe par `capabilities(model)` ; un modèle **non agentique** déclenche bannière + repli en mode conversation, jamais d'échec silencieux.

### UI
- Stack : **shadcn/ui** (docs via `npx shadcn@latest docs`), blocs **Cilo** (Base UI requis ; CLI plutôt que MCP à cause du quota de 50 appels/jour), primitives **assistant-ui** (après spike), audit **web-design-guidelines** après chaque étape.
- Icônes : **Phosphor uniquement** (regular au repos, fill actif). Pas d'emoji-icône.
- Toute transition utilise les motion tokens ; UI optimiste ; squelettes ; 60 fps ; `prefers-reduced-motion`.
- Références visuelles : `docs/reference/` (lire le README du dossier).
