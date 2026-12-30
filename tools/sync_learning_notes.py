#!/usr/bin/env python3
from __future__ import annotations

import argparse
import html
import math
import re
import shutil
import urllib.parse
from datetime import datetime
from pathlib import Path


IMAGE_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".svg",
    ".bmp",
    ".avif",
    ".ico",
}

TEXT_EXTENSIONS = {".md", ""}
MERMAID_PREFIXES = (
    "erDiagram",
    "flowchart",
    "graph ",
    "sequenceDiagram",
    "classDiagram",
    "stateDiagram",
    "journey",
    "gantt",
    "pie ",
    "mindmap",
    "timeline",
)

SERIES_LABELS = {
    "现代C++实践": "现代 C++ 实践",
    "C++高性能与并行编程": "C++ 高性能与并行编程",
    "Linux网络编程与高性能服务器开发": "Linux 网络编程与高性能服务器开发",
    "Linux与C++工程化": "Linux 与 C++ 工程化",
    "AI模型开发": "AI 模型开发",
    "OpenCV与工业视觉": "OpenCV 与工业视觉",
    "实时竞技游戏开发": "实时竞技游戏开发",
    "RK3588": "RK3588",
}

VISION_EXAMPLES = Path("OpenCV与工业视觉/OpenCV工业视觉示例")
# Preserve the URLs of the eight published plots without conflating future plots
# that have the same basename in different chapters.
RAG_PLOTS = {
    Path(f"AI模型开发/图-{chapter}-{name}.png"): Path(f"AI模型开发/RAG工程实践/图/{name}.png")
    for chapter, names in {
        "06": ("eval_accuracy", "gpu_memory", "loss_curve"),
        "07": ("compare_metrics",),
        "26": ("router-confusion",),
        "27": ("kk-outcomes",),
        "28": ("concurrency-latency", "throughput"),
    }.items()
    for name in names
}

PRIVATE_PATH = re.compile(r"简历|求职|面试|个人信息|联系方式|隐私|备份|resume|(?:^|/)cv[./]", re.I)
PRIVATE_CONTENT = re.compile(
    r"简历|求职|自我介绍|教育经历|工作经历|mailto:|(?-i:/Users/|/Volumes/)|file://"
    r"|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?<!\d)1[3-9]\d{9}(?!\d)|-----BEGIN [^\n]*PRIVATE KEY",
    re.I,
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Sync local learning notes into Hexo posts."
    )
    parser.add_argument("--source", required=True, help="Source notes root")
    parser.add_argument("--posts", required=True, help="Target Hexo posts root")
    parser.add_argument("--assets", required=True, help="Target Hexo image root")
    parser.add_argument("--include", action="append", type=Path,
                        help="Reviewed file relative to the learning folder. Repeat for more files. "
                             "By default only refresh newer versions of published posts.")
    return parser.parse_args()


def is_text_note(path: Path) -> bool:
    return path.is_file() and not path.name.startswith(".") and path.suffix.lower() in TEXT_EXTENSIONS


def is_asset(path: Path) -> bool:
    return path.is_file() and not path.name.startswith(".") and path.suffix.lower() in IMAGE_EXTENSIONS


def slugify_segment(value: str) -> str:
    value = value.strip().lower()
    value = re.sub(r"\s+", "-", value)
    value = re.sub(r"[^\w\u4e00-\u9fff-]+", "-", value)
    value = re.sub(r"-{2,}", "-", value).strip("-_")
    return value or "note"


def title_from_content(content: str, fallback: str) -> str:
    for line in content.splitlines():
        stripped = line.strip()
        if stripped.startswith("# "):
            return stripped[2:].strip()
    return fallback


def strip_front_matter(content: str) -> str:
    if content.startswith("---\n"):
        parts = content.split("\n---\n", 1)
        if len(parts) == 2:
            return parts[1]
    return content


def note_description(content: str) -> str | None:
    """Import only the one-line summary. Local tags and paths stay in the notebook."""
    header, end, _ = content.partition("\n---\n")
    if not end or not header.startswith("---\n"):
        return None
    field = re.search(r"^description:[ \t]+(.+)$", header, re.MULTILINE)
    if not field:
        return None
    value = field.group(1).strip()
    if len(value) >= 2 and value[0] in "'\"" and value[-1] == value[0]:
        value = value[1:-1]
    return value if value and value not in {"|", ">"} else None


def clean_content(content: str) -> str:
    content = strip_front_matter(content)
    content = re.sub(r"cite.*?", "", content)
    content = re.sub(r"[ \t]+(\n)", r"\1", content)
    content = re.sub(r"\n{3,}", "\n\n", content)
    return content.strip() + "\n"


def remove_leading_h1(content: str) -> str:
    lines = content.splitlines()
    if lines and lines[0].startswith("# "):
        lines = lines[1:]
        while lines and not lines[0].strip():
            lines.pop(0)
    return "\n".join(lines).strip() + "\n"


def prepare_mermaid(content: str) -> tuple[str, bool]:
    if re.search(r"^```mermaid\s*$", content, flags=re.MULTILINE | re.IGNORECASE):
        return content, True

    stripped = content.lstrip()
    if stripped.startswith("```"):
        return content, False
    if any(stripped.startswith(prefix) for prefix in MERMAID_PREFIXES):
        return f"```mermaid\n{content.strip()}\n```\n", True
    return content, False


def yaml_quote(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def note_output_name(relative_path: Path) -> str:
    if relative_path.suffix:
        return relative_path.name
    return f"{relative_path.name}.md"


def filename_order(path: Path) -> int | float | None:
    if path.stem.upper() == "README":
        return 14 if path.parent == VISION_EXAMPLES else 0
    match = re.match(r"^(?:\[(\d+(?:\.\d+)?)\]|(\d{2,})-)", path.stem)
    if not match:
        return None
    value = float(match[1] or match[2])
    return int(value) if value.is_integer() else value


def build_permalink(relative_path: Path) -> str:
    parts = list(relative_path.parts)
    if parts and Path(parts[-1]).stem.upper() == "README":
        parts = parts[:-1]
    else:
        stem = Path(parts[-1]).stem if parts else "note"
        parts[-1] = stem

    slug_parts = [slugify_segment(part) for part in parts]
    slug_path = "/".join(part for part in slug_parts if part)
    return f"/notes/{slug_path}/"


def render_front_matter(
    title: str,
    date_text: str,
    categories: list[str],
    permalink: str,
    mermaid: bool,
    series: str | None,
    series_order: int | float | None,
    description: str | None = None,
) -> str:
    lines = [
        "---",
        f"title: {yaml_quote(title)}",
        f"date: {date_text}",
        f"updated: {date_text}",
        "categories:",
    ]
    for category in categories:
        lines.append(f"  - {yaml_quote(category)}")
    lines.append(f"permalink: {permalink}")
    if series:
        lines.append(f"series: {yaml_quote(series)}")
    if series_order is not None:
        lines.append(f"series_order: {series_order}")
    if description:
        lines.append(f"description: {yaml_quote(description)}")
    if mermaid:
        lines.append("mermaid: true")
    lines.append("---")
    return "\n".join(lines) + "\n\n"


def resolve_markdown_target(raw_target: str, base_dir: Path) -> tuple[Path | None, str]:
    target = raw_target.strip()
    if target.startswith("<") and target.endswith(">"):
        target = target[1:-1].strip()

    if not target or target.startswith(("#", "/", "http://", "https://", "mailto:")):
        return None, raw_target

    parsed = urllib.parse.urlsplit(target)
    if parsed.scheme:
        return None, raw_target

    decoded_path = urllib.parse.unquote(parsed.path)
    resolved = (base_dir / decoded_path).resolve()
    suffix = ""
    if parsed.fragment:
        suffix = f"#{parsed.fragment}"
    if parsed.query:
        suffix = f"?{parsed.query}{suffix}"
    return resolved, suffix


def rewrite_markdown_links(
    content: str,
    current_file: Path,
    note_link_map: dict[Path, str],
    asset_link_map: dict[Path, str],
) -> str:
    pattern = re.compile(r"(!?\[[^\]\n]*\]\()([^\n)]+)(\))")

    def replace(match: re.Match[str]) -> str:
        prefix, raw_target, suffix = match.groups()
        resolved, tail = resolve_markdown_target(raw_target, current_file.parent)
        if resolved is None:
            return match.group(0)

        if resolved in note_link_map:
            return f"{prefix}{note_link_map[resolved]}{tail}{suffix}"

        if resolved in asset_link_map:
            url = asset_link_map[resolved] + tail
            # Reserve the plot's height before lazy loading, so chapter jumps stay stable.
            if prefix.startswith("![") and resolved.suffix.lower() == ".png" and resolved.is_file():
                with resolved.open("rb") as image:
                    header = image.read(24)
                if len(header) == 24 and header.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"):
                    width = int.from_bytes(header[16:20], "big")
                    height = int.from_bytes(header[20:24], "big")
                    src = html.escape(url)
                    img = (f'<img src="{src}" alt="{html.escape(prefix[2:-2])}" '
                           f'width="{width}" height="{height}" loading="lazy" decoding="async">')
                    # Only standalone plots get a viewer. Leave inline or already linked images alone.
                    before = content[content.rfind("\n", 0, match.start()) + 1:match.start()]
                    after = content[match.end():].partition("\n")[0]
                    if before.strip() or after.strip():
                        return img
                    return f'<a href="{src}" data-zoom>{img}</a>'
            return f"{prefix}{url}{suffix}"

        return match.group(0)

    return pattern.sub(replace, content)


def post_relative(path: Path) -> Path:
    if path.parts[:2] == ("RK3588", "RK3588学习"):
        path = Path("RK3588", *path.parts[2:])
    return path.with_name(note_output_name(path))


def source_relative(path: Path) -> Path:
    if path.parts[0] == "RK3588":
        return Path("RK3588", "RK3588学习", *path.parts[1:])
    return path


def collect_paths(source_root: Path, selected: list[Path]) -> tuple[list[Path], list[Path]]:
    """Check all inputs before copying anything. Never walk the private note collection."""
    notes: list[Path] = []
    assets: list[Path] = []
    for relative in sorted(set(selected)):
        path = source_root / relative
        if (not relative.parts or relative.parts[0] not in SERIES_LABELS
                or any(part.startswith(".") for part in relative.parts)
                or PRIVATE_PATH.search(relative.as_posix()) or path.resolve() != path):
            raise ValueError("Only reviewed files inside public learning series are allowed")
        if is_text_note(path):
            if PRIVATE_CONTENT.search(urllib.parse.unquote(path.read_text(encoding="utf-8"))):
                raise ValueError("Potential personal data found in selected note")
            notes.append(path)
        elif is_asset(path):
            assets.append(path)
        else:
            raise ValueError("Expected a Markdown note or an approved image")
    return notes, assets


def published_assets(source_root: Path, post_root: Path, asset_root: Path) -> dict[Path, str]:
    links = {}
    for image in asset_root.rglob("*"):
        if is_asset(image):
            relative = image.relative_to(asset_root)
            links[source_root / relative] = "/img/notes/学习/" + relative.as_posix()
    for local, published in RAG_PLOTS.items():
        if source_root / published in links:
            links[source_root / local] = links[source_root / published]

    # The blog hosts the reviewed C++ downloads alongside the project, outside img/.
    project = post_root.parent / "assets/screw-metrology"
    for path in [project / "measurement-flow.svg", *(project / "examples").glob("*")]:
        if path.is_file() and (path.name in {"measurement-flow.svg", "CMakeLists.txt"}
                               or path.suffix in {".cpp", ".hpp"}):
            links[source_root / VISION_EXAMPLES / path.name] = (
                "/assets/screw-metrology/" + path.relative_to(project).as_posix()
            )
    return links


def sync_assets(source_root: Path, asset_root: Path, assets: list[Path]) -> dict[Path, str]:
    link_map: dict[Path, str] = {}
    for asset in assets:
        relative_path = asset.relative_to(source_root)
        relative_path = RAG_PLOTS.get(relative_path, relative_path)
        target_path = asset_root / relative_path
        target_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(asset, target_path)
        url_path = "/img/notes/学习/" + "/".join(relative_path.parts)
        link_map[asset.resolve()] = url_path
    return link_map


def sync_notes(
    source_root: Path,
    post_root: Path,
    notes: list[Path],
    note_link_map: dict[Path, str],
    asset_link_map: dict[Path, str],
    existing_series_orders: dict[str, int | float] | None = None,
) -> int:
    count = 0
    for note in notes:
        relative_path = post_relative(note.relative_to(source_root))
        raw_content = note.read_text(encoding="utf-8")
        content = clean_content(raw_content)
        title = title_from_content(content, note.stem or note.name)
        content = remove_leading_h1(content)
        content, mermaid = prepare_mermaid(content)
        content = rewrite_markdown_links(content, note.resolve(), note_link_map, asset_link_map)

        date_text = datetime.fromtimestamp(note.stat().st_mtime).strftime("%Y-%m-%d %H:%M:%S")
        parent_parts = list(relative_path.parent.parts)
        series = SERIES_LABELS.get(parent_parts[0]) if parent_parts else None
        if parent_parts and series:
            parent_parts[0] = series
        categories = ["学习", *parent_parts]
        if relative_path.parent == VISION_EXAMPLES:
            categories = categories[:2]
        series_order = filename_order(relative_path) if series else None
        permalink = note_link_map[note.resolve()]
        if series and existing_series_orders and permalink in existing_series_orders:
            series_order = existing_series_orders[permalink]
        front_matter = render_front_matter(
            title,
            date_text,
            categories,
            permalink,
            mermaid,
            series,
            series_order,
            note_description(raw_content),
        )

        target_path = post_root / relative_path
        if target_path.exists():
            old_post = target_path.read_text(encoding="utf-8")
            previous, _, old_content = old_post.partition("\n---\n")
            date = re.search(r"^date: .+$", previous, re.MULTILINE)
            if date:
                front_matter = re.sub(r"^date: .+$", date.group(), front_matter, flags=re.MULTILINE)
            # Moving a file or changing its reading position is not a content update.
            updated = re.search(r"^updated: (.+)$", previous, re.MULTILINE)
            if (updated and old_content.strip() == content.strip()
                    and f"title: {yaml_quote(title)}" in previous.splitlines()
                    and note_description(old_post) == note_description(raw_content)):
                dates = updated.group()
                # A reviewed rename may be newer than the text. Don't reimport it on every refresh.
                if date_text > updated.group(1):
                    dates += f"\nsource_updated: {date_text}"
                front_matter = re.sub(r"^updated: .+$", dates, front_matter, flags=re.MULTILINE)
        target_path.parent.mkdir(parents=True, exist_ok=True)
        target_path.write_text(front_matter + content, encoding="utf-8")
        count += 1
    return count


def read_series_orders(post_root: Path) -> dict[str, int | float]:
    """Preserve editorial order even if a filename suggests a different number."""
    orders: dict[str, int | float] = {}
    for post in post_root.rglob("*.md"):
        text = post.read_text(encoding="utf-8")
        if not text.startswith("---\n"):
            continue
        front_matter = text.split("\n---\n", 1)[0]
        permalink = re.search(r"^permalink:\s*(.+)$", front_matter, re.MULTILINE)
        order = re.search(r"^series_order:\s*(.+)$", front_matter, re.MULTILINE)
        if not permalink or not order:
            continue
        try:
            value = float(order.group(1).strip().strip("\"'"))
        except ValueError:
            continue
        if math.isfinite(value):
            orders[permalink.group(1).strip().strip("\"'")] = int(value) if value.is_integer() else value
    return orders


def main() -> int:
    args = parse_args()
    source_root = Path(args.source).expanduser().resolve()
    post_root = Path(args.posts).expanduser().resolve()
    asset_root = Path(args.assets).expanduser().resolve()

    if not source_root.exists():
        raise FileNotFoundError(f"Source notes root does not exist: {source_root}")

    existing_series_orders = read_series_orders(post_root)
    note_link_map = {}
    newer = []
    for post in post_root.rglob("*.md"):
        relative = source_relative(post.relative_to(post_root))
        header = post.read_text(encoding="utf-8").split("\n---\n", 1)[0]
        permalink = re.search(r"^permalink: (.+)$", header, re.MULTILINE)
        if not permalink:
            continue
        source = source_root / relative
        note_link_map[source] = permalink.group(1).strip("\"'")
        if not args.include and relative.parts[0] in SERIES_LABELS and source.is_file():
            reviewed = re.search(r"^source_updated: (.+)$", header, re.MULTILINE)
            reviewed = reviewed or re.search(r"^updated: (.+)$", header, re.MULTILINE)
            if reviewed and int(source.stat().st_mtime) > datetime.fromisoformat(reviewed.group(1)).timestamp():
                newer.append(relative)

    notes, assets = collect_paths(source_root, args.include or newer)
    for note in notes:
        relative = post_relative(note.relative_to(source_root))
        note_link_map.setdefault(note, build_permalink(relative))
    if len(set(note_link_map.values())) != len(note_link_map):
        raise ValueError("Duplicate note permalink")
    asset_link_map = published_assets(source_root, post_root, asset_root)
    asset_link_map.update(sync_assets(source_root, asset_root, assets))
    note_count = sync_notes(source_root, post_root, notes, note_link_map, asset_link_map, existing_series_orders)

    print(f"Synced {note_count} notes and {len(assets)} assets.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
