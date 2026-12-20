"""Pictures are ordinary project files. Serve only validated images as data URLs."""
import base64
import re
import xml.etree.ElementTree as ET
from pathlib import Path

from . import project
from .project import check

FORMATS = {".png": ("png", b"\x89PNG\r\n\x1a\n"), ".jpg": ("jpeg", b"\xff\xd8\xff"),
           ".jpeg": ("jpeg", b"\xff\xd8\xff"), ".gif": ("gif", b"GIF8"),
           ".webp": ("webp", b"RIFF"), ".svg": ("svg+xml", b"")}
RASTER = {suffix: value for suffix, value in FORMATS.items() if suffix != ".svg"}
SVG = "{http://www.w3.org/2000/svg}"


def validate(path, data):
    suffix = Path(path).suffix.lower()
    check(suffix in FORMATS and 0 < len(data) <= 5_000_000, "Choose a picture up to 5 MB.")
    mime, signature = FORMATS[suffix]
    check(data.startswith(signature) and (suffix != ".webp" or data[8:12] == b"WEBP"),
          "Check the image format and file extension.")
    if suffix == ".svg":
        message = "Use a static UTF-8 SVG without scripts, external references or a DTD."
        try:
            text = data.decode("utf-8-sig")
            check("<!DOCTYPE" not in text and "\x00" not in text and "<?xml-stylesheet" not in text, message)
            root = ET.fromstring(text)
        except (UnicodeError, ET.ParseError):
            raise project.LibraryError(message) from None
        check(root.tag == SVG + "svg", message)
        for node in root.iter():
            check(node.tag.startswith(SVG) and node.tag[len(SVG):].lower() not in
                  ("script", "foreignobject", "animate", "animatetransform", "animatemotion", "set", "image"),
                  message)
            for attr, value in node.attrib.items():
                key = attr.split("}")[-1].lower()
                check(not key.startswith("on") and (key != "href" or value.startswith("#")), message)
            for value in [node.text or "", *node.attrib.values()]:
                check(not re.search(r"""@import|url\(\s*['"]?(?!#)""", value, re.I), message)
    return "image/" + mime


def save(root, path, data):
    validate(path, data)
    return project.write_bytes(root, path, data, extensions=FORMATS)


def read_picture(root, path):
    data, stamp = project.bytes_of(root, path, extensions=FORMATS)
    return data, validate(path, data), stamp


def handle(root, request):
    if request["op"] == "versions":
        paths = request.get("paths")
        check(isinstance(paths, list) and len(paths) <= 100
              and all(isinstance(p, str) and len(p) <= 500 for p in paths),
              "Invalid picture list.")
        versions = {}
        for path in paths:
            try:
                versions[path] = project.stamp(root, path, extensions=FORMATS)
            except project.LibraryError:
                versions[path] = None
        return dict(versions=versions)
    path = request["path"]
    if request["op"] == "import":
        check(project.component(path), "Choose a picture filename.")
        data = base64.b64decode(request["data"], validate=True)
        return dict(path=save(root, "media/" + path, data))
    check(request["op"] == "read", "Unknown picture operation.")
    data, mime, _ = read_picture(root, path)
    return dict(url=f"data:{mime};base64," + base64.b64encode(data).decode())
