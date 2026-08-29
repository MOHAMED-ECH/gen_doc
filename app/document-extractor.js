import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const appDir = fileURLToPath(new URL(".", import.meta.url));
const workerPath = join(appDir, "workers", "extractor.py");
const supportedStatuses = new Set(["succeeded", "partial", "needs_ocr", "unsupported", "failed"]);
let resolvedPython;
let capabilityCache;

export async function extractDocument({ path, name, mimeType }) {
  try {
    const result = await runWorker([
      "--input", path,
      "--name", name ?? "",
      "--mime", mimeType ?? "application/octet-stream"
    ]);
    return validateResult(result);
  } catch (error) {
    return failedResult(name, error);
  }
}

export async function getExtractionCapabilities({ refresh = false } = {}) {
  if (!refresh && capabilityCache) return structuredClone(capabilityCache);
  try {
    capabilityCache = await runWorker(["--capabilities"]);
  } catch (error) {
    capabilityCache = {
      status: "unavailable",
      offline: true,
      error: error.message,
      formats: {},
      ocr: { available: false, engine: null, languages: [] }
    };
  }
  return structuredClone(capabilityCache);
}

export async function refreshExtractionCapabilities() {
  capabilityCache = undefined;
  return getExtractionCapabilities({ refresh: true });
}

async function runWorker(args) {
  const python = await resolvePython();
  const { stdout } = await execFileAsync(python, [workerPath, ...args], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
    maxBuffer: 12 * 1024 * 1024
  });
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error("The local extraction worker returned invalid JSON.");
  }
}

async function resolvePython() {
  if (resolvedPython) return resolvedPython;
  const candidates = [
    process.env.DOSSIER_PYTHON,
    process.env.USERPROFILE
      ? join(process.env.USERPROFILE, ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies", "python", "python.exe")
      : null,
    process.platform === "win32" ? "python.exe" : "python3",
    "python"
  ].filter(Boolean);

  for (const candidate of [...new Set(candidates)]) {
    try {
      if (candidate.includes("\\") || candidate.includes("/")) await access(candidate);
      await execFileAsync(candidate, ["--version"], { timeout: 5000, windowsHide: true });
      resolvedPython = candidate;
      return candidate;
    } catch {
      // Try the next configured runtime.
    }
  }
  throw new Error("No compatible local Python runtime is available.");
}

function validateResult(result) {
  if (!result || result.schema_version !== "1.0" || !supportedStatuses.has(result.status)) {
    throw new Error("The extraction result does not match schema 1.0.");
  }
  result.text = String(result.text ?? "").slice(0, 250_000);
  result.segments = Array.isArray(result.segments) ? result.segments.slice(0, 5000) : [];
  result.figures = Array.isArray(result.figures) ? result.figures.slice(0, 1000) : [];
  result.stamps = Array.isArray(result.stamps) ? result.stamps.slice(0, 250) : [];
  result.warnings = Array.isArray(result.warnings) ? result.warnings.slice(0, 1000) : [];
  return result;
}

function failedResult(name, error) {
  return {
    schema_version: "1.0",
    status: "failed",
    format: "unknown",
    language: "und",
    pages: 0,
    text: "",
    segments: [],
    figures: [],
    stamps: [],
    warnings: [{
      code: "extractor_unavailable",
      message: `Extraction locale impossible pour ${name ?? "le fichier"}: ${error.message}`,
      page: null
    }],
    quality: {
      extraction_confidence: 0,
      text_coverage: 0,
      ocr_required: true,
      review_required: true
    },
    engine: { name: "dossier-local-extractor", version: "1.0", backend: "unavailable", offline: true },
    stats: { characters: 0, segments: 0, figures: 0, stamps: 0 }
  };
}
