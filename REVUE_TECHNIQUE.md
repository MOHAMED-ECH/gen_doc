# Revue technique — plateforme Dossier

Analyse statique et execution locale du depot a la revision `247a746`, confrontee a
`DOSSIER_IMPLEMENTATION_IA_DOCUMENTAIRE.md`.

Deux passes : lecture du code, puis **execution de l'application pilotee par son API**.
Les defauts **C-01, C-02, C-04, C-11 et C-12** ont ete reproduits sur l'application en
fonctionnement ; les autres resultent de la lecture et sont signales comme tels.

La seconde passe a **corrige deux conclusions** de la premiere version (portee reelle du
transcript fabrique, gravite de C-04) et confirme trois points forts que la lecture
sous-estimait (section 4b).

---

## 1. Verdict

**Ce n'est pas une application incomplete. C'est un document d'architecture rendu sous
forme de maquette qui tourne — et la maquette ne tourne pas sur une autre machine que
celle de son auteur.**

Le depot contient beaucoup de code correct qui ne sert a rien aujourd'hui. Le moteur
d'autorisation est bien ecrit, et inatteignable depuis l'interface. Le worker d'extraction
est serieux, et ses dependances ne sont declarees nulle part, donc il ne fonctionne pas. Le
constructeur de paquets d'audit est rigoureux, et il produit des archives qui
s'auto-invalident. Un code de qualite qu'on ne peut pas executer a, en valeur produit,
exactement le meme poids qu'un code absent.

Trois affirmations, chacune verifiee sur l'application en marche :

- **Elle n'est pas exploitable.** Pas « limitee » : inutilisable en l'etat sur toute machine
  autre que celle d'origine, et sur celle-ci meme, plafonnee a 12 Mo par fichier et figee
  au-dela de quelques centaines de documents.
- **Sa logique metier est majoritairement simulee.** Les quatorze decisions que le produit
  pretend prendre sont des constantes, des ternaires ou des sous-chaines de noms de
  fichiers.
- **Son interface conduit a des impasses.** Le sous-systeme le plus abouti du code n'a aucun
  chemin d'acces, et le test visuel officiel du projet certifie cette impasse comme
  comportement attendu.

### Detail

**Le socle de gouvernance est bien ecrit — mais inexploitable.** Controle d'acces, chaine de provenance
d'extraction, journal d'audit et paquet d'audit signe sont ecrits avec un soin rare pour
un prototype : verrouillage optimiste par revision, double controle demandeur != decideur,
justifications obligatoires, secrets qui ne touchent jamais le disque, ZIP deterministe et
JSON canonique.

**Le moteur produit est une maquette.** Aucun appel de modele n'existe (`fetch`,
`http.request` et `createConnection` sont absents de tout le code serveur). La recherche
est un comptage de mots. La reponse est une concatenation d'extraits. La generation
s'arrete sur cinq titres de sections ecrits en dur. Le workflow d'ingestion en onze etapes
s'execute d'un bloc dans une boucle synchrone, puis affiche une chronologie horodatee comme
si elle s'etait deroulee.

Le `README.md` est honnete sur ces limites ; **l'interface ne l'est pas**. Elle affiche un
fournisseur « Ollama local · Disponible », un bouton « Valider » qui repond « Configuration
valide » sans rien contacter, une couverture « 100 % » calculee par un ternaire, et des
seuils de gouvernance qu'aucune ligne de code ne lit.

### Chiffres

| Mesure | Valeur |
|---|---|
| Appels de modele dans le code serveur | 0 |
| Contrats API du §13.2 implementes | 18 / 76 (39 routes servies, dont 21 hors dossier) |
| Seuils de gouvernance affiches / appliques | 3 / 0 |
| Contraste de l'anneau de focus | 1,29:1 (3:1 requis) |
| Tests | 39 executes, 37 passent, 1 echoue, 1 ignore |

---

## 1b. Exploitabilite : peut-on reellement s'en servir ?

### Un clone frais, en suivant le README a la lettre

Le README donne `cd app` puis `node server.js`. Aucune installation de dependances, ni
Node, ni Python. Il n'existe dans tout le depot **ni `requirements.txt`, ni
`pyproject.toml`, ni `Pipfile`**, et le mot `pip` n'apparait nulle part.

```text
$ node server.js
IA documentaire MVP running on http://localhost:5199

$ curl /vendor/lucide.js
HTTP 500          # toute l'iconographie disparait, en silence

$ python3 workers/extractor.py --capabilities
  "pdf": false   "docx": false   "xlsx": false
  "pptx": false  "images": false "text": true
  "ocr": { "available": false }

$ # depot d'un PDF, le format central du produit :
  statut : failed
  message: No module named 'pdfplumber'
```

Une plateforme documentaire qui, a l'installation, accepte les `.txt` et rien d'autre.
Comme `renderIcons()` emploie `window.lucide?.createIcons()`, l'absence d'icones ne produit
aucun message : les boutons a icone seule (fermer, retirer, actualiser, envoyer une
question) deviennent des carres vides sans libelle.

### Meme entierement provisionnee

- **12 Mo par fichier, 14 Mo par lot**, imposes par un transport base64 dans un corps JSON
  charge en memoire des deux cotes. Le corpus vise par le dossier ne rentre pas.
- **Windows uniquement en pratique** : `tesseract.exe`, `C:/Program Files/Tesseract-OCR`,
  provisionnement PowerShell, Python cherche dans `%USERPROFILE%\.cache\codex-runtimes\...`,
  Playwright importe depuis `C:/Users/XPS/...`, Edge depuis `C:\Program Files (x86)\...`.
- **Une seule identite** : le client envoie `X-Dossier-User: state.session.id`, et la session
  derive de ce meme en-tete. Aucun menu de compte, aucune deconnexion, aucun selecteur.
- **Le serveur se fige a mesure que le corpus grandit.**

```text
# cout d'UNE requete mutante, mesure
   documents |  ecriture d'etat
          10 |     127 ms
         100 |    1180 ms
         500 |    5111 ms
        1000 |    9038 ms

# dont, a 1000 documents, en blocage total de l'event loop :
   structuredClone du catalogue : 2395 ms
   JSON.stringify indente       : 3390 ms
   fichier reecrit              : 208,5 Mo
```

Mille documents, c'est un petit service. A ce volume, chaque question posee gele le serveur
pres de six secondes **pour tous les utilisateurs**. Ce n'est pas une dette de performance :
c'est un plafond d'usage atteint avant le premier deploiement reel.

### Que peut-on effectivement produire ?

Une reponse affichee a l'ecran avec ses extraits. C'est tout. Pas de document genere (le
pipeline s'arrete au plan), pas d'export DOCX / PDF / Markdown, pas de rapport de revue. Le
seul artefact telechargeable est le paquet d'audit, et il se bloque tout seul des qu'un
administrateur a configure un fournisseur.

---

## 1c. Logique metier : qu'est-ce qui calcule vraiment ?

Le **worker Python** (604 lignes) fait un vrai travail : segments, pages, coordonnees,
methode, confiance. C'est la seule brique qui transforme une entree en connaissance. La
**couche metier Node** empilee dessus n'ajoute presque aucun calcul :

| Ce que le produit annonce | Ce que le code fait | Verdict |
|---|---|---|
| Classification documentaire | Cherche « contrat », « rapport » dans le *nom du fichier* | sous-chaine |
| Score de qualite | Table sur l'extension : `.pdf` -> 0,94, image -> 0,82 | constante |
| Nommage normalise | Concatenation date + type + slug, appliquee d'office | mecanique |
| Nombre de pages | Si extraction absente : `Math.ceil(taille / 120000)` | invente |
| Plan de livrable | Cinq titres en dur, identiques quels que soient corpus et langue | constante |
| Sections sans preuve | `evidence_count` = 2 pour les index 0-1, 0 ensuite | index de boucle |
| Affirmations verifiees | Une phrase unique et invariable | constante |
| Couverture | `supported ? 1 : 0` | ternaire |
| Conflits entre sources | `conflicts: []`, jamais alimente | vide |
| Transcription audio/video | Segment invente, confiance 0,78, 0-4200 ms | fabrique |
| Detection de cachets | Regex sur quatre mots : cachet, tampon, sceau, seal | regex |
| Proprietaire du document | `owner: "demo.user"` — identite **inexistante** (les comptes sont `user_demo`, `user_ops`...), alors que `actorId` est dans la portee | litteral mort |
| Seuils de gouvernance | Trois litteraux affiches, lus par aucun code | decoratif |
| Routage des modeles IA | `resolveAiRoute()` calcule une route qu'aucun appelant n'utilise | sans effet |

Le champ `owner` resume le probleme : dans un produit dont la these est « conserver une
chaine de preuve complete de l'original jusqu'a chaque phrase produite », le champ qui
repond a « qui a verse ce document ? » est une chaine litterale ne correspondant a aucun
compte, alors que l'identite reelle etait dans la portee de la fonction.

---

## 1d. UX/UI : le meilleur code du depot n'a aucun chemin d'acces

Le moteur d'habilitations est la partie la plus travaillee du projet. Il est **impossible a
exercer depuis l'interface** :

- le client envoie toujours `X-Dossier-User: state.session.id` ;
- `state.session` provient de `GET /session`, qui derive du meme en-tete ;
- aucun ecran ne permet de changer d'identite (le bouton en haut a droite n'a pas de
  gestionnaire de clic) ;
- le bouton « Decider » ne s'affiche que si `approval.requested_by !== state.session.id`.

Toute demande d'approbation creee depuis l'interface est donc **definitivement bloquee**.
Plus revelateur : `tests/visual-qa.mjs` cree une demande d'export de contenu puis **attend
explicitement** l'apparition de « Second valideur requis » comme etat final reussi. La
recette officielle valide le blocage comme comportement attendu.

### Ce qui est affiche mais ne fait rien

| Element | Comportement reel |
|---|---|
| Cloche de notification | Aucun gestionnaire d'evenement. Decor. |
| Bouton d'identite | Seuls son libelle et son `title` sont ecrits. Pas de menu, pas de deconnexion. |
| Fil d'Ariane du header | « Organisation pilote / Politiques internes » ecrit en dur dans `index.html`. Ment des qu'on change de collection. |
| Bouton « Reviser » | Ouvre un tiroir en lecture seule. Aucune decision possible. |
| Bouton « Valider » fournisseur | Repond « Configuration valide » sans rien contacter, pas meme Ollama en local. |
| Seuils (ecran Politiques) | Affiches, non modifiables, lus par aucun code. |
| Selecteur de collection (Generation) | Il n'y en a pas : le corpus est lu sur `#collection`, sur un autre onglet. |

L'affordance la plus importante du produit est absente : **« ouvrir a la page »**. Cliquer
une preuve ouvre une fiche de metadonnees, jamais la page surlignee — alors que les
coordonnees sont extraites, normalisees et stockees pour chaque segment.

---

## 1e. Les tests : ils verrouillent la fiction

Deux moities. Les tests d'autorisation sont de vrais tests rouges : un administrateur
plateforme n'obtient aucun acces documentaire implicite, un contributeur ops ne franchit pas
vers `col_policy`, une identite suspendue est refusee en 403 et une inconnue en 401, codes
d'erreur verifies. Ceux-la font leur travail.

Les tests de la couche metier certifient le remplissage.

**Le test qui rend la constante correcte :**

```js
test("generation planning marks sections without evidence", () => {
  const store = createStore();                // aucun document
  const project = planGenerationProject(store, ...);
  assert.ok(project.coverage.some((item) => item.missing_sources));
});
```

L'assertion est vraie par construction (`evidence_count` = 0 pour tout index >= 2) sur un
store **sans aucun document**. Ce test ne peut pas echouer et ne peut rien detecter. Il
transforme une constante en comportement attendu, ce qui la rend plus difficile a retirer
qu'a ecrire.

**Le test qui partage l'angle mort du code :**

```js
assert.doesNotMatch(packageText, /[A-Za-z]:[\\/]/);
```

C'est **la meme regex non ancree** que `containsProhibitedMaterial()` en production, celle
qui prend le `s://` de toute URL pour un chemin Windows. Le test applique le predicat
defaillant pour valider le predicat defaillant. Il passe uniquement parce que le store de
test n'a aucun fournisseur configure.

Trente-neuf tests au vert, et les deux defauts critiques du produit passent au travers.

---

## 1f. Le worker OCR : correct, et probablement inutilisable

Le worker Python est la partie honnete du systeme : `extract_image()` renvoie `needs_ocr`
avec un avertissement explicite quand aucun moteur n'est disponible — la « degradation
explicite » du §1.3 que la couche Node pietine ailleurs.

Mais il ne met rien en cache. Pour **chaque page** d'un PDF scanne :

```text
ocr_pdf_page(page)
  -> ocr_capabilities()      2 sous-processus (--list-langs, --version)
  -> ocr_image(page)
       -> ocr_capabilities()  2 sous-processus de plus
       -> find_tesseract_runtime()   sondages disque repetes
       -> pdftoppm + tesseract       le travail utile

soit ~4 lancements inutiles par page, avant tout OCR reel.
```

Sur un PDF scanne de 100 pages : environ 400 lancements de processus superflus. Et
`document-extractor.js` plafonne l'ensemble du worker a `timeout: 60_000`. **L'OCR d'un
document scanne de taille reelle — la capacite phare FR-003 — expire tres probablement et
remonte comme extraction echouee.** Correctif : memoiser `ocr_capabilities()`, quelques
lignes.

---

## 2. Ce qui vaut d'etre conserve

Trois choses, qu'il faut qualifier honnetement : elles sont bien ecrites, et aujourd'hui
sans valeur d'usage.

- **Le worker Python d'extraction** : la seule brique qui produise vraiment de la
  connaissance. Il lui manque un `requirements.txt` et la portabilite hors Windows.
- **`authorization.js`** : modele de permissions correct, verrouillage optimiste, double
  controle, garde du dernier administrateur actif. Valeur produit actuelle : nulle, faute de
  chemin d'acces dans l'interface.
- **La construction du paquet d'audit** : JSON canonique, ZIP deterministe, manifeste et
  checksums. Ce sont sa verification et son ancre de confiance qui ne tiennent pas.
- **Les tests d'autorisation, et eux seuls** : de vrais tests rouges sur les refus d'ACL,
  codes et statuts verifies. Le reste de la suite est a reecrire avec la logique qu'elle
  certifie.
- **`provision-ocr.ps1`** : versions epinglees, SHA-256 verifie sur l'installeur *et* sur
  chaque modele de langue, manifeste d'integrite. Hygiene de chaine d'approvisionnement
  serieuse, a porter hors Windows.
- **La feuille de style en tant que code** : 200 classes definies, *aucune* morte, six
  `!important`, quatre niveaux de `z-index`. Les critiques portent sur la typographie et les
  contrastes, pas sur la tenue du fichier.

Le reste de la couche metier est a reecrire, pas a corriger. Ce n'est pas du code
imparfait : c'est du remplissage en attendant le vrai.

Detail des mecanismes corrects, pour memoire :

- **RBAC + ACL par collection** (`authorization.js`) : permissions globales et par
  collection separees, filtrage avant lecture / question / ingestion / generation / export,
  garde « au moins un administrateur actif », interdiction de s'auto-suspendre.
- **Separation des devoirs reelle** : `role_platform_admin` ne detient aucune permission
  `audit.*`.
- **Double controle des droits sensibles** : file d'approbation, justification de 12
  caracteres minimum, `expected_revision`, refus explicite quand le demandeur decide sa
  propre demande.
- **Secrets en echec ferme** : jamais renvoyes par l'API, jamais serialises, fournisseurs
  cloud repasses en « non configure » a chaque redemarrage, avec test de non-regression.
- **Provenance d'extraction** : chaque segment porte page, bbox normalisee, locator type
  (page, diapositive, plage de cellules, paragraphe, ligne de tableau), methode et confiance.
- **Construction du paquet d'audit** : JSON canonique proche RFC 8785, ZIP deterministe,
  manifeste + `checksums.sha256` + signature Ed25519, ecriture atomique.
- **Persistance locale** : snapshot atomique, mode 0600, serialisation des ecritures
  concurrentes, sauvegarde sur SIGINT/SIGTERM, validation de version de schema.

---

## 3. Les trois ecarts structurels

### 3.1 Une « IA documentaire » sans IA

Aucun modele n'est jamais appele, y compris Ollama en local ou aucune contrainte de
confidentialite ne s'y oppose. Le registre de fournisseurs et `resolveAiRoute()` sont un
modele de donnees sans consommateur.

Consequences : recherche par comptage de termes plafonne a 4 occurrences par mot, sans
BM25, sans embeddings, sans hybride, sans reranking (le §8 en fait un point non
negociable) ; « synthese » = concatenation litterale des extraits ; unique claim constant ;
couverture valant 1 ou 0. `validateAiProvider()` refuse meme de pinger
`127.0.0.1:11434` — verification locale, gratuite, sans sortie reseau — et repond
« configuration valide » sur la foi d'un champ `configured`.

### 3.2 Le workflow est un decor

`startBatch()` est une boucle `for` sur onze libelles qui pousse onze evenements dans le
meme millisecond, puis materialise les documents et renvoie le lot termine. L'extraction
reelle a deja eu lieu, de facon synchrone et bloquante, pendant
`POST /batches/{id}/files`. Il n'y a ni annulation (`/cancel` n'existe pas), ni reprise,
ni isolement d'un fichier en echec, ni progression par page.

### 3.3 De la preuve fabriquee

- Tout fichier `.mp3/.mp4/.wav/.m4a/.mov` recoit un transcript invente
  (« Segment de transcription prototype. », confiance 0,78, 0–4200 ms), affiche dans la
  fiche document avec un badge « 78 % » et un timecode.
  **Correction** : j'ecrivais que ce transcript devenait une citation opposable. C'est
  *latent*, pas actif : l'extraction echoue sur un media, le document reste en
  `needs_review`, et `answerQuestion()` ne retient que les documents `ready`. Le piege se
  refermera des qu'une action de revue existera — `buildCitation()` privilegie deja
  inconditionnellement le transcript et code en dur `00:00:00-00:00:04`.
- `planGenerationProject()` renvoie cinq sections en dur, `evidence_count: 2` pour les deux
  premieres et `0` pour les trois suivantes, **quel que soit le corpus**.
- A defaut d'extraction, la qualite du document est deduite de son extension
  (`estimateQuality()`), et alimente ensuite la metrique « Qualite moyenne ».
- A defaut de pages extraites, le nombre de pages vaut `Math.ceil(taille / 120000)`.

Aucune de ces valeurs n'est marquee comme estimee dans l'interface, alors que le §1.3 exige
que les degradations soient des etats visibles.

---

## 4. Defauts du code metier

### C-01 — Toute URL dans le journal invalide definitivement le paquet d'audit (critique, reproduit)

`containsProhibitedMaterial()` (`audit-packages.js`) cherche un chemin Windows absolu avec
`/[A-Za-z]:[\\/][^\s"']+/`. Non ancree, elle reconnait le `s://` de n'importe quelle URL.
Il suffit qu'un administrateur configure un fournisseur pour que l'endpoint entre dans le
`before/after` d'un evenement d'audit, donc dans `governance/audit-events.jsonl`.

```text
# store neuf + configureAiProvider("ollama_local", endpoint http://127.0.0.1:11434)
verification a la creation : valid
verification ulterieure   : invalid | telechargeable: false
erreurs: [ 'Package contains a secret marker or an absolute local path.' ]
```

Le paquet est cree « valide », puis marque « Altere » au premier clic sur « Verifier », et
son telechargement est bloque par un HTTP 409 — definitivement, l'archive etant immuable.

**Correctif** : ancrer la detection sur un debut de segment
(`/(?:^|[\s"'(])[A-Za-z]:[\\/]/`) et exclure les schemas d'URI. Ajouter a
`audit-packages.test.js` un cas « paquet cree apres configuration d'un fournisseur ».

### C-02 — La verification affichee a la creation est fabriquee (critique, reproduit)

`buildAuditPackage()` retourne `verification: { status: "valid", ... }` ecrit en dur, sans
jamais appeler `verifyAuditPackageArtifact()`. C'est ce qui masque C-01. Le §23.10 demande
l'inverse.

**Correctif** : verifier l'archive juste apres son ecriture et renvoyer le resultat reel ;
refuser la creation si la verification echoue.

### C-03 — L'identite est un en-tete HTTP en clair (critique, lecture)

`authenticateRequest()` fait confiance a `X-Dossier-User`. En mode `local_trusted` — le
defaut — `curl -H "X-Dossier-User: user_demo"` confere les droits d'administrateur. Tout le
moteur RBAC/ACL repose sur une valeur choisie par le client. L'ecran Administration affiche
« Mode : Local controle », libelle rassurant pour un mecanisme qui n'authentifie rien.

**Correctif** : court terme, session signee liee a `DOSSIER_AUTH_MODE=required` et bandeau
explicite en mode local ; moyen terme, validation OIDC avec sessions revocables.

### C-04 — La cle d'idempotence permet de lire une collection interdite (critique, exploite)

**Correction** : j'estimais ce defaut « improbable a exploiter ». C'est faux, et il a ete
exploite sur l'application en fonctionnement. `server.js` controle l'ACL sur la collection
*declaree dans la requete*, puis `createBatch()` consulte un index global `batch:${key}` et
renvoie le lot stocke **sans revalider quoi que ce soit**. Il suffit de declarer une
collection ou l'on a le droit d'ingerer pour recevoir le lot d'une autre.

```text
# user_demo depose un document confidentiel sur col_policy, cle "Z1"
# user_ops rejoue la cle "Z1" en declarant col_ops, ou il est contributeur
   collection : col_policy
   fichier    : remuneration-dg.txt
   TEXTE EXTRAIT : 'CONFIDENTIEL: la remuneration du directeur general
                    est de 1 850 000 dirhams.'

# par la voie normale, le meme user_ops est correctement refuse :
   GET /batches/{id}  -> collection_access_denied
   GET /collections   -> ['col_ops']
```

Divulgation de contenu documentaire franchissant une frontiere de collection — ce que toute
la couche d'autorisation existe pour empecher. Le seul obstacle est de deviner une cle, que
le client choisit librement, sans contrainte de format ni d'entropie. `data/state.json`
confirme l'index a plat (`["batch:k1", "batch_93ba..."]`) et sans expiration.

**Correctif** : prefixer par identite et perimetre
(`${actor.id}:${collectionId}:batch:${key}`), revalider l'ACL sur tout rejeu, imposer une
longueur minimale de cle, faire expirer l'index. Ajouter le test rouge correspondant.

### C-05 — Filtrage du journal d'audit ouvert en cas de sujet introuvable (eleve, lecture)

`auditSubjectCollectionIds()` renvoie `[]` quand le sujet n'est plus resolvable, et le
filtre applique `collectionIds.every(...)` — vrai sur un tableau vide. L'evenement devient
visible par toute identite disposant de `audit.read`. Le cas `audit_package` est, lui,
correctement ferme.

**Correctif** : traiter le tableau vide comme un refus, sauf liste blanche explicite de
types non rattaches a une collection, filtres alors par permission globale.

### C-06 — `GET /documents` renvoie le texte integral de tout le corpus (eleve, lecture)

La route serialise `text_content` (jusqu'a 250 000 caracteres), `segments` (jusqu'a 5 000
entrees), `figures` et `stamps`, alors que l'interface n'affiche que huit colonnes de
metadonnees. Aucune pagination nulle part.

**Correctif** : projection « fiche » pour la liste, charge complete sur
`GET /documents/{id}`, pagination par curseur.

### C-07 — Chaque mutation reecrit l'integralite de l'etat sur disque (eleve, lecture)

`sendPersisted()` appelle `persistStore()` apres chaque ecriture, et `serializeStore()`
fait un `structuredClone` de tout le catalogue avant de le serialiser en JSON indente.

**Correctif** : sortir `text_content` et `segments` du snapshot, ou accelerer le passage a
PostgreSQL ; en attendant, regrouper les ecritures.

### C-08 — Les seuils de gouvernance sont decoratifs (eleve, lecture)

`GET /admin/settings/effective` renvoie `ocr_min_confidence: 0.8`,
`citation_min_coverage: 0.85` et `abstention_min_evidence: 1`, litteraux ecrits dans
`server.js`. Aucun code ne les lit : l'abstention se decide sur `citations.length > 0`, la
revue sur un `0.8` ecrit separement dans `workflows.js` et un autre dans `extractor.py`.

**Correctif** : deplacer les seuils dans le store, les injecter dans les moteurs
d'extraction et de reponse, et les soumettre au mecanisme d'approbation deja ecrit pour les
habilitations.

### C-09 — La signature Ed25519 n'a pas d'ancre de confiance (moyen, lecture)

Une paire de cles est generee **par paquet**, la privee jetee immediatement, la publique
embarquee dans l'archive et son empreinte stockee dans le meme `state.json` que l'empreinte
de l'archive. La signature ne prouve rien de plus que le hash deja stocke.

**Correctif** : cle d'instance persistee hors snapshot et publiee separement, puis
migration vers un KMS ; et un verificateur hors ligne autonome, capable de valider une
archive sans le serveur.

### C-10 — Trois defauts mineurs (moyen, lecture)

- `serveStatic()` verifie `filePath.startsWith(publicDir)` sans separateur final : un
  repertoire frere nomme `public-backup` deviendrait servable. Latent aujourd'hui.
- Aucun en-tete de securite (`Content-Security-Policy`, `X-Frame-Options`,
  `Referrer-Policy`).
- `persistUploadedFiles()` — qui ecrit les originaux et lance l'extraction, OCR compris —
  s'execute **avant** le controle d'idempotence de `addBatchFiles()`.

### C-11 — Un clone frais demarre sans une seule icone (critique, reproduit)

Le README donne `cd app` puis `node server.js`, **sans etape d'installation**. Or
`package.json` declare `lucide` et `/vendor/lucide.js` sert le fichier depuis
`node_modules`. Sur un clone frais, cette route renvoie une erreur 500.

Cote navigateur, `renderIcons()` appelle `window.lucide?.createIcons()` : l'optional
chaining rend l'echec **totalement silencieux**. Tous les `<i data-lucide>` restent vides.
L'application perd son iconographie entiere, et surtout ses **boutons a icone seule**
(fermer le tiroir, retirer un fichier, actualiser, ouvrir une ligne, envoyer une question),
qui deviennent des carres cliquables sans libelle.

**Correctif** : ajouter l'etape d'installation au README, et traiter l'absence comme un
etat visible (repli ou bandeau) plutot qu'un echec silencieux — le §1.3 l'exige mot pour
mot.

### C-12 — Les erreurs non gerees divulguent l'arborescence du serveur (eleve, reproduit)

Le `catch` global recopie `error.message` dans `detail` et `error.code` dans l'URI `type` :

```json
{
  "type": "https://ia-documentaire.local/problems/ENOENT",
  "status": 500,
  "detail": "ENOENT: no such file or directory, stat
             '/home/user/gen_doc/app/node_modules/lucide/dist/umd/lucide.min.js'"
}
```

Incoherence frappante : le constructeur de paquets d'audit supprime exactement ce type
d'information (`sanitizeForAudit()` -> `[redacted-local-path]`, `safeStorageReference()`),
mais pas la reponse HTTP, canal bien plus expose.

**Correctif** : message generique plus `correlation_id` cote client, detail complet dans le
journal serveur uniquement.

---

## 4b. Ce que l'execution a confirme — dans les deux sens

Trois points ou le code est **meilleur** que la lecture ne le suggerait :

- **Le garde-fou numerique fonctionne, et il est astucieux.** `containsRequiredTokens()`
  exige que tout terme de 4 chiffres ou plus soit litteralement present dans le document.
  « budget de maintenance 2027 » repond avec sa preuve ; « … 2031 » s'abstient proprement,
  la ou un moteur purement semantique aurait servi le chiffre de 2027 avec assurance. Bonne
  intuition sur le risque n° 1 du §24.
- **Aucune faille XSS trouvee.** Les 40 interpolations atteignant un `innerHTML` ont ete
  auditees : toute valeur d'origine utilisateur ou documentaire passe par `escapeHtml()`,
  y compris dans les attributs. Reserve : la discipline est *manuelle*, dans un produit dont
  le §12.2 pose que le contenu documentaire est hostile par defaut.
- **Le ZIP ecrit a la main est correct.** Teste sur 202 entrees : deterministe au bit pres,
  noms non-ASCII preserves, drapeau UTF-8 `0x0800` pose, entrees vides gerees, entrees
  chiffrees refusees. Limite : ni ZIP64 ni garde au-dela de 65 535 entrees ou 4 Go.

Un point ou le moteur est **plus faible** que la lecture ne le montrait : pour moins de
quatre termes utiles, `minimumScore` vaut 1 — un seul mot suffit. La requete « dirhams »
renvoie une reponse affirmative avec « Couverture 100 % » et une preuve, alors qu'aucune
question n'a ete posee. L'abstention protege des mauvaises reponses longues, pas des
fausses certitudes courtes.

### Preuve d'execution du workflow

```text
# POST /api/v1/batches/{id}/start
evenements: 11
premier  : 2026-08-29T22:11:23.738Z
dernier  : 2026-08-29T22:11:23.738Z
duree du workflow 11 etapes : IDENTIQUE (0 ms)
```

Les onze horodatages sont rigoureusement identiques.

---

## 5. Design et accessibilite

La direction visuelle est bonne (palette teal sobre, densite maitrisee, etats vides
soignes, Lucide servi localement). Le probleme est la calibration.

### Typographie trop petite

Sur 2 946 lignes de `styles.css` : **26 declarations a 10 px, 20 a 11 px, 19 a 12 px, 17 a
9 px, 4 a 8 px**, contre trois seulement a 13 px. Le corps de texte reel se situe entre 9
et 12 px, pour un outil regarde sept heures par jour, sur des tableaux denses, avec de
l'arabe — dont les diacritiques demandent plus de corps que le latin, pas moins.

### Trois manquements mesures (formule WCAG 2.1)

| Element | Mesure | Exigence | Effet |
|---|---|---|---|
| Anneau de focus | 1,29:1 | 3:1 | Outline teal a 18 % d'opacite : invisible au clavier |
| `--muted` sur `--canvas` | 4,24:1 | 4,5:1 | Texte secondaire, employe a 9–11 px |
| `--amber` sur `--amber-soft` | 3,33:1 | 4,5:1 | Couleur des badges d'avertissement |

S'y ajoutent : les lignes du tableau de la bibliotheque portent `tabindex="0"` mais n'ont
qu'un gestionnaire `click` (focusables, jamais activables au clavier) ; le conteneur
d'onglets Administration porte `role="tablist"` sans aucun `role="tab"`, `aria-selected`
ni `aria-controls` ; le tiroir document n'a ni piege de focus, ni restitution du focus.

### Ce que le systeme de design n'a pas

- Aucun jeton d'espacement ni de typographie : vingt jetons de couleur, puis 664 valeurs en
  pixels ecrites a la main et dix rayons de bordure differents.
- Pas de theme sombre (`color-scheme: light` fige).
- Pas de support RTL : aucun `dir`, aucune propriete logique, alors que l'arabe est une
  langue de premier rang (FR-003).
- Interface monolingue francaise, sans mecanisme d'internationalisation.

---

## 6. Experience utilisateur, ecran par ecran

Le schema se repete : chaque parcours s'arrete juste avant l'action qui lui donnerait sa
valeur.

- **Nouveau lot** — glisser-deposer propre. Manquent le depot de dossiers et de ZIP, et le
  pre-vol du §3.1 (formats non supportes, doublons probables, duree et espace estimes) avant
  lancement. Le plafond de 12 Mo par fichier et 14 Mo par lot, impose par un transport
  base64 dans du JSON, est une limite produit dure.
- **Traitement** — chronologie generee apres coup. Aucune progression reelle, aucun detail
  par fichier, aucune reprise.
- **Bibliotheque** — table bien faite, mais quatre colonnes du §3.3 manquent (date d'import,
  proprietaire, version lisible, confidentialite distincte de la classification), ainsi que
  l'export, la selection multiple, le tri et la pagination. La fiche n'affiche ni l'original,
  ni le rendu de page, ni le texte structure.
- **Poser une question** — le volet de preuves est la meilleure idee de l'interface. Mais
  « Ouvrir » ouvre le tiroir de metadonnees : **« ouvrir a la page », affordance centrale du
  §3.4, n'existe pas**, alors que les bbox sont deja stockees. Manquent aussi le
  multi-collections (le selecteur est mono-valeur alors que l'API accepte un tableau), les
  filtres langue et date, la detection de conflits (`conflicts` toujours vide) et le retour
  « preuve correcte / incorrecte / manquante ».
- **Generer un document** — titre, objectif, public et langue sont collectes puis ignores.
  `planGeneration()` lit `#collection`, le selecteur de l'ecran *Nouveau lot* : le corpus du
  livrable depend d'un controle situe sur un autre onglet. Le pipeline s'arrete au plan ;
  aucun export DOCX / PDF / Markdown.
- **Centre qualite** — le bouton « Reviser » ouvre le tiroir en lecture seule : **aucun
  moyen de trancher une revue**. Un element entre dans la file n'en sort jamais. Aucune des
  evaluations du §3.6 n'existe. La tuile « Qualite moyenne » (`metric-ocr`) mesure en
  realite une confiance d'extraction.
- **Administration** — l'onglet *Identites et acces* est le meilleur ecran de l'application.
  Sur les neuf vues du §3.7, il manque : collections (impossible d'en creer une),
  connecteurs, seuils, conservation, modeles et prompts, evaluation et exploitation. Le cycle
  `brouillon → revue → approbation → activation` n'existe que pour les acces ;
  `policyReleases` est un tableau statique de deux entrees.

---

## 7. Ecart aux exigences FR-001 a FR-012

| ID | Exigence | Etat | Ce qui manque |
|---|---|---|---|
| FR-001 | Import fichiers / dossiers / ZIP / connecteur | partiel | Dossiers, ZIP et connecteur absents ; plafond 12 Mo du au transport base64 |
| FR-002 | PDF, Office, ODF, HTML, images, audio/video | partiel | PDF/DOCX/XLSX/PPTX/images/texte reels ; formats legacy et ODF absents ; audio/video simule |
| FR-003 | OCR fr/ar/en, pages tournees, tableaux, cachets | partiel | Tesseract cable et verifie par manifeste, mais provisionnement Windows uniquement ; ni redressement, ni colonnes, ni formules ; « cachets » = regex sur cachet/tampon/sceau/seal |
| FR-004 | Doublons, versions, type, langue, date, auteur, tags | faible | Doublon exact SHA-256 seulement ; type = sous-chaine du nom de fichier ; date, auteur et tags absents |
| FR-005 | Nommage : proposition, previsualisation, validation, journal | non conforme | Nom applique d'office par `proposeName()`, sans previsualisation ni validation ni manifeste reversible (§6.10 exige les trois) |
| FR-006 | Recherche exacte, plein texte, semantique, hybride | absent | Comptage de termes ; pas de BM25, de vecteurs, de reranking, ni d'endpoint `/search` |
| FR-007 | Reponse sourcee, couverture, ouvrir a la page | partiel | Citations riches ; couverture binaire ; « ouvrir a la page » manquant |
| FR-008 | Abstention calibree | partiel | Se declenche sur « zero citation », calibree par aucun seuil |
| FR-009 | Generation de livrables | embryon | Plan constant, aucune redaction, aucun gabarit, aucun controle d'appui |
| FR-010 | Figures reutilisees, schemas, images marquees | inventaire seul | Figures detectees et localisees, jamais reutilisees |
| FR-011 | Export DOCX / PDF / Markdown + paquet d'audit | partiel | Aucun export bureautique ; paquet d'audit bien construit mais cf. C-01/C-02 |
| FR-012 | Administration complete | partiel | Identites et acces excellents ; collections, connecteurs, politiques, seuils, conservation, modeles, evaluations absents |

---

## 8. Qualite d'ingenierie et hygiene du depot

Les tests unitaires du domaine sont bons (39 cas, dont des tests de refus d'ACL et de
non-persistance des secrets). Mais la suite ne passe pas telle qu'elle est livree :

```text
$ node --test tests/*.test.js
not ok 4 - tests/extractor.test.js
  Error [ERR_MODULE_NOT_FOUND]: Cannot find module
  '/C:/Users/XPS/.cache/codex-runtimes/.../playwright/index.mjs'
# tests 39 | pass 37 | fail 1 | skipped 1
```

Trois fichiers contiennent des chemins absolus de la machine d'origine :
`tests/extractor.test.js` et `tests/visual-qa.mjs` importent Playwright depuis
`C:/Users/XPS/...` et lancent Edge depuis `C:\Program Files (x86)\...` ;
`document-extractor.js` cherche Python au meme endroit. Le worker d'extraction et le script
de provisionnement OCR sont Windows-only. **Le projet n'est aujourd'hui reproductible que
sur un poste.**

Depot : un seul commit, aucun `.gitignore` a la racine, aucune CI, aucune licence. Trois
artefacts n'ont rien a y faire — `.pnpm-store/v11/projects/...`, qui contient **une copie
integrale et divergente du code de l'application** ; `graphify-out/` ; `chatgpt_share.html`
(848 Ko de conversation exportee). La copie dans `.pnpm-store` est la plus dangereuse : un
lecteur presse peut corriger un bug dans le mauvais fichier.

Les migrations PostgreSQL sont soignees mais **deja divergentes du runtime** : chaque table
porte un `tenant_id` qui n'existe nulle part dans `store.js` (un seul `tenant_demo`
constant, jamais utilise comme filtre), et aucune politique `ROW LEVEL SECURITY` n'est
ecrite alors que le README en fait le point d'appui de l'isolation. Migrer aujourd'hui
serait une reecriture de la couche metier, pas un branchement de pilote.

---

## 9. Plan d'amelioration

L'ordre importe : ne pas construire l'index hybride avant d'avoir repare le paquet d'audit,
aujourd'hui la seule preuve verifiable du produit.

### P0 — Reparer et dire la verite (environ 1 semaine)

1. **Declarer les dependances** : un `requirements.txt` (pdfplumber, python-docx,
   openpyxl, python-pptx, Pillow), l'etape `npm install` dans le README, et un controle au
   demarrage qui affiche ce qui manque au lieu d'echouer en silence. Tant que ce point n'est
   pas traite, personne d'autre que vous ne peut verifier quoi que ce soit.
2. **Corriger C-01 et C-02 ensemble** : ancrer la regex anti-chemin, verifier reellement
   l'archive a la creation, ajouter le test « paquet cree apres configuration d'un
   fournisseur » (qui echoue aujourd'hui).
2. **Fermer C-04 en premier** : c'est la seule fuite de contenu demontree. Prefixer les
   cles par identite et perimetre, revalider l'ACL sur tout rejeu, imposer une longueur
   minimale de cle, faire expirer l'index, ajouter le test rouge correspondant.
3. **Fermer C-05, C-11 et C-12** : refus quand le sujet d'audit n'est plus resolvable ;
   etape d'installation au README et repli visible si l'iconographie manque ; message
   generique et `correlation_id` cote client.
3. **Alleger `GET /documents`** (C-06) et introduire une pagination par curseur.
4. **Rendre l'interface honnete** : etiqueter « estime » toute qualite ou pagination deduite
   de l'extension ou de la taille ; supprimer le transcript factice ; remplacer le faux feu
   vert de « Valider » par un vrai ping local d'Ollama ; afficher un bandeau explicite en
   mode d'authentification local.
5. **Debloquer l'accessibilite** : anneau de focus opaque a 3:1 minimum, activation clavier
   des lignes de bibliotheque, retrait ou completion du motif `tablist`, remontee de
   `--muted` et `--amber` au-dessus de 4,5:1.
6. **Rendre le depot reproductible** : supprimer les chemins `C:/Users/XPS/...`, resoudre
   Playwright et Python normalement avec un *skip* propre s'ils sont absents, ajouter une CI
   qui lance `node --test`, retirer `.pnpm-store/`, `graphify-out/` et `chatgpt_share.html`
   de l'index avec un `.gitignore` racine.

### P1 — Remplacer la simulation par du calcul (environ 6 a 10 semaines)

7. **Un selecteur d'identite** : sans lui, le moteur d'habilitations reste du code mort et
   la file d'approbation une impasse. Quelques heures pour rendre exploitable le meilleur
   module du depot.
8. **Brancher Ollama pour de bon** : chat et embeddings derriere `resolveAiRoute()`, avec
   delai d'expiration, budget de jetons, repli explicite et journalisation du modele et de
   ses parametres. Le mode `offline_strict` autorise le local.
8. **Construire l'index hybride sur les segments existants** : BM25 lexical + embeddings
   locaux, fusion et reranking. La provenance par segment est deja produite ; c'est l'atout
   du projet, et il n'est pas exploite.
9. **Rendre les seuils effectifs** (C-08), sous le mecanisme d'approbation deja ecrit pour
   les habilitations.
10. **Sortir l'extraction de la requete HTTP** : file de travail, progression par fichier et
    par page, evenements horodates distincts, echec non bloquant, annulation et reprise,
    diffusion en SSE.
11. **« Ouvrir a la page »** : visionneuse affichant la page et surlignant la bbox de la
    citation. Meilleur rapport valeur/effort de la liste — les donnees sont la, il manque
    l'ecran.
12. **Boucler les files de revue** : endpoints de decision pour cachets, qualite et
    propositions de nommage, avec les actions correspondantes dans l'interface.
13. **Calculer ce qui est constant** : `evidence_count` par section depuis une vraie
    recherche, `claim_coverage` depuis les claims reellement appuyes, detection de conflits.
14. **Rediger, verifier, exporter** : generation section par section, controle d'appui de
    chaque affirmation, puis export Markdown, DOCX et PDF (FR-011).

### P2 — Industrialiser (environ 3 a 6 mois)

15. **Introduire le tenant dans le modele metier** avant de brancher PostgreSQL, puis
    l'adaptateur transactionnel et les politiques RLS.
16. **OIDC reel** avec sessions revocables, retrait de `X-Dossier-User` (C-03).
17. **Ancrer la confiance de la signature** (C-09) : cle d'instance persistee hors snapshot,
    puis KMS/HSM, et un verificateur hors ligne autonome livre avec le paquet.
18. **Rendre le poste portable** : worker d'extraction et provisionnement OCR sur Linux et
    macOS, aujourd'hui bloques sur `tesseract.exe` et PowerShell.
19. **Completer l'administration** : collections, connecteurs, conservation, modeles et
    prompts, evaluations, chacun avec le cycle `brouillon → revue → approbation →
    activation` deja eprouve sur les acces.
20. **Refondre le systeme de design** : jetons d'espacement et echelle typographique a
    partir de 14 px pour le texte courant, theme sombre, proprietes logiques et support RTL,
    internationalisation.
21. **Mettre en place le harnais d'evaluation du §16** : corpus golden, metriques de
    retrieval, de citation et d'abstention, porte de promotion bloquant les regressions.
    Sans lui, aucune amelioration P1 ne sera mesurable.
