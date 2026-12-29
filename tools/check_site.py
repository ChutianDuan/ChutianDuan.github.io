"""Read-only audit of a clean Hexo build. Uses only Python's standard library."""

from __future__ import annotations

import argparse
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
import re
import subprocess
from urllib.parse import unquote, urljoin, urlsplit
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[1]
PAGES = ("/", "/projects/", "/projects/rk3588/", "/projects/rag/", "/projects/fighting/", "/archives/", "/articles/", "/timeline/")
STYLES = {
    "css/main.css": (".engineering-mobile-toc summary::before", ".practice-link", ".post-body img[width][height]"),
    "assets/portfolio/portfolio.css": (".home-showcase", ".case-hero", ".image-dialog", ".frame-grid"),
}


def field(text, name):
    """Read the single-line path and series fields used by sync_learning_notes.py."""
    match = re.search(rf"^{name}:[ \t]*(.*)$", text, re.MULTILINE)
    return match.group(1).strip().strip("\"'") if match else ""


def note_catalog(posts):
    notes, indexed = set(), set()
    for path in posts.rglob("*.md"):
        header = path.read_text(encoding="utf-8").split("\n---\n", 1)[0]
        url = unquote(field(header, "permalink"))
        if not url.startswith("/notes/") or not url.endswith("/") or url in notes:
            raise ValueError(f"{path}: missing, invalid or duplicate permalink")
        notes.add(url)
        if field(header, "series"):
            indexed.add(url)
    if not notes:
        raise ValueError("No posts found")
    return notes, indexed


def earlier_links(ref):
    sha = subprocess.check_output(
        ["git", "rev-parse", "--verify", "--end-of-options", ref + "^{commit}"], cwd=ROOT, text=True
    ).strip()
    rows = subprocess.check_output(
        ["git", "grep", "-h", "^permalink:", sha, "--", "source/_posts/*.md"], cwd=ROOT, text=True
    )
    return {unquote(field(line, "permalink")) for line in rows.splitlines()}


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.ids = set()
        self.refs = []
        self.index = []
        self.canonical = None
        self.errors = []
        self.route = path
        self.skip_text = False
        self.zoom_links = False
        self.image_dialogs = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        classes = (a.get("class") or "").split()
        if tag in ("script", "style"):
            self.skip_text = True
        anchor = a.get("id") or (tag == "a" and a.get("name"))
        if anchor:
            if anchor in self.ids:
                self.errors.append(f"duplicate anchor #{anchor}")
            self.ids.add(anchor)
        if tag == "link" and a.get("rel") == "canonical":
            self.canonical = unquote(a.get("href", ""))
        if tag == "meta" and (a.get("name") == "author" or a.get("property") in ("og:site_name", "article:author")):
            if a.get("content") != "无名":
                self.errors.append("unexpected author or site name")
        if not self.route.startswith("/notes/") and {"engineering-mobile-toc", "post-toc"}.intersection(classes):
            self.errors.append("article TOC on a non-article page")
        if "article-index-row" in classes:
            self.index.append(unquote(a.get("href", "")))
        if tag == "a" and "data-zoom" in a:
            self.zoom_links = True
        if tag == "dialog" and "image-dialog" in classes:
            self.image_dialogs += 1
        self.refs.extend(a[key] for key in ("href", "src", "data-src", "poster") if a.get(key))
        if a.get("srcset") and not a["srcset"].startswith("data:"):
            self.refs.extend(part.split()[0] for part in a["srcset"].split(",") if part.strip())

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.skip_text = False

    def handle_data(self, text):
        if not self.skip_text and "chutianduan" in text.lower():
            self.errors.append("GitHub account in page text")


def route(path):
    return path.removesuffix("index.html") if path.endswith("/index.html") else path


def check_site(root, previous=()):
    site = field((root / "_config.yml").read_text(encoding="utf-8"), "url").rstrip("/")
    origin = urlsplit(site).hostname
    notes, indexed = note_catalog(root / "source/_posts")
    public = root / "public"
    pages, errors = {}, []
    for file in public.rglob("*.html"):
        path = route("/" + file.relative_to(public).as_posix())
        page = Page(path)
        page.feed(file.read_text(encoding="utf-8"))
        page.close()
        pages[path] = page
        errors.extend(f"{path}: {message}" for message in page.errors)
        if page.zoom_links:
            assets = {urlsplit(ref).path for ref in page.refs}
            if page.image_dialogs != 1 or not {"/assets/portfolio/portfolio.css", "/assets/portfolio/projects.js"} <= assets:
                errors.append(f"{path}: incomplete image viewer")
        if path.startswith("/notes/") and page.canonical != site + path:
            errors.append(f"{path}: incorrect canonical URL")

    def compare(label, expected, actual):
        counts = Counter(actual)
        for path in sorted(expected | set(counts)):
            if counts[path] != int(path in expected):
                errors.append(f"{label}: {path} occurs {counts[path]} times (expected {int(path in expected)})")

    errors.extend(f"missing route: {path}" for path in sorted(set(PAGES) - pages.keys()))
    errors.extend(f"lost permalink: {path}" for path in sorted(set(previous) - notes))
    compare("published notes", notes, (p for p in pages if p.startswith("/notes/")))
    if "/articles/" in pages:
        compare("series index", indexed, pages["/articles/"].index)
    search = ET.parse(public / "search.xml")
    compare("search", notes, (unquote(node.text or "") for node in search.iter("url")))
    for name, selectors in STYLES.items():
        css = (public / name).read_text(encoding="utf-8")
        errors.extend(f"{name}: missing {s}" for s in selectors if s not in css)

    checked = 0
    for path, page in pages.items():
        for ref in page.refs:
            target = urlsplit(urljoin(site + path, ref))
            if target.scheme not in ("http", "https") or target.hostname != origin:
                continue
            checked += 1
            dest = route(unquote(target.path) or "/")
            if not dest.endswith("/") and dest + "/" in pages:
                dest += "/"
            fragment = unquote(target.fragment)
            if dest in pages:
                if fragment and fragment.lower() != "top" and fragment not in pages[dest].ids:
                    errors.append(f"{path}: broken fragment {ref}")
            elif ".." in dest.split("/") or not (public / dest.lstrip("/")).is_file():
                errors.append(f"{path}: missing {ref}")

    if errors:
        raise ValueError(f"{len(errors)} site errors:\n" + "\n".join(errors[:30]))
    return f"{len(pages)} HTML, {len(notes)} notes, {len(indexed)} indexed, {checked} internal references"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", help="Also verify all note permalinks from this Git revision")
    args = parser.parse_args()
    try:
        print(check_site(ROOT, earlier_links(args.base) if args.base else ()))
    except (ValueError, OSError, ET.ParseError, subprocess.CalledProcessError) as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    main()
