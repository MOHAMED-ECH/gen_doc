# Dossier - IA documentaire offline-first

Premiere tranche verticale executable de la plateforme definie dans
`DOSSIER_IMPLEMENTATION_IA_DOCUMENTAIRE.md`.

Le produit demarre en mode `offline_strict`. Les traitements externes restent desactives
tant qu'un administrateur ne change pas explicitement le mode d'execution, ne configure
pas un fournisseur et ne l'active pas.

## Lancer l'application

```powershell
cd C:\Users\XPS\Desktop\workflow_ai_gen\app
node server.js
```

L'application utilise `http://localhost:5173` par defaut. Le port peut etre fourni avec
la variable d'environnement `PORT`.

L'instance de recette actuellement lancee est accessible sur :

```text
http://localhost:5175
```

## Tester

```powershell
cd C:\Users\XPS\Desktop\workflow_ai_gen\app
node --test tests/*.test.js
```

La recette visuelle Playwright utilise Microsoft Edge installe localement :

```powershell
node tests/visual-qa.mjs
```

Provisionnement OCR local, a executer une fois par poste :

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/provision-ocr.ps1
```

Le script verifie le SHA-256 du runtime, telecharge les modeles epingles, puis ecrit un
manifeste d'integrite dans `app/runtime/tesseract/dossier-ocr-manifest.json`.

## Capacites disponibles

- depot multiple par selection ou glisser-deposer ;
- stockage local de l'original pour les fichiers jusqu'a 12 Mo ;
- SHA-256 calcule sur les octets reels ;
- detection globale des originaux identiques ;
- workflow d'ingestion et journal d'etapes ;
- classification, nommage et controle qualite prototypes ;
- bibliotheque filtrable et fiche documentaire ;
- recherche extractive locale avec citations et abstention ;
- planification de livrables et signalement des sections sans preuve ;
- centre qualite et file de revue ;
- paquet d'audit ZIP local avec manifeste canonique, SHA-256 et signature Ed25519 ;
- verification avant telechargement, expiration, revocation et journalisation ;
- registre Ollama, OpenAI et Gemini ;
- modes `offline_strict`, `local_preferred` et `external_allowed` ;
- cles cloud non renvoyees par les API et absentes du journal d'audit ;
- interface responsive avec icones Lucide servies localement.
- catalogue durable dans `app/data/state.json` avec restauration au demarrage ;
- ecriture atomique et serialisation des mutations concurrentes ;
- idempotence conservee apres redemarrage ;
- schema PostgreSQL cible dans `app/migrations/001_initial_postgresql.sql`.
- worker d'extraction offline isole pour PDF, DOCX, XLSX, PPTX, images et texte ;
- provenance par page, zone, paragraphe, plage de cellules ou diapositive ;
- inventaire des figures integrees et candidats de cachet soumis a revue ;
- citations enrichies avec segment, methode d'extraction, confiance et coordonnees ;
- registre des capacites d'extraction dans l'ecran d'administration.
- OCR Tesseract local francais, arabe et anglais pour images et PDF scannes ;
- coordonnees et confiance OCR conservees dans chaque citation ;
- controle d'integrite offline du runtime et des modeles linguistiques.
- identites applicatives OIDC-ready, roles globaux et habilitations par collection ;
- filtrage ACL avant lecture, question, ingestion, generation et export d'audit ;
- export de contenu autorise uniquement avec droit explicite sur chaque collection et justification ;
- administration versionnee des roles, statuts et habilitations avec journal avant/apres ;
- double approbation motivee pour l'export de contenu et les roles privilegies.

## Garanties du mode offline

- Ollama local est le seul fournisseur actif au demarrage.
- OpenAI et Gemini sont desactives et non configures.
- Le mode `offline_strict` refuse leur activation.
- Revenir en mode strict desactive automatiquement les fournisseurs cloud.
- La validation de configuration ne produit aucun appel externe dans cette version.
- La reponse documentaire courante utilise le moteur extractif local et indique
  `external_call_performed: false`.
- Les cles cloud restent uniquement en memoire : le snapshot persiste la configuration
  non sensible et desactive les fournisseurs cloud au prochain demarrage.
- Le worker utilise le Python local configure par `DOSSIER_PYTHON`, puis le runtime
  embarque disponible sur le poste. Aucun appel reseau n'est effectue.
- Les traitements OCR utilisent uniquement `app/runtime/tesseract` et ne telechargent
  aucun modele pendant une ingestion.

## Limites honnetes de cette iteration

- Le catalogue metier utilise maintenant un snapshot JSON local durable. Ce backend
  convient au poste unique et au prototype ; PostgreSQL reste necessaire pour le
  multi-utilisateur, les transactions distribuees et la haute disponibilite.
- Le coffre de secrets est une abstraction en memoire pour tester les contrats. Une mise
  en production doit utiliser Vault, KMS ou le gestionnaire de secrets de l'organisation.
- PDF, DOCX, XLSX et PPTX disposent d'une extraction native locale avec provenance.
  Les images et PDF scannes disposent maintenant de Tesseract multilingue. Les pages
  sous le seuil de confiance restent soumises a revue. La transcription audio/video et
  l'index hybride restent a brancher.
- Le paquet d'audit est un ZIP telechargeable et verifie localement avec Ed25519. La
  confiance institutionnelle par KMS/HSM reste a brancher. Les contenus documentaires
  sont exclus par defaut et leur inclusion exige une ACL explicite sur chaque collection,
  une justification et une habilitation prealablement approuvee.
- Le mode local de recette utilise l'identite `user_demo` et l'en-tete applicatif
  `X-Dossier-User`. La validation cryptographique des jetons OIDC par Keycloak reste a
  brancher avant exposition reseau ; le moteur RBAC/ACL et ses refus sont deja actifs.
- PostgreSQL, Qdrant et Temporal ne sont pas encore actifs.

## Prochain lot technique

1. Validation OIDC locale avec Keycloak et sessions revocables.
2. Adaptateur PostgreSQL transactionnel sur le schema de migration fourni.
3. Adaptateur objet local/S3 avec lecture controlee et retention.
4. Index hybride lexical/vectoriel et chaine de provenance des chunks.
5. Transcription audio/video locale avec provenance temporelle.
6. Orchestration durable, retries et reprise apres panne.
