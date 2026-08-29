# Third-party OCR runtime

The optional managed OCR runtime is provisioned by `scripts/provision-ocr.ps1`.

- Tesseract OCR executable: release `5.5.3.20260724` downloaded from the Tesseract
  GitHub release and verified against its published SHA-256 before local installation;
  Apache License 2.0.
- Language models: `tesseract-ocr/tessdata_fast`, release `4.1.0`;
  Apache License 2.0.
- Managed languages: French (`fra`), Arabic (`ara`), English (`eng`) and orientation
  data (`osd`).

The provisioner records download sources and SHA-256 hashes in
`runtime/tesseract/dossier-ocr-manifest.json`. Runtime document processing performs no
download and makes no network request.
