import { createHash, randomUUID } from "node:crypto";

export const BATCH_STEPS = [
  "received",
  "quarantined",
  "inventoried",
  "extracted",
  "quality_checked",
  "classified",
  "named",
  "segmented",
  "indexed",
  "evaluated",
  "ready"
];

export const DOCUMENT_TYPES = ["reglement", "procedure", "rapport", "contrat", "media", "autre"];

export function nowIso() {
  return new Date().toISOString();
}

export function makeId(prefix) {
  return `${prefix}_${randomUUID()}`;
}

export function sha256(input) {
  return `sha256:${createHash("sha256").update(input).digest("hex")}`;
}

export function normalizeText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function estimateQuality(file) {
  const name = file.name.toLowerCase();
  if (/\.(pdf|docx|md|txt|csv|json|html?)$/.test(name)) return 0.94;
  if (name.endsWith(".png") || name.endsWith(".jpg") || name.endsWith(".jpeg") || name.endsWith(".tiff")) return 0.82;
  if (name.endsWith(".mp3") || name.endsWith(".mp4") || name.endsWith(".wav")) return 0.78;
  return 0.7;
}

export function classifyFile(file) {
  const name = file.name.toLowerCase();
  if (name.includes("contrat")) return "contrat";
  if (name.includes("procedure") || name.includes("procédure")) return "procedure";
  if (name.includes("rapport")) return "rapport";
  if (name.includes("reglement") || name.includes("règlement")) return "reglement";
  if (/\.(mp3|mp4|wav|m4a|mov)$/.test(name)) return "media";
  return "autre";
}

export function buildCitation(document, page = 1, quote = "", provenance = null) {
  const mediaSegment = document.transcript?.[0] ?? null;
  const locator = provenance?.locator ?? (mediaSegment ? null : { type: "page", page });
  return {
    id: makeId("cit"),
    label: mediaSegment
      ? `${document.display_name}, 00:00:00-00:00:04`
      : `${document.display_name}, ${locatorLabel(locator, page)}`,
    document_id: document.id,
    document_version_id: document.version_id,
    page: mediaSegment ? null : provenance?.page ?? page,
    bbox: mediaSegment ? null : provenance?.bbox ?? null,
    locator,
    segment_id: provenance?.segment_id ?? null,
    extraction_method: mediaSegment ? "transcript" : provenance?.extraction_method ?? "unknown",
    confidence: mediaSegment ? mediaSegment.confidence : provenance?.confidence ?? null,
    timecode: mediaSegment ? { start_ms: mediaSegment.start_ms, end_ms: mediaSegment.end_ms } : null,
    quote: quote || mediaSegment?.text || "Passage indexe dans le prototype local."
  };
}

function locatorLabel(locator, fallbackPage) {
  if (locator?.type === "slide") return `diapositive ${locator.slide}`;
  if (locator?.type === "sheet_range") return `feuille ${locator.sheet}, cellules ${locator.range}`;
  if (locator?.type === "paragraph") return `paragraphe ${locator.paragraph}`;
  if (locator?.type === "table_row") return `tableau ${locator.table}, ligne ${locator.row}`;
  if (locator?.type === "text") return `ligne ${locator.line_start ?? 1}`;
  if (locator?.type === "page") return `p. ${locator.page ?? fallbackPage}`;
  return `p. ${fallbackPage}`;
}

export function problem(status, code, title, detail, correlationId) {
  return {
    type: `https://ia-documentaire.local/problems/${code}`,
    title,
    status,
    code,
    detail,
    correlation_id: correlationId
  };
}
