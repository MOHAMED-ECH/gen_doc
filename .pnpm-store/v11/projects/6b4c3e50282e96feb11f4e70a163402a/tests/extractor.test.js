import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "file:///C:/Users/XPS/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs";
import { extractDocument, getExtractionCapabilities } from "../document-extractor.js";

const execFileAsync = promisify(execFile);
const testDir = dirname(fileURLToPath(import.meta.url));
const python = join(process.env.USERPROFILE, ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies", "python", "python.exe");
let fixtureRoot;

test.before(async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), "dossier-extractor-"));
  await execFileAsync(python, [join(testDir, "build-extraction-fixtures.py"), fixtureRoot], {
    timeout: 30_000,
    windowsHide: true
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 420 }, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><style>html,body{margin:0;width:1600px;height:420px;background:#fff}body{display:flex;align-items:center;padding:0 100px;box-sizing:border-box;font:64px Arial,sans-serif;color:#000}</style><body>ميزانية الصيانة المعتمدة لسنة 2028</body></html>`);
    await page.screenshot({ path: join(fixtureRoot, "scan-arabic.png") });
  } finally {
    await browser.close();
  }
});

test.after(async () => {
  const resolvedRoot = resolve(fixtureRoot);
  const resolvedTemp = resolve(tmpdir());
  assert.ok(resolvedRoot.startsWith(`${resolvedTemp}\\`) || resolvedRoot.startsWith(`${resolvedTemp}/`));
  await rm(resolvedRoot, { recursive: true, force: true });
});

test("local extraction capabilities report every available backend honestly", async () => {
  const capabilities = await getExtractionCapabilities({ refresh: true });
  assert.equal(capabilities.offline, true);
  assert.equal(capabilities.formats.pdf, true);
  assert.equal(capabilities.formats.docx, true);
  assert.equal(capabilities.formats.xlsx, true);
  assert.equal(capabilities.formats.pptx, true);
  assert.equal(typeof capabilities.ocr.available, "boolean");
});

test("PDF extraction returns pages, geometric text provenance, figures and stamp candidates", async () => {
  const result = await extractDocument({
    path: join(fixtureRoot, "rapport-budget.pdf"),
    name: "rapport-budget.pdf",
    mimeType: "application/pdf"
  });

  assert.equal(result.status, "succeeded");
  assert.equal(result.pages, 2);
  assert.match(result.text, /515000 dirhams/);
  assert.ok(result.segments.some((segment) => segment.page === 1 && validBbox(segment.bbox)));
  assert.ok(result.figures.some((figure) => figure.page === 1 && validBbox(figure.bbox)));
  assert.equal(result.stamps.length, 1);
  assert.ok(result.stamps.some((stamp) => stamp.page === 2 && stamp.review_status === "needs_review"));
});

test("DOCX extraction retains paragraph and embedded-image provenance", async () => {
  const result = await extractDocument({
    path: join(fixtureRoot, "procedure-budget.docx"),
    name: "procedure-budget.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  });

  assert.equal(result.status, "succeeded");
  assert.match(result.text, /515000 dirhams/);
  assert.ok(result.segments.some((segment) => segment.locator.type === "paragraph"));
  assert.equal(result.figures[0].locator.type, "inline_shape");
});

test("XLSX and PPTX extraction retain sheet, slide and shape locations", async () => {
  const spreadsheet = await extractDocument({
    path: join(fixtureRoot, "budget.xlsx"), name: "budget.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  });
  const presentation = await extractDocument({
    path: join(fixtureRoot, "budget.pptx"), name: "budget.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  });

  assert.ok(spreadsheet.segments.some((segment) => segment.locator.sheet === "Budget" && segment.locator.range === "A2:C2"));
  assert.ok(presentation.segments.some((segment) => segment.locator.slide === 1 && validBbox(segment.bbox)));
  assert.ok(presentation.figures.some((figure) => figure.locator.slide === 1));
});

test("image OCR returns real text, confidence and geometric provenance when the engine is available", async () => {
  const capabilities = await getExtractionCapabilities();
  const result = await extractDocument({
    path: join(fixtureRoot, "scan-budget.png"), name: "scan-budget.png", mimeType: "image/png"
  });

  if (capabilities.ocr.available) {
    assert.equal(result.status, "succeeded");
    assert.ok(result.segments.length > 0);
    assert.match(result.text, /515000/);
    assert.ok(result.segments.every((segment) => segment.source === "tesseract_ocr" && validBbox(segment.bbox)));
    assert.equal(result.quality.ocr_used, true);
    assert.ok(result.quality.extraction_confidence >= 0.9);
    assert.equal(result.engine.backend, "tesseract");
    assert.equal(result.language, "mul");
  } else {
    assert.equal(result.status, "needs_ocr");
    assert.equal(result.quality.review_required, true);
    assert.ok(result.warnings.some((warning) => warning.code === "ocr_engine_unavailable"));
  }
  assert.equal(result.figures[0].pixel_width, 1600);
});

test("scanned PDFs use rendered-page OCR instead of pretending native text exists", async () => {
  const capabilities = await getExtractionCapabilities();
  if (!capabilities.ocr.available) return;
  const result = await extractDocument({
    path: join(fixtureRoot, "scan-budget.pdf"), name: "scan-budget.pdf", mimeType: "application/pdf"
  });

  assert.equal(result.status, "succeeded");
  assert.match(result.text, /515000/);
  assert.equal(result.quality.ocr_used, true);
  assert.equal(result.engine.backend, "pdfplumber+tesseract");
  assert.ok(result.segments.some((segment) => segment.page === 1 && segment.source === "tesseract_ocr" && validBbox(segment.bbox)));
});

test("Arabic OCR uses the managed Arabic model", async () => {
  const capabilities = await getExtractionCapabilities();
  if (!capabilities.ocr.languages.includes("ara")) return;
  const result = await extractDocument({
    path: join(fixtureRoot, "scan-arabic.png"), name: "scan-arabic.png", mimeType: "image/png"
  });

  assert.equal(result.status, "succeeded");
  assert.match(result.text, /ميزانية الصيانة/);
  assert.ok(result.quality.extraction_confidence >= 0.9);
  assert.equal(result.language, "ar");
});

function validBbox(bbox) {
  return bbox && bbox.x0 >= 0 && bbox.y0 >= 0 && bbox.x1 <= 1 && bbox.y1 <= 1 && bbox.x1 > bbox.x0 && bbox.y1 > bbox.y0;
}
