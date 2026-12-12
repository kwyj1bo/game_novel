"""Read and bound uploaded files in a subprocess that can be stopped."""

import json
import re
import subprocess
import sys
import unicodedata
from dataclasses import asdict
from pathlib import Path

from fastapi import HTTPException, UploadFile

IDENTIFIER = re.compile(r"[\w .'-]+", re.UNICODE)
ERRORS = {
    "type": (400, "Upload a valid PDF or UTF-8 text file"),
    "pages": (413, "The PDF has too many pages"),
    "chars": (413, "The book has too much text"),
    "chapters": (413, "The book has too many chapters"),
    "empty": (422, "No chapters found in the file"),
}


# The repository root: the helper runs `-m app.v4.ingest`, which must resolve
# whatever folder the server was started from.
ROOT = Path(__file__).resolve().parents[2]


def read_upload(file: UploadFile, settings):
    filename = unicodedata.normalize("NFC", file.filename or "")
    extension = Path(filename).suffix.lower()
    if len(filename) > 255 or filename.startswith(".") or not IDENTIFIER.fullmatch(filename):
        raise HTTPException(400, "Invalid filename")
    if extension not in (".txt", ".pdf"):
        raise HTTPException(400, ERRORS["type"][1])
    data = file.file.read(settings.upload_bytes + 1)
    if len(data) > settings.upload_bytes:
        raise HTTPException(413, "The upload is too large")
    args = [sys.executable, "-m", "app.v4.ingest", extension, str(settings.upload_pages),
            str(settings.upload_chars), str(settings.upload_chapters)]
    try:
        result = subprocess.run(
            args, input=data, capture_output=True, timeout=settings.upload_seconds, check=False,
            env={"PYTHONUTF8": "1"}, cwd=ROOT,
        )
        parsed = json.loads(result.stdout) if result.returncode == 0 else {"error": "type"}
    except subprocess.TimeoutExpired:
        raise HTTPException(408, "Book extraction timed out") from None
    except ValueError:
        raise HTTPException(400, ERRORS["type"][1]) from None
    if error := parsed.get("error"):
        raise HTTPException(*ERRORS[error])
    return filename, extension, data, parsed["chapters"]


def extract(data, extension, max_pages, max_chars, max_chapters):
    import filetype

    from pipeline.text import join_broken, paragraphs_from_text, split_chapters

    kind = filetype.guess(data)
    if extension == ".pdf":
        if not kind or kind.mime != "application/pdf" or not data.rstrip().endswith(b"%%EOF"):
            return {"error": "type"}
        try:
            pages = pdf_text(data, max_pages, max_chars)
        except InvalidUpload as error:
            return {"error": str(error)}
        paragraphs = join_broken([p for page in pages for p in paragraphs_from_text(page)])
    else:
        if kind:
            return {"error": "type"}
        try:
            text = data.decode("utf-8-sig")
        except UnicodeError:
            return {"error": "type"}
        if len(text) > max_chars:
            return {"error": "chars"}
        if any(unicodedata.category(char) == "Cc" and char not in "\n\r\t\f" for char in text):
            return {"error": "type"}
        paragraphs = paragraphs_from_text(text.replace("\r\n", "\n").replace("\r", "\n"))
    chapters = split_chapters(paragraphs)
    if not chapters:
        return {"error": "empty"}
    if len(chapters) > max_chapters:
        return {"error": "chapters"}
    return {"chapters": [asdict(chapter) for chapter in chapters]}


class InvalidUpload(Exception):
    pass


def pdf_text(data, max_pages, max_chars):
    import fitz

    pages, count = [], 0
    try:
        with fitz.open(stream=data, filetype="pdf") as doc:
            if doc.needs_pass or doc.is_repaired or not doc.page_count:
                raise InvalidUpload("type")
            if doc.page_count > max_pages:
                raise InvalidUpload("pages")
            for page in doc:
                text = "\n\n".join(block[4] for block in page.get_text("blocks", sort=True) if block[6] == 0)
                count += len(text)
                if count > max_chars:
                    raise InvalidUpload("chars")
                pages.append(text)
    except (RuntimeError, ValueError):
        raise InvalidUpload("type") from None
    return pages


if __name__ == "__main__":
    extension, *limits = sys.argv[1:]
    print(json.dumps(extract(sys.stdin.buffer.read(), extension, *map(int, limits)), ensure_ascii=True))
