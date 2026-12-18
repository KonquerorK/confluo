# Captures de référence (à lire avant toute étape de design)

Ouvre chaque image avec l'outil de lecture d'images et compare-la à l'état réel de l'app.

## ref-1-parametres-themes-accents.png : écran Réglages d'une autre app (modèle pour Confluo → Réglages → Apparence)
- Fenêtre modale sombre, titre « Settings » en haut à gauche, croix de fermeture en haut à droite, séparateur fin sous l'en-tête.
- **Navigation verticale à gauche** (≈ 200 px) : une icône + un libellé par entrée (Général, Apparence, Arrière-plan, Raccourcis, Widgets, Recherche, Sons, Touches, Données, À propos). L'entrée active a une **pastille arrondie teintée par l'accent** (fond violet très doux, texte accentué).
- **Contenu à droite**, défilant : petit titre de section en capitales atténuées (« THEME », « ACCENT COLOR », « FONT »).
- **Grille de thèmes** : 5 colonnes de **cartes arrondies (≈ 12 px)**. Chaque carte contient un **mini-aperçu** (rectangle aux couleurs du thème avec **trois points** : accent, neutre, clair) et le **nom centré dessous**. La carte sélectionnée a une **bordure d'accent** et un léger halo. Thèmes vus : Catppuccin (Mocha, Macchiato, Frappé, Latte), Nord, Nord Light, Dracula, Tokyo Night, Gruvbox Dark/Light, Solarized Dark, One Dark, Rosé Pine, Ayu Dark, Midnight.
- **Couleur d'accent** : **deux rangées d'une vingtaine de pastilles rondes** (≈ 28 px) ; la sélectionnée a un anneau. En dessous : un **bouton couleur personnalisé** (carré arrondi avec la couleur courante) + un **champ hexadécimal** (`#cba6f7`) en police mono.
- Interrupteur « Thème automatique (clair/sombre selon l'heure) ».
- Sélecteur « Police » (liste déroulante, Inter).
À reproduire dans Confluo (voir `hub-settings-ui`), en ajoutant le créateur de palette à 1/2/3 couleurs (voir `hub-theming`).

## ref-2-zone-de-saisie-claude-desktop.png : zone de saisie de Claude Desktop (modèle pour le composer de Confluo)
- Conteneur **large, arrondi (≈ 20 px)**, gris foncé légèrement plus clair que le fond, **sans bordure marquée**, hauteur confortable sur une ligne.
- À gauche : icône **« + »** simple (sans cercle) pour joindre/ajouter. Texte saisi avec curseur.
- À droite, dans le conteneur : **icône « onde sonore »** (mode vocal / conversation), **icône « micro »** (dictée), puis un **bouton d'envoi carré aux coins arrondis, rempli d'orange terre cuite, avec flèche blanche vers le haut**.
- **Sous** le conteneur, sur une ligne discrète : à gauche une mention atténuée (« … peut faire des erreurs. Veuillez vérifier… »), à droite le **modèle** (« Sonnet 5.5 ») en blanc suivi du **niveau de réflexion** (« Élevé ») en gris. Le sélecteur de modèle est donc **hors** du conteneur.
- Aucun texte d'aide permanent type « Entrée pour envoyer ».

## ref-3-confluo-mode-code-alignement-annote.png : mode Code de Confluo (thème clair) avec annotations manuscrites
- Les **deux traits verts verticaux** (≈ x=455 et x=1115 sur une capture de 1637 px de large) délimitent la **colonne centrale voulue** (≈ 660 px, soit environ 42 rem) : elle doit être **centrée dans l'espace libre entre la sidebar et le panneau de droite**. Actuellement, la zone de saisie s'étire de x≈547 à x≈1347 : elle est décalée vers la droite et **touche le panneau**, ce qui donne l'impression que les deux fusionnent.
- Le **cercle/trait rouge** entoure le coin bas-droit du composer (bouton d'envoi) qui **chevauche la bordure du panneau**.
- Une annotation verte manuscrite avec une flèche vers le bas du panneau (près de « Outils MCP actifs ») est illisible pour moi : **demande à l'utilisateur ce qu'elle signifie**.
- Autres défauts visibles : onglets du panneau tronqués (« Conte… », « Tâch… », « Poi… »), valeurs numériques collées au bord droit (« 0 », « 128k »), texte coupé (« plafonnée à la »), étiquettes de section en capitales, état vide qui expose les noms d'outils internes (`list_dir`, `read_file`, `write_file`, `run_command`), indice permanent « Entrée pour envoyer · Maj+Entrée… » qui déborde sur le bouton, libellé de chemin factice « C:\chemin\du\projet ».

## ref-0-confluo-avant-mode-code.png : état précédent du mode Code (thème sombre)
Erreur « Clé API invalide ou absente », panneau « Context » dense, chemin `\\?\C:\…`, mélange anglais/français.
