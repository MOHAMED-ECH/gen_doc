# Migrations PostgreSQL

Le runtime actuel utilise un snapshot JSON local atomique afin de fonctionner sans
service externe. Le schema SQL de ce dossier constitue le contrat de migration vers
PostgreSQL lorsque l'infrastructure est disponible.

Principes du schema :

- toutes les donnees metier portent un `tenant_id` ;
- les originaux sont dedupliques par empreinte SHA-256 ;
- les versions documentaires et leur provenance sont immuables ;
- les cles API ne sont jamais stockees ici, seul un `secret_ref` externe est autorise ;
- les cles d'idempotence sont durables ;
- les evenements d'audit disposent d'index par tenant, date et trace.

Application sur une base cible :

```powershell
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/001_initial_postgresql.sql
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/002_extraction_provenance.sql
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/003_signed_audit_packages.sql
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/004_identity_and_collection_acl.sql
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/005_governed_access_mutations.sql
```

La seconde migration normalise les executions d'extraction, segments citables,
coordonnees, figures et detections de cachets. La couche PostgreSQL applicative sera
activee apres ajout du pilote, des transactions, du pool de connexions, des politiques
RLS et d'un coffre de secrets institutionnel.

La troisieme migration ajoute le cycle de vie des paquets d'audit signes, leur artefact,
leur rapport de verification et les informations de revocation.

La quatrieme migration normalise les identites IdP, roles, permissions globales et
habilitations documentaires par collection sans donner de lecture implicite aux
administrateurs plateforme.

La cinquieme migration ajoute les revisions optimistes des identites et les files de
double approbation des droits d'export de contenu et des roles privilegies, avec
separation obligatoire entre le demandeur et le decideur.
