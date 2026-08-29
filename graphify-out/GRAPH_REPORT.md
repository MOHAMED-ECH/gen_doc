# Graph Report - C:\Users\XPS\Desktop\workflow_ai_gen  (2026-08-28)

## Corpus Check
- Corpus is ~34,952 words - fits in a single context window. You may not need a graph.

## Summary
- 56 nodes · 80 edges · 5 communities
- Extraction: 100% EXTRACTED · 0% INFERRED · 0% AMBIGUOUS
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- Connecteurs reseau
- Paquets d'audit signes
- Administration gouvernee
- Medias horodates
- Cachets et tampons

## God Nodes (most connected - your core abstractions)
1. `FR-001-NET Connecteur réseau` - 8 edges
2. `FR-002-MEDIA Audio et vidéo` - 8 edges
3. `FR-003-SEAL Cachets et tampons` - 8 edges
4. `FR-011-AUDIT Paquet d'audit JSON/ZIP` - 8 edges
5. `FR-012 Administration complète` - 8 edges
6. `Matrice normative de traçabilité des exigences FR-*` - 6 edges
7. `BuildAuditPackageWorkflow` - 6 edges
8. `TranscribeMediaWorkflow` - 5 edges
9. `Processus de détection, reconnaissance et revue des cachets` - 5 edges
10. `ActivatePolicyWorkflow` - 5 edges

## Surprising Connections (you probably didn't know these)
- `Matrice normative de traçabilité des exigences FR-*` --references--> `FR-002-MEDIA Audio et vidéo`  [EXTRACTED]
  DOSSIER_IMPLEMENTATION_IA_DOCUMENTAIRE.md → DOSSIER_IMPLEMENTATION_IA_DOCUMENTAIRE.md  _Bridges community 0 → community 3_
- `Matrice normative de traçabilité des exigences FR-*` --references--> `FR-003-SEAL Cachets et tampons`  [EXTRACTED]
  DOSSIER_IMPLEMENTATION_IA_DOCUMENTAIRE.md → DOSSIER_IMPLEMENTATION_IA_DOCUMENTAIRE.md  _Bridges community 0 → community 4_
- `Matrice normative de traçabilité des exigences FR-*` --references--> `FR-011-AUDIT Paquet d'audit JSON/ZIP`  [EXTRACTED]
  DOSSIER_IMPLEMENTATION_IA_DOCUMENTAIRE.md → DOSSIER_IMPLEMENTATION_IA_DOCUMENTAIRE.md  _Bridges community 0 → community 1_
- `Matrice normative de traçabilité des exigences FR-*` --references--> `FR-012 Administration complète`  [EXTRACTED]
  DOSSIER_IMPLEMENTATION_IA_DOCUMENTAIRE.md → DOSSIER_IMPLEMENTATION_IA_DOCUMENTAIRE.md  _Bridges community 0 → community 2_

## Hyperedges (group relationships)
- **Traçabilité normative des cinq capacités ajoutées** — dossier_implementation_ia_documentaire_requirements_traceability_matrix, dossier_implementation_ia_documentaire_fr_001_net, dossier_implementation_ia_documentaire_fr_002_media, dossier_implementation_ia_documentaire_fr_003_seal, dossier_implementation_ia_documentaire_fr_011_audit, dossier_implementation_ia_documentaire_fr_012_administration [EXTRACTED 1.00]
- **Flux du paquet d'audit signé et vérifiable** — dossier_implementation_ia_documentaire_fr_011_audit, dossier_implementation_ia_documentaire_build_audit_package_workflow, dossier_implementation_ia_documentaire_audit_package_data_model, dossier_implementation_ia_documentaire_canonical_signed_audit_zip, dossier_implementation_ia_documentaire_audit_signature_stack, dossier_implementation_ia_documentaire_audit_package_verification_suite, dossier_implementation_ia_documentaire_audit_package_acceptance_criteria [EXTRACTED 1.00]
- **Flux de preuve média horodatée** — dossier_implementation_ia_documentaire_fr_002_media, dossier_implementation_ia_documentaire_transcribe_media_workflow, dossier_implementation_ia_documentaire_media_transcript_data_model, dossier_implementation_ia_documentaire_timecoded_media_citation, dossier_implementation_ia_documentaire_media_transcript_api, dossier_implementation_ia_documentaire_media_verification_suite, dossier_implementation_ia_documentaire_media_acceptance_criteria [EXTRACTED 1.00]

## Communities (5 total, 0 thin omitted)

### Community 0 - "Connecteurs reseau"
Cohesion: 0.24
Nodes (12): Contrôle anti-exigence orpheline, Critères d'acceptation des connecteurs réseau, UX d'administration des connecteurs réseau, API de gestion, test et synchronisation des connecteurs, Données source_connector, connector_secret_ref, sync_run et cursor, Tests des connecteurs réseau et de rotation des secrets, FR-001-NET Connecteur réseau, Connecteurs watched_folder, SMB, SFTP et WebDAV (+4 more)

### Community 1 - "Paquets d'audit signes"
Cohesion: 0.24
Nodes (12): UX de demande, suivi, vérification et téléchargement des paquets d'audit, Critères d'acceptation du paquet d'audit, API de création, manifeste, téléchargement, vérification et révocation des paquets, Autorisation élémentaire et minimisation du paquet d'audit, Données audit_package_request et audit_package, Cycle REQUESTED à AVAILABLE avec révocation et expiration, Tests cryptographiques, canoniques et ACL du paquet d'audit, RFC 8785, SHA-256 et signature KMS/HSM (+4 more)

### Community 2 - "Administration gouvernee"
Cohesion: 0.27
Nodes (11): ActivatePolicyWorkflow, Critères d'acceptation de l'administration, API d'administration des identités, collections, politiques et rétention, Écran d'administration gouvernée, Tests de permissions, approbation, rétention, rollback et propagation ACL, Explication de la politique effective plateforme-tenant-collection, FR-012 Administration complète, Cycle brouillon, revue, approbation et activation (+3 more)

### Community 3 - "Medias horodates"
Cohesion: 0.27
Nodes (11): Diarisation anonyme pyannote.audio, FR-002-MEDIA Audio et vidéo, Critères d'acceptation audio et vidéo, FFmpeg, ffprobe, VAD et Whisper/faster-whisper, UX lecteur média au timecode avec transcript surligné, API media-streams, transcript et transcript revisions, Données media_stream, transcription_run et transcript_segment, Tests médias VAD, ASR, diarisation et timecodes (+3 more)

### Community 4 - "Cachets et tampons"
Cohesion: 0.31
Nodes (10): FR-003-SEAL Cachets et tampons, Détection de cachet non probante d'authenticité, PaddleOCR Seal Detection et Seal Recognition, Phase 2 Détection et revue des cachets, Critères d'acceptation cachets et tampons, Processus de détection, reconnaissance et revue des cachets, Données stamp_region et stamp_observation, API stamps et revue humaine des cachets (+2 more)

## Knowledge Gaps
- **12 isolated node(s):** `Phase 5 Visuels, audio, vidéo et multimodal`, `FFmpeg, ffprobe, VAD et Whisper/faster-whisper`, `Diarisation anonyme pyannote.audio`, `Phase 2 Détection et revue des cachets`, `PaddleOCR Seal Detection et Seal Recognition` (+7 more)
  These have ≤1 connection - possible missing edges or undocumented components.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `Matrice normative de traçabilité des exigences FR-*` connect `Connecteurs reseau` to `Paquets d'audit signes`, `Administration gouvernee`, `Medias horodates`, `Cachets et tampons`?**
  _High betweenness centrality (0.821) - this node is a cross-community bridge._
- **Why does `FR-011-AUDIT Paquet d'audit JSON/ZIP` connect `Paquets d'audit signes` to `Connecteurs reseau`?**
  _High betweenness centrality (0.346) - this node is a cross-community bridge._
- **Why does `FR-012 Administration complète` connect `Administration gouvernee` to `Connecteurs reseau`?**
  _High betweenness centrality (0.321) - this node is a cross-community bridge._
- **What connects `Phase 5 Visuels, audio, vidéo et multimodal`, `FFmpeg, ffprobe, VAD et Whisper/faster-whisper`, `Diarisation anonyme pyannote.audio` to the rest of the system?**
  _12 weakly-connected nodes found - possible documentation gaps or missing edges._