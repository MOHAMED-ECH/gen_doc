import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractDocument } from "./document-extractor.js";

const appDir = fileURLToPath(new URL(".", import.meta.url));
const originalsDir = join(appDir, "data", "originals");
const maxFileBytes = 12 * 1024 * 1024;
const maxBatchBytes = 15 * 1024 * 1024;

export async function persistUploadedFiles(files) {
  await mkdir(originalsDir, { recursive: true });
  let batchBytes = 0;
  const persisted = [];

  for (const file of Array.isArray(files) ? files : []) {
    if (!file.content_base64) {
      persisted.push({
        name: file.name,
        size: Number(file.size ?? 0),
        mime_type: file.mime_type,
        last_modified: file.last_modified,
        source_hash: file.source_hash,
        object_key: file.object_key,
        extracted_text: file.extracted_text
      });
      continue;
    }

    const content = decodeBase64(file.content_base64);
    batchBytes += content.length;
    if (content.length > maxFileBytes || batchBytes > maxBatchBytes) {
      throw domainError(413, "upload_too_large", "Uploaded files exceed the 15 MB prototype batch limit.");
    }

    const digest = createHash("sha256").update(content).digest("hex");
    const extension = safeExtension(file.name);
    const objectKey = `originals/${digest}${extension}`;
    const objectPath = join(originalsDir, `${digest}${extension}`);
    try {
      await writeFile(objectPath, content, { flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const extractionResult = await extractDocument({
      path: objectPath,
      name: file.name,
      mimeType: file.mime_type
    });

    persisted.push({
      name: file.name,
      size: content.length,
      mime_type: file.mime_type,
      last_modified: file.last_modified,
      source_hash: `sha256:${digest}`,
      object_key: objectKey,
      extracted_text: extractionResult.text || extractPlainText(file, content),
      extraction_result: extractionResult
    });
  }
  return persisted;
}

function decodeBase64(value) {
  const normalized = String(value).replace(/\s+/g, "");
  if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    throw domainError(400, "invalid_file_encoding", "File content must be valid base64.");
  }
  return Buffer.from(normalized, "base64");
}

function safeExtension(name) {
  const extension = extname(String(name ?? "")).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(extension) ? extension : ".bin";
}

function extractPlainText(file, content) {
  const name = String(file.name ?? "").toLowerCase();
  const mime = String(file.mime_type ?? "").toLowerCase();
  const isText = mime.startsWith("text/") || /\.(txt|md|csv|json|html?)$/.test(name);
  if (!isText) return "";
  const text = content.toString("utf8").replace(/\u0000/g, "").slice(0, 250_000);
  if (/\.html?$/.test(name)) return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return text;
}

function domainError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}
