# 🌉 Passerelle : ton copilote IA pour les démarches d'immigration

> 🥈 **2e place, Hackathon GDG Polytechnique Montréal (novembre 2026)**, thème « Le navigateur à l'ère de l'intelligence artificielle »

Arriver au Québec, c'est une montagne de formulaires, souvent dans une langue qu'on ne maîtrise pas encore, et une erreur peut coûter des mois de délai. **Passerelle** est une extension Chrome qui accompagne la personne directement sur la page du formulaire : elle l'explique, le traduit, le remplit à partir de photos de documents et vérifie les erreurs avant l'envoi.

<!-- Ajoute ici une capture ou un GIF de la démo : ![Démo](docs/demo.gif) -->

## Fonctionnalités
- **1. Comprendre** : à quoi sert le formulaire, les étapes de la démarche, les documents à préparer, et chaque champ expliqué en mots simples.
- **🌍 Traduire sur la page** : la traduction et une aide s'affichent sous chaque champ, directement dans le formulaire.
- **2. Remplir** : photos ou PDF (passeport, lettre d'admission…) lus par Gemini multimodal, champs remplis automatiquement (🟢 sûr, 🟠 à vérifier).
- **3. Vérifier** : détection des oublis et incohérences avant l'envoi (ex. passeport qui expire avant la fin des études).
- **Questions libres** sur le formulaire, avec recherche sur les sites officiels si besoin.
- **Interface multilingue** (français, anglais, arabe, espagnol…) et clic droit « Expliquer avec Passerelle » sur n'importe quel texte.

**L'humain garde le contrôle** : Passerelle ne coche jamais les déclarations et ne soumet jamais le formulaire à la place de la personne.

## Technologies
- **Extension Chrome** (Manifest V3, panneau latéral, `chrome.scripting`)
- **Google ADK** (Agent Development Kit) : agent principal + sous-agent de recherche web
- **Gemini sur Vertex AI** (Google Cloud) : compréhension, traduction, lecture multimodale des documents
- **Grounding Google Search** pour les informations officielles à jour

```
extension/   Extension Chrome (panneau latéral, extraction et remplissage des formulaires)
agent/       Agent ADK (Python)
demo/        Formulaire de démonstration et documents fictifs
```

## Lancer le projet
**Prérequis :** Python 3.10+, Google Chrome, un projet Google Cloud avec Vertex AI (ou une clé API AI Studio).

```bash
# 1. Agent
cd agent
python -m venv .venv
.venv\Scripts\activate          # macOS/Linux : source .venv/bin/activate
pip install -r requirements.txt
cp research_agent/.env.example research_agent/.env   # puis remplis-le
gcloud auth application-default login                # si Vertex AI
adk api_server --allow_origins="*" .

# 2. Formulaire de démo (autre terminal)
cd demo
python -m http.server 5500      # ou double-clic sur serve.bat (Windows)
```

3. Dans `chrome://extensions`, active le **mode développeur**, puis **Charger l'extension non empaquetée** et choisis le dossier `extension/`.
4. Ouvre http://localhost:5500/caq-demo.html, puis le panneau Passerelle.

## Scénario de démo
Choisis une langue → **Expliquer ce formulaire** → **Traduire les champs sur la page** → ajoute `demo/faux-passeport-amina.png` et `demo/fausse-lettre-admission.png` → **Remplir** → **Vérifier** (le passeport fictif expire avant la fin des études : l'agent le signale).

> Le formulaire et les documents de `demo/` sont **entièrement fictifs** (mention SPÉCIMEN). Passerelle n'est pas un service officiel et ne remplace pas un conseiller en immigration réglementé.

## Équipe
<!-- Ajoute les noms et liens GitHub/LinkedIn de l'équipe -->
- …
