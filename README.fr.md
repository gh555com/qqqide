<p align="center">
  <img src="https://cdn.gh555.com/u/01KK1SAAR5B53SJXGNVQWP5EB6/FPXKHX4NKOZJ6.gif" width="100%" alt="qd (qqqide)">
  © 2005 <a href="https://www.gh555.com">gh555.com</a> All Rights Reserved.
</p>

# qd (qqqide)

[English](README.md) ｜ [简体中文](README.zh-CN.md) ｜ [繁體中文](README.zh-TW.md) ｜ [日本語](README.ja.md) ｜ [한국어](README.ko.md) ｜ [Deutsch](README.de.md) ｜ **Français** ｜ [Español](README.es.md) ｜ [Português](README.pt-BR.md) ｜ [Русский](README.ru.md) ｜ [العربية](README.ar.md) ｜ [हिन्दी](README.hi.md) ｜ [Tiếng Việt](README.vi.md)

**Un outil de vibe coding de longue date.**

**Un IDE portable propulsé par l'IA pour Windows 7–11 (x64) et macOS.** Collez tout avec un aperçu WYSIWYG, parcourez n'importe quel répertoire, conservez chaque version de fichier dans une chronologie et planifiez / construisez / relisez avec un panneau IA intégré — depuis un simple dossier, sans installateur.

**Téléchargement :** <https://www.gh555.com/dl/qqqide> ｜ **Site web :** <https://www.gh555.com/qd>

## Pourquoi qqqide

> Imaginez : aujourd'hui vous utilisez Doubao, demain GPT, après-demain Qwen. Si vous voulez simplement retrouver un ou deux mots-clés dans toute votre histoire, comment feriez-vous ? Vous ne pouvez pas — il n'y a pas de matière première. **qqqide le peut.**
>
> qqqide a été conçu dès le départ pour résoudre ce problème. Il peut se connecter à n'importe quel grand modèle, et sa structure adressable à cinq niveaux **project → quest → floor → house → room**, objet d'une demande de brevet, conserve toute votre histoire comme matière première : le raisonnement de l'IA, vos échanges avec elle, chaque commande exécutée par l'IA. Vous pouvez même retrouver cette tâche au milieu d'une mer d'historique à partir d'un ou deux paramètres de commande.
>
> **Vraiment la recherche plein texte ultime.**
>
> Le panneau de chat IA de qqqide a une largeur fixe, mais il peut être étendu dans l'éditeur. Regardez attentivement chaque détail de la conception et vous découvrirez ceci : dans qqqide, tout est recherche.
>
> **Vraiment la recherche ultime dans tout l'historique.**
>
> **« L'histoire de la collaboration avec l'IA » est l'actif de notre époque.**

> **Ce qu'est ce dépôt.** Le code source du runtime client de qqqide : la couche Electron, la charge utile de l'IDE, les sources du lanceur de processus Rust, le manifeste des composants et les scripts de construction — publiés pour que le code puisse être lu et audité (voir `LICENSE` ; code source visible, pas une licence open source).
>
> **Les contributions sont bienvenues** — rapports de bugs, correctifs, documentation, tests, traductions. Voir `CONTRIBUTING.md` ; les mainteneurs et leurs domaines sont listés dans `TEAM.md`.
>
> Le **projet frère VS Code / Code-OSS / VSCodium** — collage universel et médias riches au sein de la famille VS Code, avec les discussions de feuille de route — se trouve sur **[gh555com/qqq](https://github.com/gh555com/qqq)**. Même base d'idées, deux produits différents : une extension pour les éditeurs que vous utilisez déjà, et un IDE autonome.

## Points forts

- **Collez tout, en WYSIWYG.** Captures d'écran, fichiers image / vidéo / audio, dossiers, pages HTML et fragments du presse-papiers se collent directement dans n'importe quel document — `.md`, `.txt`, extensions personnalisées, voire fichiers sans extension — et s'affichent sur place sous forme de cadres vivants que vous pouvez prévisualiser, lire et exporter.
- **Explorateur de fichiers Roam.** Navigation au clavier sur toute la machine (pas seulement le projet en cours), emplacements récents, copie / déplacement / suppression transactionnels avec reprise, et intégration du presse-papiers avec le gestionnaire de fichiers du système.
- **Panneau IA.** Chat multitâche avec étages persistants, compression du contexte, niveaux d'IA par tâche, appels d'outils (fichiers, recherche, terminaux, web) et **BYOK** — apportez votre propre clé API, directement vers le point de terminaison que vous configurez.
- **Éditeur et chronologie.** Éditeur basé sur Monaco avec chronologie locale des versions de fichiers (instantanés lors des modifications et des écritures pilotées par l'IA / les outils), comparaisons côte à côte et restauration.
- **goods — composants intégrés.** Un hôte de composants pilote les outils maison (terminal, boîte de réception, recherche, git, collage d'images, explorateur de fichiers, …) avec un protocole d'enregistrement unique.
- **Mise à jour automatique signée et atomique.** Les mises à jour complètes du paquet sont vérifiées par signature Ed25519 (clé publique intégrée au lanceur), préparées en arrière-plan et échangées de façon atomique au démarrage. Détails dans `SECURITY.md`.
- **Portable par conception — la seule édition.** Aucun installateur et aucun encombrement sur le lecteur C : décompressez pour installer, supprimez pour désinstaller. L'application s'exécute depuis un dossier, et les données de projet comme de l'application voyagent avec lui. Un petit dossier d'état au niveau de l'OS (`%LOCALAPPDATA%\qqqide` sous Windows) conserve l'état entre fenêtres ; la liste exacte est dans `PRIVACY.md`.
- **1/10 de l'empreinte mémoire.** Environ un dixième de la mémoire des IDE de bureau courants — un lanceur fin, une couche légère et un exécuteur de processus natif.
- **Toutes les plateformes, toutes les puces.** Windows 7 SP1 → 11, macOS (Intel et Apple Silicon) et Linux, en x64 comme en arm64 — une seule base de code.

## Architecture

qqqide est un système de bureau à quatre couches :

| Couche | Répertoire | Rôle |
| --- | --- | --- |
| Lanceur | *(distribution séparée)* | Lanceur natif minuscule : répartition, mise à jour automatique atomique et vérifiée |
| Coque | `shell/` | Processus principal Electron (TypeScript → esbuild) : fenêtres, pont IPC, gestion des processus et composants |
| Exécuteur | `ghrun/` | Lanceur de processus Rust : un processus par commande, limites de ressources au niveau du noyau, chien de garde anti-blocage |
| Charge utile | `server-app/` | L'IDE lui-même : UI, éditeur, panneau IA, composants intégrés (rechargeables à chaud) |

Electron est volontairement figé sur **22.3.27** — c'est la dernière série qui fonctionne sous Windows 7 SP1. Les compromis que cela implique, ainsi que les défenses compensatoires, sont documentés dans `SECURITY.md`.

## Organisation du dépôt

```
shell/            Sources du processus principal Electron (TypeScript)
server-app/       Charge utile IDE : core, panneau IA, éditeur, goods, locales (13 langues)
ghrun/            Sources du lanceur de processus Rust + chien de garde
shell-build/      Scripts de construction : bundling esbuild, serveur de dev, packaging
engines/          Manifeste des composants + binaires précompilés (lanceur de processus, ripgrep) + ponts Python
assets/           DLL de runtime VC++ locales à l'application (compatibilité Windows 7)
ci/               Vérifications statiques (node --check) et tests unitaires (node:test)
docs/             Glossaire et notes publiques
.github/          Workflows CI
```

## Build & test

Prérequis : **Node.js ≥ 16** (la CI tourne sous Node 20), npm. Le produit cible Windows ; les scripts de construction fonctionnent sous Windows, Linux et macOS.

```bash
npm ci              # installer la chaîne d'outils de dev (esbuild, TypeScript, …)
npm run build       # bundler shell/*.ts → shell-out/ (esbuild)
npm test            # tests unitaires (node:test) — machine d'encodage, comparaison de versions, tokenizer cmd, …
npm run check       # porte locale complète : syntaxe + types + tests
npm run lint        # ESLint (trois règles, avertissements uniquement) sur la charge utile
npm run smoke       # smoke de bout en bout : démarrage → sonde → sortie (dossier de données temporaire isolé, code de sortie non nul en cas d'échec)
npm run dev         # boucle de dev : esbuild watch + serveur de dev + Electron
```

`npm test` couvre les parties où un bug corrompt des données plutôt que de simplement mal se comporter : la machine d'encodage de texte (BOM / UTF-8 strict / GBK), le tokenizer de commandes Windows (découpage des guillemets / routage spawn en tableau), la comparaison sémantique de versions, l'analyseur de sonde `.gitignore` et les règles de fusion multi-instances des escouades de fenêtres. La CI (`.github/workflows/static-checks.yml`) exécute à chaque push la porte de syntaxe, `tsc --noEmit`, la suite de tests et le lint en avertissements seulement. `npm run smoke` lance la vraie coque contre la webapp embarquée dans un dossier de données temporaire isolé, attend le signal de disponibilité du renderer, sonde le pont preload via IPC, puis quitte avec un code de statut — la CI (`.github/workflows/smoke.yml`) l'exécute aussi à chaque push.

## Ce qui n'est volontairement pas dans ce dépôt

Pour que l'arbre publié reste vérifiable, ces parties vivent en dehors :

| Partie | Raison |
| --- | --- |
| `launcher/` | Le lanceur natif est distribué en binaire ; ses sources sont maintenues séparément |
| `op/`, `tools/`, `proxy/` | Pipeline de traduction interne, outillage de release, assistants réseau |
| `do/` | Documentation d'ingénierie interne |
| Sorties de build | `shell-out/`, paquets finis et artefacts de release ne sont jamais commités |

C'est pourquoi ce dépôt n'est pas une recette en une commande pour reproduire le produit livré — c'est le cœur lisible et auditable : coque + charge utile + exécuteur + scripts de construction, avec les chemins d'intégrité des mises à jour entièrement visibles.

## Sécurité & confidentialité

- `SECURITY.md` — modèle de menace, défenses en place (mises à jour signées, durcissement de la navigation, écritures atomiques) et compromis connus (pourquoi `webSecurity`/`sandbox` sont assouplis pour le contenu local ; pourquoi Electron 22).
- `PRIVACY.md` — les classes exactes de champs de télémétrie (compteurs agrégés et environnement uniquement ; jamais le contenu des fichiers, les prompts ou les frappes clavier), ainsi que la nature purement locale des données de projet et du presse-papiers.
- `secret-guard` — un scanner local optionnel qui détecte les formats d'identifiants bien connus avant qu'ils ne soient commités.

Les signalements de sécurité sont vraiment bienvenus : voir `SECURITY.md` pour le canal privé.

## Contribuer

**Les pull requests externes sont ouvertes.** Rapports de bugs, correctifs, documentation, tests et corrections de traductions sont tous bienvenus ; les PR vers `qq` sont revues sous 3 jours ouvrés. Commencez par `CONTRIBUTING.md`, et voyez `TEAM.md` pour savoir qui maintient quel domaine.

Les signalements de sécurité passent par le canal privé de `SECURITY.md` — merci de ne pas ouvrir d'issue publique pour cela.

Nouveau dans la terminologie (`floor`, `house`, `goods`, `qgs`, …) ? Voir `docs/GLOSSARY.md`. Pour la carte au niveau des modules de la charge utile et ses points d'intégration globaux, voir `docs/MODULE-MAP.md`.

## Licence

**Code source public et auditable — pas une licence open source.** Vous pouvez consulter et cloner le code pour l'étude personnelle, la recherche et la revue de sécurité/audit. L'usage commercial, la redistribution, les forks/miroirs, les œuvres dérivées et l'imitation de l'UI/trade dress du produit ne sont pas autorisés. Termes complets : [`LICENSE`](LICENSE).

## Contact

- Site officiel : <https://www.gh555.com/qd> · Téléchargements : <https://www.gh555.com/dl/qqqide>
- Avancement du développement depuis le 2026.05.16 : <https://github.com/gh555com/qqq/discussions/7>
- Journal des modifications : <https://www.gh555.com/gaea/d/qqqide#changelog>
- E-mail : **ky@gh555.com** (général) · **29492511@qq.com** (sécurité)

<p align="center">
Sichuan Dream Technology Co., Ltd. · Chengdu, Chine
</p>

<sub>Mots-clés : IDE IA, IDE portable, collage WYSIWYG, coller une image, gestionnaire de fichiers, médias riches, aperçu Markdown, aperçu média, chronologie, diff, mise à jour chiffrée, Ed25519, éditeur, Windows 7, recherche sur tout l'historique, adressable à cinq niveaux, 粘贴图片, ファイルマネージャー, Bild einfügen, 이미지 붙여넣기, Вставить изображение, لصق الصورة, Pegar imagen, Colar imagem, छवि चिपकाएं, Dán hình ảnh</sub>
