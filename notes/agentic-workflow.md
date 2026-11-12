# Agentic Workflow — Notes

Ce document résume le principe agentic retenu pour `fimod-vscode` et ce qui a été mis en place dans le dépôt.

## Principe

L'agent est un **assistant de développement cadré**, pas un automatisme autonome. Il peut lire, proposer, modifier et valider localement, mais il doit rester dans des limites explicites :

- raisonner depuis l'intention utilisateur et le comportement visible ;
- lire les fichiers concernés avant d'éditer ;
- garder `fimod` CLI comme source de vérité, sans recopier de logique Rust côté extension ;
- faire des changements petits, relisibles et faciles à annuler ;
- lancer la validation adaptée au scope ;
- demander confirmation avant toute action risquée ou distante ;
- ne jamais pousser, publier, taguer ou créer une PR sans accord humain explicite.

Le but est de rendre le travail agentique **répétable, contrôlable et auditable** : mêmes règles pour tous les agents, moins de décisions implicites, et un historique de changements plus propre.

## Ce qui est en place

### Contexte projet

- `AGENTS.md` décrit les règles générales du dépôt : architecture, frontière CLI/UI, conventions VS Code, validations à lancer, règles release/prerelease.
- `CLAUDE.md` pointe vers `AGENTS.md` pour partager le même contexte avec Claude.

### Skills spécialisés

Les workflows agentiques sont découpés dans `.agents/skills/` :

- `dev-workflow` : développement courant, pré-vol Git, édition ciblée, validations adaptées ;
- `vscode-extension-feature` : commandes, settings, webviews, views, menus et contributions `package.json` ;
- `bugfix-diagnostic` : reproduction, diagnostic, correction minimale, test de non-régression ;
- `quality-gate` : validation locale adaptative ou complète ;
- `release-workflow` : release stable avec invariants stricts, changelog et tag ;
- `prerelease-workflow` : validation CI via `develop` et artifact `.vsix`, sans tag ni GitHub Release.

### Configuration Pi

- `.pi/settings.json` active les commandes de skills, configure la compaction de contexte et stocke les sessions dans `.pi/sessions`.
- `.pi/agent/pi-permissions.jsonc` configure `pi-permission-system` pour autoriser les lectures, recherches, traces et checks locaux courants sans confirmation, tout en gardant les edits, flows composés, bash non prévu et actions distantes sous contrôle.
- `.pi/prompts/` fournit des prompts courts et réutilisables : plan, review, plan de tests, body de PR.
- `.pi/extensions/fimod-agent.ts` ajoute des utilitaires et garde-fous locaux :
  - statut de branche et commande `fimod-agent` ;
  - blocage des éditions sur chemins protégés et sur `main` ;
  - blocage des pushes, créations de PR, actions GitHub Release et manipulations directes de refs ;
  - confirmation pour commandes potentiellement destructrices (`rebase`, `reset`, `clean`, `restore`, `rm -rf`) ;
  - commande `fimod-gate` pour lancer une quality gate légère ou complète ;
  - affichage best-effort du contexte/quota via `openai-quota`.

### Outillage local

- `Taskfile.yml` centralise les commandes usuelles : install, compile, watch, typecheck, lint, test, package, quality-gate.
- `.gitignore` exclut les sorties générées et traces agentiques locales (`.pi/sessions/`, `.task/`, `.astx/`, exports de session Pi, etc.).

## Invariant principal

L'humain garde la responsabilité des décisions externes : push, PR, tag, release, publication et changements destructifs. L'agent accélère l'exécution locale, documente ses choix et s'arrête quand une décision de mainteneur est nécessaire.
