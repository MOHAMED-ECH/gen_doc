import argparse
import csv
import importlib.util
import json
import re
import shutil
import subprocess
import sys
import tempfile
from collections import defaultdict
from pathlib import Path

MAX_TEXT = 250_000
MAX_SEGMENTS = 5_000
STAMP_TERMS = re.compile(r"\b(cachet|tampon|sceau|seal)\b", re.IGNORECASE)
APP_ROOT = Path(__file__).resolve().parents[1]
REQUIRED_OCR_LANGUAGES = ("fra", "ara", "eng")


def capabilities():
    return {
        "status": "ready",
        "offline": True,
        "worker_version": "1.0",
        "formats": {
            "pdf": module_available("pdfplumber"),
            "docx": module_available("docx"),
            "xlsx": module_available("openpyxl"),
            "pptx": module_available("pptx"),
            "images": module_available("PIL"),
            "text": True,
        },
        "pdf_renderer": {
            "available": bool(shutil.which("pdftoppm")),
            "engine": "poppler" if shutil.which("pdftoppm") else None,
        },
        "ocr": ocr_capabilities(),
    }


def ocr_capabilities():
    runtime = find_tesseract_runtime()
    executable = runtime["executable"]
    if not executable:
        return {
            "available": False, "multilingual_ready": False, "engine": None,
            "version": None, "languages": [], "required_languages": list(REQUIRED_OCR_LANGUAGES),
            "missing_languages": list(REQUIRED_OCR_LANGUAGES), "distribution": None,
            "reason": "tesseract_not_installed",
        }
    try:
        command = [executable]
        if runtime["tessdata_dir"]:
            command.extend(["--tessdata-dir", str(runtime["tessdata_dir"])])
        command.append("--list-langs")
        completed = subprocess.run(
            command, capture_output=True, text=True, timeout=10, check=True,
            env=tesseract_environment()
        )
        languages = [line.strip() for line in completed.stdout.splitlines()[1:] if line.strip()]
        version_result = subprocess.run(
            [executable, "--version"], capture_output=True, text=True, timeout=10, check=True,
            env=tesseract_environment()
        )
        version = version_result.stdout.splitlines()[0].replace("tesseract", "").strip()
    except Exception as error:
        languages = []
        version = None
        runtime["error"] = str(error)
    missing = [language for language in REQUIRED_OCR_LANGUAGES if language not in languages]
    available = bool(languages)
    reason = None
    if not available:
        reason = "tessdata_unavailable"
    elif missing:
        reason = "required_languages_missing"
    return {
        "available": available,
        "multilingual_ready": available and not missing,
        "engine": "tesseract" if available else None,
        "version": version,
        "languages": languages,
        "required_languages": list(REQUIRED_OCR_LANGUAGES),
        "missing_languages": missing,
        "distribution": runtime["distribution"],
        "reason": reason,
        "error": runtime.get("error"),
    }


def find_tesseract_runtime():
    managed_executable = APP_ROOT / "runtime" / "tesseract" / "tesseract.exe"
    candidates = [
        (Path(value), "configured") for value in [os_value("DOSSIER_TESSERACT")] if value
    ]
    candidates.extend([
        (managed_executable, "managed"),
        (Path("C:/Program Files/Tesseract-OCR/tesseract.exe"), "system"),
        (Path("C:/Program Files (x86)/Tesseract-OCR/tesseract.exe"), "system"),
    ])
    discovered = shutil.which("tesseract")
    if discovered:
        candidates.append((Path(discovered), "system_path"))

    executable = None
    distribution = None
    for candidate, candidate_distribution in candidates:
        if candidate.is_file():
            executable = candidate
            distribution = candidate_distribution
            break
    if not executable:
        return {"executable": None, "tessdata_dir": None, "distribution": None}

    configured_tessdata = os_value("DOSSIER_TESSDATA")
    tessdata_candidates = [Path(configured_tessdata)] if configured_tessdata else []
    tessdata_candidates.extend([
        APP_ROOT / "runtime" / "tesseract" / "tessdata",
        executable.parent / "tessdata",
    ])
    tessdata_dir = next((candidate for candidate in tessdata_candidates if candidate.is_dir()), None)
    return {"executable": str(executable), "tessdata_dir": tessdata_dir, "distribution": distribution}


def tesseract_environment():
    import os
    environment = os.environ.copy()
    environment.setdefault("OMP_THREAD_LIMIT", "1")
    return environment


def os_value(name):
    import os
    value = os.environ.get(name)
    return value.strip() if value and value.strip() else None


def extract(path, name, mime_type):
    suffix = Path(name or path.name).suffix.lower()
    try:
        if suffix == ".pdf" or mime_type == "application/pdf":
            result = extract_pdf(path)
        elif suffix == ".docx":
            result = extract_docx(path)
        elif suffix in {".xlsx", ".xlsm"}:
            result = extract_xlsx(path)
        elif suffix == ".pptx":
            result = extract_pptx(path)
        elif suffix in {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"} or mime_type.startswith("image/"):
            result = extract_image(path)
        elif suffix in {".txt", ".md", ".csv", ".json", ".html", ".htm"} or mime_type.startswith("text/"):
            result = extract_text(path, suffix)
        else:
            result = empty_result("unsupported", suffix.lstrip(".") or "unknown", "unsupported_format", "Format non pris en charge par le worker local.")
    except Exception as error:
        result = empty_result("failed", suffix.lstrip(".") or "unknown", "extraction_failed", str(error))
    return finalize(result)


def extract_pdf(path):
    import pdfplumber

    result = base_result("pdf", "pdfplumber")
    blank_pages = []
    with pdfplumber.open(path) as document:
        result["pages"] = len(document.pages)
        for page_number, page in enumerate(document.pages, 1):
            width = float(page.width or 1)
            height = float(page.height or 1)
            words = page.extract_words(x_tolerance=2, y_tolerance=3, keep_blank_chars=False, use_text_flow=True) or []
            page_segments = lines_from_words(words, page_number, width, height, "native_pdf_text")
            if not page_segments:
                page_segments = ocr_pdf_page(path, page_number)
            if not page_segments:
                blank_pages.append(page_number)
                result["warnings"].append({
                    "code": "ocr_required",
                    "message": "Page sans texte natif; un moteur OCR local est requis.",
                    "page": page_number,
                })
            result["segments"].extend(page_segments)
            for segment in page_segments:
                add_stamp_candidate(result, segment)

            for index, image in enumerate(page.images or [], 1):
                bbox = normalize_pdf_bbox(image, width, height)
                result["figures"].append({
                    "id": f"fig-p{page_number}-{index}",
                    "kind": "embedded_image",
                    "page": page_number,
                    "bbox": bbox,
                    "locator": {"type": "page", "page": page_number},
                    "caption": None,
                    "review_status": "detected",
                })

    if blank_pages and len(blank_pages) == result["pages"]:
        result["status"] = "needs_ocr"
    elif blank_pages:
        result["status"] = "partial"
    else:
        result["status"] = "succeeded"
    ocr_used = any(segment.get("source") == "tesseract_ocr" for segment in result["segments"])
    result["quality"]["ocr_used"] = ocr_used
    result["quality"]["ocr_required"] = bool(blank_pages)
    if ocr_used:
        result["engine"]["backend"] = "pdfplumber+tesseract"
    return result


def extract_docx(path):
    from docx import Document

    document = Document(path)
    result = base_result("docx", "python-docx")
    result["pages"] = 1
    for index, paragraph in enumerate(document.paragraphs, 1):
        text = clean_text(paragraph.text)
        if not text:
            continue
        segment = make_segment(
            f"paragraph-{index}", text, None, None,
            {"type": "paragraph", "paragraph": index}, "native_docx_text", 0.99
        )
        result["segments"].append(segment)
        add_stamp_candidate(result, segment)

    for table_number, table in enumerate(document.tables, 1):
        for row_number, row in enumerate(table.rows, 1):
            cells = [clean_text(cell.text) for cell in row.cells]
            text = " | ".join(value for value in cells if value)
            if not text:
                continue
            segment = make_segment(
                f"table-{table_number}-row-{row_number}", text, None, None,
                {"type": "table_row", "table": table_number, "row": row_number}, "native_docx_table", 0.99
            )
            result["segments"].append(segment)
            add_stamp_candidate(result, segment)

    for index in range(len(document.inline_shapes)):
        result["figures"].append({
            "id": f"fig-inline-{index + 1}", "kind": "inline_image", "page": None,
            "bbox": None, "locator": {"type": "inline_shape", "index": index + 1},
            "caption": None, "review_status": "detected",
        })
    result["status"] = "succeeded" if result["segments"] else "partial"
    if not result["segments"]:
        result["warnings"].append({"code": "no_text", "message": "Aucun texte Word exploitable.", "page": None})
    return result


def extract_xlsx(path):
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter

    workbook = load_workbook(path, read_only=True, data_only=True)
    result = base_result("xlsx", "openpyxl")
    result["pages"] = len(workbook.sheetnames)
    for sheet in workbook.worksheets:
        for row_number, row in enumerate(sheet.iter_rows(values_only=True), 1):
            values = [clean_text(value) for value in row]
            non_empty = [(index + 1, value) for index, value in enumerate(values) if value]
            if not non_empty:
                continue
            start_column = get_column_letter(non_empty[0][0])
            end_column = get_column_letter(non_empty[-1][0])
            cell_range = f"{start_column}{row_number}:{end_column}{row_number}"
            text = " | ".join(value for _, value in non_empty)
            segment = make_segment(
                f"sheet-{sheet.title}-row-{row_number}", text, None, None,
                {"type": "sheet_range", "sheet": sheet.title, "range": cell_range}, "native_xlsx_cells", 0.99
            )
            result["segments"].append(segment)
            add_stamp_candidate(result, segment)
    workbook.close()
    result["status"] = "succeeded" if result["segments"] else "partial"
    return result


def extract_pptx(path):
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    presentation = Presentation(path)
    result = base_result("pptx", "python-pptx")
    result["pages"] = len(presentation.slides)
    width = float(presentation.slide_width or 1)
    height = float(presentation.slide_height or 1)
    for slide_number, slide in enumerate(presentation.slides, 1):
        for shape_number, shape in enumerate(slide.shapes, 1):
            bbox = {
                "x0": round(max(0, shape.left / width), 6),
                "y0": round(max(0, shape.top / height), 6),
                "x1": round(min(1, (shape.left + shape.width) / width), 6),
                "y1": round(min(1, (shape.top + shape.height) / height), 6),
            }
            if getattr(shape, "has_text_frame", False):
                text = clean_text(shape.text)
                if text:
                    segment = make_segment(
                        f"slide-{slide_number}-shape-{shape_number}", text, slide_number, bbox,
                        {"type": "slide", "slide": slide_number, "shape": shape_number}, "native_pptx_text", 0.99
                    )
                    result["segments"].append(segment)
                    add_stamp_candidate(result, segment)
            if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
                result["figures"].append({
                    "id": f"fig-slide-{slide_number}-{shape_number}", "kind": "slide_image", "page": slide_number,
                    "bbox": bbox, "locator": {"type": "slide", "slide": slide_number, "shape": shape_number},
                    "caption": None, "review_status": "detected",
                })
    result["status"] = "succeeded" if result["segments"] else "partial"
    return result


def extract_image(path):
    from PIL import Image

    with Image.open(path) as image:
        width, height = image.size
    result = base_result("image", "pillow")
    result["pages"] = 1
    result["figures"].append({
        "id": "fig-image-1", "kind": "source_image", "page": 1,
        "bbox": {"x0": 0, "y0": 0, "x1": 1, "y1": 1},
        "locator": {"type": "page", "page": 1}, "caption": None, "review_status": "detected",
        "pixel_width": width, "pixel_height": height,
    })
    segments = ocr_image(path, 1)
    result["segments"].extend(segments)
    for segment in segments:
        add_stamp_candidate(result, segment)
    if segments:
        result["status"] = "succeeded"
        result["engine"]["backend"] = "tesseract"
        result["quality"]["ocr_used"] = True
    else:
        result["status"] = "needs_ocr"
        result["quality"]["ocr_required"] = True
        result["warnings"].append({
            "code": "ocr_engine_unavailable",
            "message": "Image inventoriee, mais aucun moteur OCR local compatible n'est disponible.",
            "page": 1,
        })
    return result


def extract_text(path, suffix):
    raw = path.read_bytes()
    text = raw.decode("utf-8", errors="replace").replace("\x00", "")
    if suffix in {".html", ".htm"}:
        text = re.sub(r"<[^>]+>", " ", text)
    text = clean_text(text)[:MAX_TEXT]
    result = base_result(suffix.lstrip(".") or "text", "python-text")
    result["pages"] = 1
    if text:
        result["segments"].append(make_segment(
            "text-1", text, 1, None, {"type": "text", "line_start": 1}, "native_text", 0.99
        ))
        result["status"] = "succeeded"
    else:
        result["status"] = "partial"
    return result


def ocr_pdf_page(pdf_path, page_number):
    renderer = shutil.which("pdftoppm")
    if not renderer or not ocr_capabilities()["available"]:
        return []
    with tempfile.TemporaryDirectory(prefix="dossier-ocr-") as temporary_directory:
        prefix = Path(temporary_directory) / "page"
        command = [
            renderer, "-f", str(page_number), "-l", str(page_number), "-r", "220",
            "-png", "-singlefile", str(pdf_path), str(prefix),
        ]
        subprocess.run(command, capture_output=True, timeout=45, check=True)
        image_path = prefix.with_suffix(".png")
        return ocr_image(image_path, page_number)


def ocr_image(path, page_number):
    ocr = ocr_capabilities()
    if not ocr["available"]:
        return []
    runtime = find_tesseract_runtime()
    from PIL import Image

    selected_languages = [language for language in REQUIRED_OCR_LANGUAGES if language in ocr["languages"]]
    if not selected_languages and ocr["languages"]:
        selected_languages = [ocr["languages"][0]]
    language_args = ["-l", "+".join(selected_languages)] if selected_languages else []
    command = [runtime["executable"], str(path), "stdout"]
    if runtime["tessdata_dir"]:
        command.extend(["--tessdata-dir", str(runtime["tessdata_dir"])])
    command.extend(["--oem", "1", *language_args, "tsv"])
    completed = subprocess.run(
        command, capture_output=True, text=True, timeout=45, check=True,
        encoding="utf-8", errors="replace", env=tesseract_environment()
    )
    with Image.open(path) as image:
        width, height = image.size
    groups = defaultdict(list)
    reader = csv.DictReader(completed.stdout.splitlines(), delimiter="\t")
    for row in reader:
        text = clean_text(row.get("text"))
        try:
            confidence = float(row.get("conf", -1))
        except ValueError:
            confidence = -1
        if not text or confidence < 0:
            continue
        key = (row.get("block_num"), row.get("par_num"), row.get("line_num"))
        groups[key].append((row, text, confidence))

    segments = []
    for index, words in enumerate(groups.values(), 1):
        text = " ".join(word[1] for word in words)
        left = min(int(word[0]["left"]) for word in words)
        top = min(int(word[0]["top"]) for word in words)
        right = max(int(word[0]["left"]) + int(word[0]["width"]) for word in words)
        bottom = max(int(word[0]["top"]) + int(word[0]["height"]) for word in words)
        confidence = sum(word[2] for word in words) / len(words) / 100
        bbox = {
            "x0": round(left / max(width, 1), 6), "y0": round(top / max(height, 1), 6),
            "x1": round(right / max(width, 1), 6), "y1": round(bottom / max(height, 1), 6),
        }
        segments.append(make_segment(
            f"ocr-p{page_number}-l{index}", text, page_number, bbox,
            {"type": "page", "page": page_number}, "tesseract_ocr", round(confidence, 4)
        ))
    return segments


def lines_from_words(words, page_number, width, height, source):
    if not words:
        return []
    lines = []
    for word in sorted(words, key=lambda item: (round(float(item.get("top", 0)) / 3), float(item.get("x0", 0)))):
        top = float(word.get("top", 0))
        if not lines or abs(lines[-1]["top"] - top) > 3:
            lines.append({"top": top, "words": []})
        lines[-1]["words"].append(word)

    segments = []
    for index, line in enumerate(lines, 1):
        line_words = sorted(line["words"], key=lambda item: float(item.get("x0", 0)))
        text = clean_text(" ".join(str(word.get("text", "")) for word in line_words))
        if not text:
            continue
        x0 = min(float(word.get("x0", 0)) for word in line_words)
        x1 = max(float(word.get("x1", width)) for word in line_words)
        y0 = min(float(word.get("top", 0)) for word in line_words)
        y1 = max(float(word.get("bottom", height)) for word in line_words)
        bbox = {
            "x0": round(max(0, x0 / width), 6), "y0": round(max(0, y0 / height), 6),
            "x1": round(min(1, x1 / width), 6), "y1": round(min(1, y1 / height), 6),
        }
        segments.append(make_segment(
            f"pdf-p{page_number}-l{index}", text, page_number, bbox,
            {"type": "page", "page": page_number, "line": index}, source, 0.99
        ))
    return segments


def normalize_pdf_bbox(item, width, height):
    x0 = float(item.get("x0", 0) or 0)
    x1 = float(item.get("x1", width) or width)
    if item.get("top") is not None and item.get("bottom") is not None:
        top = float(item["top"])
        bottom = float(item["bottom"])
    else:
        top = height - float(item.get("y1", height) or height)
        bottom = height - float(item.get("y0", 0) or 0)
    return {
        "x0": round(max(0, x0 / width), 6), "y0": round(max(0, top / height), 6),
        "x1": round(min(1, x1 / width), 6), "y1": round(min(1, bottom / height), 6),
    }


def add_stamp_candidate(result, segment):
    if not STAMP_TERMS.search(segment["text"]):
        return
    result["stamps"].append({
        "id": f"stamp-{len(result['stamps']) + 1}",
        "page": segment.get("page"),
        "text": segment["text"][:240],
        "confidence": 0.72,
        "bbox": segment.get("bbox"),
        "locator": segment.get("locator"),
        "detection_method": "keyword_candidate",
        "review_status": "needs_review",
    })


def make_segment(identifier, text, page, bbox, locator, source, confidence):
    return {
        "id": identifier,
        "kind": "text",
        "text": clean_text(text),
        "page": page,
        "bbox": bbox,
        "locator": locator,
        "source": source,
        "confidence": confidence,
    }


def base_result(format_name, backend):
    return {
        "schema_version": "1.0",
        "status": "succeeded",
        "format": format_name,
        "language": "und",
        "pages": 0,
        "text": "",
        "segments": [],
        "figures": [],
        "stamps": [],
        "warnings": [],
        "quality": {"extraction_confidence": 0, "text_coverage": 0, "ocr_required": False, "ocr_used": False, "review_required": False},
        "engine": {"name": "dossier-local-extractor", "version": "1.0", "backend": backend, "offline": True},
        "stats": {},
    }


def empty_result(status, format_name, code, message):
    result = base_result(format_name, "unsupported")
    result["status"] = status
    result["warnings"].append({"code": code, "message": message, "page": None})
    return result


def finalize(result):
    result["segments"] = result["segments"][:MAX_SEGMENTS]
    result["text"] = "\n".join(segment["text"] for segment in result["segments"] if segment.get("text"))[:MAX_TEXT]
    result["language"] = detect_language(result["text"])
    confidences = [float(segment.get("confidence", 0)) for segment in result["segments"]]
    confidence = sum(confidences) / len(confidences) if confidences else 0
    pages = max(int(result.get("pages", 0)), 1)
    covered_pages = len({segment.get("page") for segment in result["segments"] if segment.get("page") is not None})
    if result["format"] in {"docx", "xlsx"} and result["segments"]:
        covered_pages = pages
    coverage = min(1, covered_pages / pages) if pages else 0
    result["quality"].update({
        "extraction_confidence": round(confidence, 4),
        "text_coverage": round(coverage, 4),
        "review_required": result["status"] != "succeeded" or confidence < 0.8,
    })
    result["stats"] = {
        "characters": len(result["text"]),
        "segments": len(result["segments"]),
        "figures": len(result["figures"]),
        "stamps": len(result["stamps"]),
    }
    return result


def detect_language(text):
    sample = text[:20_000]
    arabic = len(re.findall(r"[\u0600-\u06ff]", sample))
    latin = len(re.findall(r"[A-Za-zÀ-ÿ]", sample))
    if arabic > max(8, latin * 0.2):
        return "ar"
    lowered = f" {sample.lower()} "
    french_markers = sum(lowered.count(marker) for marker in (" le ", " la ", " les ", " des ", " une ", " de ", " du ", " pour ", " est ", " approuve ", " montant ", " dirhams ", "é", "à", "ç"))
    english_markers = sum(lowered.count(marker) for marker in (" the ", " and ", " with ", " from ", " approved ", " maintenance "))
    if french_markers > 0 and english_markers > 0:
        return "mul"
    if french_markers > english_markers and french_markers > 0:
        return "fr"
    if english_markers > 0:
        return "en"
    return "und"


def clean_text(value):
    return re.sub(r"\s+", " ", str(value or "")).strip()


def module_available(name):
    return importlib.util.find_spec(name) is not None


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--capabilities", action="store_true")
    parser.add_argument("--input")
    parser.add_argument("--name", default="")
    parser.add_argument("--mime", default="application/octet-stream")
    arguments = parser.parse_args()
    if arguments.capabilities:
        payload = capabilities()
    elif arguments.input:
        payload = extract(Path(arguments.input), arguments.name, arguments.mime)
    else:
        parser.error("--input or --capabilities is required")
    json.dump(payload, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
