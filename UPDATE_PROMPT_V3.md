# Mission v3 : Confluo, correctifs fonctionnels + refonte design guidée par références

Ceci **complète** `UPDATE_PROMPT.md` (v2) : ses étapes non terminées restent valables (dictée, modèles déjà sur le PC, providers/agents comme Rovo Dev, mode Code). Ici, les nouvelles priorités et références. **Ne casse rien de ce qui marche** ; à chaque étape ne montre que les fonctions/fichiers modifiés ou ajoutés.

# Retours de l'utilisateur à traiter
1. Le design et le fonctionnel « ne suivent toujours pas » : s'inspirer des **captures de référence** (`docs/reference/`, lis `docs/reference/README.md`) pour chaque zone : **Réglages** (ref-1), **zone de saisie** (ref-2), **mode Code et alignement** (ref-3).
2. **Mode Code : la communication ne fonctionne pas** avec certains modèles ; si un modèle n'est **pas agentique**, il faut le **dire clairement** (et que la réponse arrive quand même).
3. S'appuyer sur : **shadcn/ui**, **Cilo** (cilo.sh, avec son MCP), **assistant-ui**, et le skill **web-design-guidelines** ; **vérifier ce qui est déjà installé** avant d'installer.
4. **Panneau de contrôle du mode Code très mauvais** : refaire avec **barres et graphiques**.
5. Avec le panneau ouvert, il **fusionne avec la zone de chat** : la colonne de chat doit rester **centrée** (voir ref-3).
6. **Pas d'animations, pas de fluidité, pas d'icônes modernes, pas de réactivité** : corriger partout.

# Méthode (obligatoire)
1. Lis `CLAUDE.md` (+ `CLAUDE.append.md` et `CLAUDE.append-v3.md`) et les skills : **nouveaux** `hub-model-capabilities`, `hub-code-panel`, `hub-motion-reactivity`, `hub-settings-ui`, `hub-external-skills` ; **mis à jour** `hub-composer`, `hub-design-system`, `hub-theming`, `hub-bugfix-playbook`, `hub-code-mode`, `hub-chat-ui`.
2. Lance **`/confluo-install-skills`** : vérification de l'existant, puis installation des seuls éléments manquants (shadcn skills, Cilo, web-design-guidelines, frontend-design, Context7, tauri-mcp-cli). Lis `npx shadcn@latest info` : si la base est **Radix**, Cilo ne s'installera pas → pose la question de migration vers Base UI.
3. Audit sans rien modifier (`/confluo-audit`) en incluant : reproduction du bug « mode Code sans réponse » avec un modèle non agentique (ex. `llama3.2:3b` via Ollama) et avec un modèle agentique ; mesures d'alignement (centre de colonne vs centre de l'espace libre, panneau ouvert/fermé) ; liste des icônes et animations existantes.
4. **Questions de cadrage en une fois, 5 maximum, avec réponse par défaut** :
   - Migrer shadcn vers **Base UI** (requis par Cilo) sur une branche ? *(défaut : oui)*
   - Adopter **assistant-ui** pour le fil et le composer après un spike ? *(défaut : oui)*
   - Que signifie l'**annotation manuscrite verte** près de « Outils MCP actifs » sur ref-3 ? *(sans réponse : l'ignorer)*
   - Jeu d'icônes : **Phosphor** ? *(défaut : oui)*
   - Mode vocal (icône onde sonore) maintenant ou plus tard ? *(défaut : plus tard, emplacement réservé)*
5. Ne code rien avant mon feu vert sur l'état des lieux. Ensuite : un worktree/une branche par étape, commits atomiques, **tests de non-régression avant de modifier du code existant**.
6. Vérifie chaque API avec **Context7** (`motion`, Recharts via shadcn `Chart`, assistant-ui, Phosphor, shadcn CLI, Tauri). N'invente rien.
7. Fin d'étape : `/confluo-verify` **puis `/confluo-design-pass`** (web-design-guidelines + design-reviewer + test d'alignement) avec captures `tauri-mcp-cli` avant/après.

# Étapes (dans l'ordre)

## 1. Mode Code : communication et modèles non agentiques (bloquant)
Skills `hub-model-capabilities`, `hub-bugfix-playbook`.
- [ ] Détection de capacité (métadonnées, template, test actif, surcharge) et badge Agentique / Partiel / Sans outils partout dans le sélecteur de modèle
- [ ] Modèle non agentique en mode Code : **bannière claire** + actions (choisir un modèle agentique, continuer en mode conversation, outils par prompt expérimental) ; la **réponse arrive** en mode conversation avec contexte projet injecté
- [ ] Plus aucun « Generation stopped » ni fausse erreur de clé pour ce cas ; erreur 400 « ne supporte pas les outils » reconnue
- [ ] Tests : fake provider (accepte outils / 400 no tools / texte à la place d'un tool call / JSON invalide)

## 2. Mise en page : colonne centrée et panneau en carte
Skills `hub-code-panel` (section 1), `hub-design-system`.
- [ ] Une colonne unique `max-w-[44rem]` pour messages + composer, **centrée dans l'espace libre**, recentrage animé à l'ouverture/fermeture du panneau
- [ ] Panneau = carte flottante séparée, jamais en contact avec le chat ; Sheet sous 1100 px
- [ ] Test automatisé d'alignement aux largeurs 1100/1366/1600/1920/2560

## 3. Fondations UI : stack et icônes
Skills `hub-external-skills`, `hub-design-system`, `hub-theming`.
- [ ] shadcn (Base UI si migration acceptée), palette et tokens complets (`--chart-*`, `--sidebar-*`), Phosphor partout, plus d'emoji-icônes
- [ ] Spike assistant-ui sur le Chat avec un faux provider ; décision documentée dans `docs/decisions/assistant-ui.md`
- [ ] Composants Cilo installés selon besoin (voir liste dans `hub-external-skills`)

## 4. Zone de saisie (ref-2) + dictée
Skills `hub-composer`, `hub-voice-dictation`.
- [ ] Anatomie de la référence : `+`, onde sonore (réservée), micro, bouton d'envoi carré arrondi en accent ; ligne sous la zone avec mention + modèle + niveau de réflexion ; plus d'indice permanent
- [ ] Fluidité (< 16 ms par frappe), envoyer ⇄ stop, pièces jointes animées, brouillons, file d'attente
- [ ] Dictée fonctionnelle (capture native + moteur pluggable) avec barre d'enregistrement et onde réelle

## 5. Réglages (ref-1)
Skills `hub-settings-ui`, `hub-theming`.
- [ ] Navigation verticale à icônes, page Apparence : grille de cartes de thèmes (≥ 24), ≥ 30 pastilles d'accent + personnalisée + hex, thème automatique (système/heure), police, créateur de palette 1/2/3 couleurs
- [ ] Application immédiate et animée ; pages Providers, Modèles locaux, Dictée, Raccourcis, Données, Diagnostics

## 6. Panneau du mode Code : graphiques
Skill `hub-code-panel`.
- [ ] Barre segmentée du contexte (+ chiffre, seuils 70/90 %, « Compacter »), sparkline d'activité, barres d'usage des outils, barre +N/−M, permissions en contrôle segmenté, dossier/Git, fichiers inclus (combobox), MCP, onglets non tronqués, **aucune valeur collée au bord**
- [ ] État vide humain (suggestions) au lieu des noms d'outils internes

## 7. Mouvement et réactivité partout
Skill `hub-motion-reactivity`.
- [ ] Catalogue de micro-interactions complet ; orbe de réflexion, lignes d'outils, panneaux, onglets (indicateur qui glisse), sidebar, listes, toasts, graphiques
- [ ] UI optimiste, préchargement, squelettes, 60 fps mesurés, `prefers-reduced-motion`

## 8. Reste du plan v2
Chat redessiné, mode Code complet (`hub-code-mode`), modèles déjà sur le PC, providers/agents (Rovo Dev). Voir `UPDATE_PROMPT.md`.

# Règles finales
- Aucun contrôle sans retour visuel ; aucune étape terminée sans tests verts + captures + `/confluo-design-pass`.
- Aucune couleur/chaîne en dur ; français par défaut ; un seul jeu d'icônes.
- Dépendances externes : lire avant d'installer, commiter avant d'ajouter des blocs, épingler les versions.
- Mets à jour `CHANGELOG.md` et `CLAUDE.md`.

Commence par `/confluo-install-skills`, puis l'audit et tes questions. N'écris pas de code avant mon feu vert.
