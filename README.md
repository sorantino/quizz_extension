# Quiz Helper

Extension Chrome (Manifest V3) qui s'ouvre dans le **side panel** et répond aux quiz à ta place, grâce à un modèle d'IA (Gemini ou OpenAI). Elle a deux modes :

- **Auto** : lance les vidéos et audios, attend leur fin, lit la question, coche les bonnes réponses, clique sur Suivant ou Valider, et recommence jusqu'à la fin du quiz.
- **Manuel** : analyse la page et **surligne** les bonnes réponses sans rien cocher.

Un module **Humanizer** permet d'ajouter des erreurs volontaires et des pauses aléatoires avant chaque validation.

<p align="center">
  <img src="docs/screenshots/01-pret.jpg" width="260" alt="Panneau au repos, mode Auto">
  <img src="docs/screenshots/02-run.jpg" width="260" alt="Run en cours, question 5 sur 12">
  <img src="docs/screenshots/03-pause-light.jpg" width="260" alt="Pause du Humanizer, thème clair">
</p>

---

## Sommaire

1. [Installation](#installation)
2. [Premier lancement : clé API](#premier-lancement--clé-api)
3. [L'interface](#linterface)
4. [Utilisation](#utilisation)
5. [Le Humanizer](#le-humanizer)
6. [Comment ça fonctionne](#comment-ça-fonctionne)
7. [Données envoyées et confidentialité](#données-envoyées-et-confidentialité)
8. [Limites connues et dépannage](#limites-connues-et-dépannage)
9. [Structure du projet et développement](#structure-du-projet-et-développement)

---

## Installation

L'extension n'est pas publiée sur le Chrome Web Store. Elle s'installe en mode développeur.

1. **Récupère le code**

   ```bash
   git clone git@github.com:sorantino/quizz_extension.git
   ```

   Tu peux aussi télécharger le ZIP depuis GitHub (*Code → Download ZIP*) et le décompresser.

2. **Ouvre la page des extensions** : tape `chrome://extensions` dans la barre d'adresse.
3. **Active le mode développeur** avec l'interrupteur *Mode développeur*, en haut à droite.
4. Clique sur **Charger l'extension non empaquetée** et sélectionne le dossier `quizz_extension` (celui qui contient `manifest.json`).
5. **Épingle l'extension** : icône puzzle 🧩 de la barre d'outils, puis l'épingle à côté de *Quiz Helper*.
6. **Ouvre le panneau** : clique sur l'icône *Quiz Helper*. Le side panel s'ouvre à droite et reste ouvert quand tu changes de page.

> Fonctionne sur Chrome 114 et plus, ainsi que sur les navigateurs Chromium qui gèrent le side panel (Edge, Brave, Arc…).

### Mettre à jour

```bash
git pull
```

Puis, dans `chrome://extensions`, clique sur l'icône ↻ de la carte *Quiz Helper* et rouvre le panneau.

---

## Premier lancement : clé API

Il faut une clé API pour que l'IA puisse lire les questions.

| Fournisseur | Où obtenir la clé | Modèles proposés |
|---|---|---|
| **Google Gemini** (recommandé, palier gratuit) | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) | `gemini-3.5-flash-lite` (par défaut), `gemini-flash-latest`, `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-2.0-flash` |
| **OpenAI** | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | `gpt-4o-mini`, `gpt-4o`, `gpt-4.1-mini`, `gpt-4.1` |
| **DeepSeek** | [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys) | `deepseek-flash` (lit les images), `deepseek-v4-pro` (texte seul : ni capture ni images) |

1. Ouvre les **Réglages** avec l'icône ⚙ en haut à droite du panneau.
2. Colle ta clé dans **Clé API**.
3. Choisis le **Modèle**. Le fournisseur est déduit du nom : un modèle qui commence par `gemini` utilise Google, par `deepseek` utilise DeepSeek, tous les autres utilisent OpenAI. La clé doit donc correspondre au modèle choisi.

Si tu appuies sur le gros bouton sans clé, la pastille affiche « Clé API manquante » et les Réglages s'ouvrent tout seuls.

<p align="center"><img src="docs/screenshots/06-reglages.jpg" width="280" alt="Panneau Réglages"></p>

---

## L'interface

```
            ⚙  ← Réglages
      ╭──────────────╮
      │      5       │  ← l'orb : question en cours / total,
      │    SUR 12    │     le liquide monte avec la progression,
      │  ~~~~~~~~~~  │     les bulles = erreurs volontaires prévues
      ╰──────────────╯
   [ QUESTION 5 · ANALYSE IA ]  ← pastille d'état

  MANUEL ● AUTO      ( ▶ )        ☰
     (sélecteur)    LANCER      DÉTAILS
       MODE

  ┌ HUMANIZER ──────────────── [ON] ┐
  │  (knob)   PAUSE      30 s – 1 min│
  │ ERREURS   ├──■━━━━■──────────────┤
  │   10 %    OFF  RAPIDE  NORMAL LENT│
  └──────────────────────────────────┘
```

| Élément | Rôle |
|---|---|
| **Orb** | Affiche le numéro de la question en cours et le total du quiz s'il est affiché sur la page (« 5 SUR 12 »). Si la page n'affiche pas de total, l'orb montre « ÉTAPE n » et le liquide suit l'avancée de la question en cours. L'anneau de 24 LEDs suit aussi la progression. |
| **Pastille d'état** | Dit ce qui se passe : *Prêt*, *Question 5 · Médias / Analyse IA / Cochage / Suivant*, *Pause 42 s*, *Terminé*, ou un message d'erreur. |
| **Sélecteur MODE** | Bascule entre **Manuel** et **Auto**. La LED indique le mode actif. |
| **Gros bouton** | Lance le mode choisi. Son libellé change : **LANCER** en Auto, **ANALYSER** en Manuel, **STOP** pendant un run. L'anneau violet autour suit la progression. |
| **Détails** | Ouvre le journal du run : chaque étape, les réponses cochées, les erreurs volontaires et les pauses, plus un résumé (cochées, erreurs volontaires, temps). |
| **Humanizer** | Erreurs volontaires et pauses aléatoires. Voir [Le Humanizer](#le-humanizer). |
| **Réglages ⚙** | Clé API, modèle, attente de la fin des vidéos, nombre maximal de questions. |

Le thème clair ou sombre suit celui du système. Tous les réglages sont mémorisés d'une session à l'autre.

> **Pendant un run**, seuls **Stop** et **Détails** restent actifs. Le sélecteur de mode, le Humanizer et les Réglages sont verrouillés et grisés : les réglages sont lus une seule fois, au lancement.

---

## Utilisation

### Mode Auto : faire tout le quiz

1. Ouvre la **première question** du quiz dans l'onglet actif.
2. Dans le panneau, mets le sélecteur sur **AUTO**.
3. Règle le Humanizer si tu veux (voir plus bas).
4. Appuie sur **LANCER**.

Pour chaque question, l'extension :

1. **Médias** : lance les vidéos et audios de la page, son coupé, et attend leur fin si *Attendre la fin des vidéos* est activé.
2. **Analyse IA** : déplie le transcript s'il existe, lit la page, fait une capture de la partie visible et envoie le tout au modèle.
3. **Cochage** : coche les réponses renvoyées par l'IA (boutons radio, cases à cocher ou éléments cliquables).
4. **Suivant** : attend la pause du Humanizer si elle est active, puis clique sur *Valider*, *Suivant*, *Terminer*… et attend que la question suivante s'affiche.

Le run s'arrête tout seul quand :
- une page de résultats est détectée (« score », « terminé », « félicitations »…) ;
- aucun bouton Suivant ou Valider n'est trouvé ;
- la page ne change plus après deux clics ;
- trois erreurs se suivent ;
- le nombre de **Questions max** est atteint.

Tu peux aussi appuyer sur **STOP** à tout moment.

<p align="center"><img src="docs/screenshots/04-details.jpg" width="280" alt="Panneau Détails en fin de run"></p>

### Mode Manuel : seulement voir les réponses

1. Mets le sélecteur sur **MANUEL**.
2. Appuie sur **ANALYSER**.

Les bonnes réponses sont **surlignées en jaune** avec un contour orange dans la page. **Rien n'est coché ni validé** : c'est toi qui cliques. La pastille affiche le résultat, par exemple « 3/3 surlignée(s) ». Le panneau **Détails** liste les réponses introuvables ou cachées dans un onglet ou un bloc fermé.

<p align="center"><img src="docs/screenshots/05-manuel-light.jpg" width="280" alt="Mode Manuel, thème clair"></p>

### Les réglages

| Réglage | Effet |
|---|---|
| **Clé API** | Clé Gemini ou OpenAI, stockée localement dans Chrome. |
| **Modèle** | Modèle utilisé. Tu peux choisir dans la liste ou taper un autre nom. |
| **Attendre la fin des vidéos** | Si activé, l'extension attend la fin des médias avant de répondre. Sinon, elle les lance et passe tout de suite à l'analyse. |
| **Questions max** | Limite de sécurité : le run s'arrête après ce nombre d'étapes même si le quiz n'est pas fini. Ça évite une boucle sans fin et une consommation d'API illimitée. Par défaut : 60. |

---

## Le Humanizer

Le Humanizer est **désactivé par défaut**. Active-le avec l'interrupteur **ON / OFF**. Quand il est sur OFF, il n'y a aucune erreur volontaire ni aucune pause, et ses commandes sont grisées.

### Erreurs volontaires (knob « ERREURS »)

Le knob fixe le pourcentage de réponses fausses visé sur l'ensemble de la leçon, de 0 à 100 % par pas de 5. Pour le régler, glisse-le vers le haut ou le bas, utilise la molette de la souris, ou les flèches du clavier quand il a le focus.

L'extension garde le **ratio cumulé** proche de cette cible. Quand elle est « en retard » sur le quota, elle choisit au hasard une autre réponse du même groupe. Les erreurs sont donc réparties dans la leçon, pas concentrées au début ni à la fin. Le journal affiche le cumul, par exemple `[cumul 2/24 ≈ 8%]`.

> Les erreurs ne s'appliquent qu'aux **questions à choix unique** (boutons radio). Les cases à cocher multiples et les textes à trous sont toujours répondus au mieux.

### Pause avant Suivant (fader « PAUSE »)

Avant chaque clic sur Suivant ou Valider, l'extension attend une durée **tirée au hasard entre le minimum et le maximum**. Le fader a deux curseurs : celui de gauche règle le minimum, celui de droite le maximum, de 0 à 3 min. Pendant l'attente, la pastille affiche un compte à rebours (« Pause 42 s »).

Préréglages :

| Bouton | Pause |
|---|---|
| **OFF** | aucune |
| **RAPIDE** | 5 – 15 s |
| **NORMAL** | 30 s – 1 min |
| **LENT** | 1 – 2 min |

---

## Comment ça fonctionne

```
 Side panel (popup.html + ui.js)                 Onglet du quiz
 ───────────────────────────────                 ──────────────
 LANCER ─► popup.js : boucle Auto
   │
   ├─ playAndWaitVideos ──── chrome.scripting ──► lance <video>/<audio> (muets)
   │                                              + lecteur custom (bouton play + <progress>)
   ├─ revealTranscript ───── chrome.scripting ──► clique « Voir le transcript »
   ├─ scrapePage ─────────── chrome.scripting ──► texte visible + contenu masqué
   │                                              + sous-titres <track> + images
   ├─ captureVisibleTab (capture de la partie visible)
   ├─ askAI ──► API Gemini / OpenAI ──► ["réponse 1", "réponse 2", "IMAGE 3"…]
   ├─ applyAnswers ───────── chrome.scripting ──► coche (ou surligne en Manuel)
   │                                              + erreurs volontaires du Humanizer
   ├─ pause aléatoire (Humanizer)
   ├─ clickNext ──────────── chrome.scripting ──► Valider / Suivant / Terminer
   │                                              (jamais « Passer »)
   └─ waitForChange ── attend que la question suivante s'affiche, puis recommence
```

Détails utiles :

- **Lecture de la page** : l'extension envoie le texte visible, mais aussi le contenu des onglets masqués et des transcriptions, ainsi que les sous-titres des vidéos (`<track>`). Le tout est limité à 30 000 caractères. Les images de la page (20 au maximum) sont numérotées et envoyées au modèle, qui peut répondre `IMAGE n` quand la bonne réponse est une image.
- **Consigne donnée à l'IA** : renvoyer un tableau JSON avec le texte exact de chaque bonne réponse, une par question visible, y compris quand la page contient plusieurs questions. Pour les textes à trous affichés blanc par blanc, la consigne est de ne répondre qu'au blanc affiché.
- **Correspondance des réponses** : la réponse de l'IA est comparée au texte des libellés de la page, à l'identique d'abord, puis par inclusion. Pour les boutons radio, l'extension respecte l'ordre des questions et ne coche qu'une réponse par groupe.
- **Robustesse** : si l'API répond 429 ou 503, l'appel est retenté jusqu'à 4 fois avec un délai croissant. Une étape qui échoue est retentée, et le run s'arrête après 3 échecs de suite.
- **Progression** : l'indicateur de page `data-testid="page-indicator"` est lu pour afficher le vrai total du quiz (formats « 3 / 12 », « 3 sur 12 », « 3 of 12 »).

---

## Données envoyées et confidentialité

- La **clé API** et les réglages sont stockés **en local** dans Chrome (`chrome.storage.local`), en clair. Ils ne sont envoyés nulle part ailleurs qu'au fournisseur d'IA, pour s'authentifier.
- À chaque analyse, l'extension envoie à **Google** (modèles `gemini…`) ou à **OpenAI** :
  - le texte de la page, y compris le contenu masqué et les sous-titres ;
  - une **capture d'écran** de la partie visible de l'onglet ;
  - les images de la page.
- N'utilise pas l'extension sur une page qui affiche des informations que tu ne veux pas transmettre à ces fournisseurs.
- Permissions demandées : `scripting` (lire la page et agir dessus), `storage` (réglages), `sidePanel`, et l'accès à tous les sites (`<all_urls>`) pour fonctionner quelle que soit la plateforme de quiz.

---

## Limites connues et dépannage

| Problème | Que faire |
|---|---|
| « ⚠ Média non démarré » dans le journal | Le navigateur bloque la lecture automatique. Clique une fois sur Play à la main dans la page, puis relance. |
| L'orb affiche « ÉTAPE » au lieu de « SUR 12 » | La page n'a pas d'indicateur de progression reconnu. Ça ne change rien au fonctionnement, seul l'affichage est moins précis. |
| « Aucun bouton Suivant/Valider trouvé » | Le libellé du bouton n'est pas reconnu, ou le bouton est désactivé tant qu'une réponse manque. Vérifie la page, réponds si besoin, puis relance. |
| « Page bloquée (pas d'avancement) » | La page n'a pas changé après deux clics. Souvent, la question attend une action non gérée (glisser-déposer, saisie libre…). |
| Réponses « non trouvées » | Le texte renvoyé par l'IA ne correspond à aucun libellé de la page. Essaie un modèle plus puissant (`gemini-2.5-pro`, `gpt-4.1`). |
| `HTTP 401` / `HTTP 403` | Clé API invalide, ou clé qui ne correspond pas au fournisseur du modèle choisi. |
| `HTTP 429` répété | Quota du fournisseur atteint. Attends, ou change de modèle ou de clé. |
| Le panneau ne s'ouvre pas | Recharge l'extension dans `chrome://extensions`, puis clique à nouveau sur l'icône. |

Autres limites :
- Les **questions à saisie libre**, le **glisser-déposer** et les **captchas** ne sont pas gérés.
- L'IA peut se tromper. Vérifie les résultats importants.

---

## Structure du projet et développement

```
quizz_extension/
├── manifest.json        # Manifest V3 : permissions, side panel, service worker
├── background.js        # Ouvre le side panel au clic sur l'icône
├── popup.html           # Structure du panneau
├── popup.css            # Styles (thèmes clair/sombre, orb, knob, fader, panneaux)
├── ui.js                # Couche UI : orb WebGL, sélecteur, Humanizer, verrouillage, réglages
├── popup.js             # Logique : lecture de la page, IA, cochage, boucle Auto, mode Manuel
├── assets/
│   └── knob-alu.png     # Rendu du knob (Blender)
└── docs/screenshots/    # Captures utilisées dans ce README
```

- `ui.js` expose `window.UI` :
  - `UI.settings()` renvoie les réglages ;
  - `UI.update({...})` met à jour l'état affiché (statut, question, total, phase, pause, compteurs) ;
  - `UI.on({ auto, manual, stop })` branche les actions du gros bouton.
- `popup.js` ne touche pas au DOM du panneau, sauf au journal `#out`. Toute la logique de quiz y reste.
- Aucune ressource distante : les icônes sont des SVG inline, la police est celle du système, et le knob est une image locale.

### Prévisualiser le panneau sans Chrome

```bash
python3 -m http.server 5179
```

Ouvre ensuite <http://localhost:5179/popup.html> dans une fenêtre d'environ 400 px de large. Hors extension, les réglages sont sauvegardés dans `localStorage` et les fonctions de Chrome (`chrome.tabs`, `chrome.scripting`) sont absentes : un run réel n'est donc pas possible. Pour simuler un état, utilise la console :

```js
UI.update({ status: 'running', q: 5, total: 12, phase: 1, progress: 0.35 })
```

> Les captures de ce README ont été prises de cette façon, avec des états simulés.
