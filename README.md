# Research Copilot : starter pour le hackathon GDG

Extension Chrome (panneau latéral) qui accompagne tes recherches, avec deux moteurs :

| Moteur | Où ça tourne | Forces |
|---|---|---|
| **Agent ADK** | `adk api_server` en local ou sur Cloud Run | Gemini complet, recherche Google, outils, raisonnement en plusieurs étapes |
| **Gemini Nano** | Directement dans Chrome (Prompt API) | Gratuit, instantané, privé, fonctionne hors ligne |

Si l'agent ne répond pas, l'extension **bascule automatiquement sur Nano**.

```
extension/            Extension Chrome MV3
  manifest.json
  background.js       Ouvre le side panel + menu clic droit « Vérifier avec Research Copilot »
  sidepanel.html/css/js   Interface, extraction des pages, appels Nano / ADK
agent/
  research_agent/     Agent ADK (root_agent + sous-agent google_search + outil format_citation)
```

## Fonctionnalités déjà en place
- Questions sur la **page active** ou sur **tous les onglets** de la fenêtre
- Boutons rapides : Résumer · Comparer les sources · Contradictions · Prochaines pistes
- Citations `[n]` cliquables qui ouvrent la source + liste des sources web (grounding Google Search)
- Clic droit sur un texte sélectionné → **vérification de faits**
- Réglages (URL de l'agent, nom de l'app) enregistrés dans `chrome.storage`

---

## 1. Lancer l'agent ADK (5 min)

```bash
cd agent
python -m venv .venv
source .venv/bin/activate          # Windows : .venv\Scripts\activate
pip install -r requirements.txt
cp research_agent/.env.example research_agent/.env   # puis colle ta clé API
adk web                            # test dans le navigateur : http://localhost:8000
```

Quand l'agent répond bien dans `adk web`, arrête-le (Ctrl+C) et lance l'API pour l'extension :

```bash
adk api_server                     # http://localhost:8000
```

Test rapide sans l'extension :
```bash
curl http://localhost:8000/list-apps          # doit afficher ["research_agent"]
```

## 2. Charger l'extension (2 min)
1. `chrome://extensions` → active le **Mode développeur**
2. **Charger l'extension non empaquetée** → choisis le dossier `extension/`
3. Épingle l'icône, puis clique dessus : le panneau s'ouvre
4. Le statut en haut doit indiquer « Agent connecté »

Après chaque modification du code : bouton ⟳ sur la carte de l'extension, puis ferme et rouvre le panneau.
Pour déboguer le panneau : clic droit dans le panneau → Inspecter.

## 3. Préparer Gemini Nano (à faire ce soir, le téléchargement est lourd)
1. Chrome à jour (138 ou plus) : `chrome://settings/help`
2. Ouvre `chrome://on-device-internals` et regarde l'état du modèle
3. Dans le panneau, choisis le moteur **Gemini Nano** et envoie une question : ça lance le téléchargement (la progression s'affiche dans le statut)
4. Vérifie dans la console du panneau : `await LanguageModel.availability()` doit renvoyer `"available"`

> Nano demande une machine assez puissante (GPU ou bon CPU, beaucoup d'espace disque libre). S'il affiche `unavailable`, ce n'est pas grave : l'agent ADK fait tout le travail.

## 4. (Optionnel) Déployer l'agent sur Cloud Run
```bash
gcloud auth login
gcloud config set project TON_PROJET
cd agent
adk deploy cloud_run --project TON_PROJET --region us-central1 ./research_agent
```
(Vérifie les options exactes avec `adk deploy cloud_run --help`.) Ensuite, dans le panneau : **Réglages → URL de l'agent** → colle l'URL `https://….run.app` → Enregistrer.
⚠️ Ne publie jamais le fichier `.env` sur GitHub.

---

## Où modifier quoi demain
| Tu veux… | Fichier |
|---|---|
| Changer le comportement de l'agent | `agent/research_agent/agent.py` → `instruction` |
| Ajouter un outil (API externe, calcul…) | `agent.py` : une fonction Python avec une docstring claire, ajoutée à `tools=[...]` |
| Ajouter un bouton rapide | `sidepanel.html` (`data-preset`) + `PRESETS` dans `sidepanel.js` |
| Changer ce qui est extrait des pages | `extractPage()` dans `sidepanel.js` |
| Changer le prompt système de Nano | `SYSTEM_PROMPT` dans `sidepanel.js` |

## Pièges connus
- Les pages `chrome://`, le Chrome Web Store et les PDF ne peuvent pas être lus par `executeScript` : ils sont ignorés.
- `LanguageModel` n'existe pas dans le service worker : utilise-le dans le panneau.
- L'outil `google_search` d'ADK ne se combine pas avec d'autres outils dans le même agent : c'est pour ça qu'il est isolé dans le sous-agent `web_researcher`.
- Le contexte de Nano est petit : le texte est tronqué à environ 6000 caractères au total.
