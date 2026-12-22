"""Bounded file projections for agent tools. Never run or unpack project files on disk."""
import base64
import hashlib
import io
import os
import re
import selectors
import subprocess
import time
import xml.etree.ElementTree as ET
import zipfile
import zlib
from pathlib import Path

from . import annotations, project

PAGE = 3000
MAX_INPUT = 8_000_000
OFFICE = {".docx": r"word/document\.xml", ".pptx": r"ppt/slides/slide[0-9]+\.xml",
          ".xlsx": r"xl/worksheets/sheet[0-9]+\.xml", ".odt": r"content\.xml",
          ".ods": r"content\.xml", ".odp": r"content\.xml"}


def pdf_text(stream):
    """Use optional Poppler with descriptor input and bounded output, never a supplied path."""
    stream.seek(0)
    with subprocess.Popen(["pdftotext", "-q", "-enc", "UTF-8", "-", "-"],
                          stdin=stream, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        try:
            end = time.monotonic() + 4
            output = bytearray()
            with selectors.DefaultSelector() as selector:
                selector.register(proc.stdout, selectors.EVENT_READ)
                while time.monotonic() < end and selector.select(end - time.monotonic()):
                    chunk = os.read(proc.stdout.fileno(), 65536)
                    if not chunk:
                        if proc.wait(timeout=max(0, end - time.monotonic())) == 0:
                            return output.decode("utf-8").strip()
                        break
                    output.extend(chunk)
                    if len(output) > MAX_INPUT:
                        break
        finally:
            if proc.poll() is None:
                proc.kill()
    return ""


def office_text(data, suffix):
    """Read only document XML, ignoring macros, linked files and external relationships."""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        budget = MAX_INPUT

        def xml(name):
            nonlocal budget
            member = archive.getinfo(name)
            if member.file_size > budget or member.compress_type not in (0, 8):
                raise ValueError
            raw = archive.read(member)
            budget -= len(raw)
            if b"<!DOCTYPE" in raw or b"\x00" in raw:
                raise ValueError
            return ET.fromstring(raw)

        def content(node):
            return "".join(node.itertext()).strip()

        def part_number(name):
            number = re.search(r"\d+", name)
            return int(number[0]) if number else 0

        # A spreadsheet can reuse one very large shared string in thousands of cells.
        remaining = MAX_INPUT

        def bounded(value):
            nonlocal remaining
            remaining -= len(value) + 1
            if remaining < 0:
                raise ValueError
            return value

        names = [name for name in archive.namelist() if re.fullmatch(OFFICE[suffix], name)]
        if len(names) > 1024:
            raise ValueError
        shared = []
        if suffix == ".xlsx" and "xl/sharedStrings.xml" in archive.namelist():
            shared = [content(item) for item in xml("xl/sharedStrings.xml")]
        lines = []
        for name in sorted(names, key=part_number):
            root = xml(name)
            if suffix == ".xlsx":
                lines.append(bounded(name))
                for row in root.iterfind(".//{*}row"):
                    values = []
                    for cell in row.iterfind("{*}c"):
                        value = cell.findtext("{*}v", default="")
                        if cell.get("t") == "s":
                            value = shared[int(value)]
                        elif cell.get("t") == "inlineStr":
                            value = content(cell)
                        values.append(bounded(cell.get("r", "") + "=" + value))
                    if values:
                        lines.append("\t".join(values))
            else:
                if suffix == ".pptx":
                    lines.append(bounded(name))
                lines.extend(bounded(content(p)) for p in root.iterfind(".//{*}p"))
        return "\n".join(lines).strip()


def binary(data, offset, length, reason):
    project.check(offset <= length, "Byte offset is past the end of the file.")
    result = dict(encoding="base64", unit="bytes", offset=offset, length=length,
                  base64=base64.b64encode(data).decode("ascii"), reason=reason)
    if offset + len(data) < length:
        result["nextOffset"] = offset + len(data)
    return result


def large_page(stream, offset):
    """Keep offsets stable if an annotated file grew beyond Folio's export limit."""
    start = max(0, offset - MAX_INPUT)
    stream.seek(start)
    window = stream.read(offset - start + PAGE + 16)
    page = bytearray(window[offset-start:offset-start+PAGE])
    if b"<!-- folio:v1 " in window:
        for block in annotations.BLOCK.finditer(window + stream.read(MAX_INPUT)):
            left = max(0, start + block.start() - offset)
            right = min(PAGE, start + block.end() - offset)
            if left < right:
                page[left:right] = b" " * (right - left)
    return page


def read(root, path, offset):
    """Return a content identifier and either searchable text or a page of bytes."""
    suffix = Path(path).suffix.lower()
    with project.regular_file(root, path) as (stream, info):
        if info.st_size > MAX_INPUT:
            project.check(offset <= info.st_size, "Byte offset is past the end of the file.")
            return project.version(info), binary(large_page(stream, offset), offset, info.st_size,
                                                 "Large file. Read bounded byte ranges.")
        data = stream.read(MAX_INPUT + 1)
        project.check(len(data) <= MAX_INPUT, "File changed while opening. Try again.")
        if b"<!-- folio:v1 " in data:
            data = annotations.BLOCK.sub(b"", data)
        digest = hashlib.sha256(data).hexdigest()
        reason = "Binary format without a text preview."
        if data.startswith(b"%PDF-"):
            try:
                text = pdf_text(stream)
                if text:
                    return digest, text
            except (OSError, UnicodeError, subprocess.TimeoutExpired):
                pass
            reason = "No PDF text available. The file may be scanned or pdftotext unavailable."
        elif suffix in OFFICE and data.startswith(b"PK"):
            try:
                text = office_text(data, suffix)
                if text:
                    return digest, text
            except (ValueError, LookupError, OSError, RuntimeError, ET.ParseError,
                    zipfile.BadZipFile, zlib.error):
                pass
            reason = "Office text could not be extracted."
        else:
            try:
                encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
                text = data.decode(encoding)
                if not re.search(r"[\x00-\x08\x0e-\x1f]", text):
                    return digest, text.replace("\r\n", "\n").replace("\r", "\n")
            except UnicodeError:
                pass
        return digest, binary(data[offset:offset+PAGE], offset, len(data), reason)
