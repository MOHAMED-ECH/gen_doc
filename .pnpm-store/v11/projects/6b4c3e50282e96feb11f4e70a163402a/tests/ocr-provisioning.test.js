import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = dirname(dirname(fileURLToPath(import.meta.url)));
const runtimeDir = join(appDir, "runtime", "tesseract");

test("managed OCR runtime matches its offline integrity manifest", async (context) => {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(runtimeDir, "dossier-ocr-manifest.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      context.skip("Managed OCR runtime is optional on this host.");
      return;
    }
    throw error;
  }

  assert.equal(manifest.schema_version, "1.0");
  assert.equal(await fileSha256(join(runtimeDir, "tesseract.exe")), manifest.runtime.executable_sha256);
  for (const language of ["fra", "ara", "eng", "osd"]) {
    const model = manifest.models.find((item) => item.language === language);
    assert.ok(model, `Missing manifest entry for ${language}`);
    assert.equal(await fileSha256(join(runtimeDir, "tessdata", `${language}.traineddata`)), model.sha256);
  }
});

async function fileSha256(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}
