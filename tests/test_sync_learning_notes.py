import contextlib
import importlib.util
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location(
    "sync_learning_notes", Path(__file__).parents[1] / "tools/sync_learning_notes.py"
)
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)


class SyncOrderTests(unittest.TestCase):
    def test_numbered_cross_series_refresh_keeps_public_routes_and_dates(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            source, posts, assets = root / "source", root / "posts", root / "images"
            guide = Path("Linux与C++工程化/00-工具链.md")
            chapter = Path("现代C++实践/04-分配 实验.md")
            for path in (guide, chapter):
                (source / path).parent.mkdir(parents=True)
            (source / guide).write_text(
                "# 工具链\n\n[构造](../现代C++实践/04-分配%20实验.md#异常)\n"
                "[文档](https://example.org/guide)\n", encoding="utf-8")
            (source / chapter).write_text("# 内存\n\n## 异常\n", encoding="utf-8")
            (posts / chapter).parent.mkdir(parents=True)
            (posts / chapter).write_text(sync.render_front_matter(
                "内存", "2026-01-01", ["学习", "原分类"], "/notes/legacy/01/", False, "原分类", 2.5
            ).replace("updated: 2026-01-01", "updated: 2026-03-02") + "## 异常\n", encoding="utf-8")
            argv = ["sync", "--source", str(source), "--posts", str(posts), "--assets", str(assets),
                    "--include", str(guide), "--include", str(chapter)]
            with patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(sync.main(), 0)
            result = (posts / guide).read_text(encoding="utf-8")
            self.assertIn("series_order: 0\n", result)
            self.assertIn("[构造](/notes/legacy/01/#异常)", result)
            self.assertIn("[文档](https://example.org/guide)", result)
            current = (posts / chapter).read_text(encoding="utf-8")
            for part in ["现代 C++ 实践", "series_order: 2.5", "date: 2026-01-01", "updated: 2026-03-02"]:
                self.assertIn(part, current)
            self.assertEqual(sync.filename_order(chapter), 4)
            self.assertEqual(sync.filename_order(sync.VISION_EXAMPLES / "README.md"), 14)

    def test_reorganized_charts_and_example_downloads_reuse_published_files(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            source, posts, assets = root / "source", root / "posts", root / "images"
            chart = source / "AI模型开发/图-06-loss_curve.png"
            another = chart.with_name("图-37-loss_curve.png")
            chart.parent.mkdir(parents=True)
            chart.write_bytes(b"curve")
            another.write_bytes(b"other")
            links = sync.sync_assets(source, assets, [chart, another])
            self.assertEqual(links[chart], "/img/notes/学习/AI模型开发/RAG工程实践/图/loss_curve.png")
            self.assertNotEqual(links[another], links[chart])
            project = root / "assets/screw-metrology"
            (project / "examples").mkdir(parents=True)
            (project / "measurement-flow.svg").write_bytes(b"diagram")
            (project / "examples/caliper.cpp").write_bytes(b"example")
            existing = sync.published_assets(source, posts, assets)
            self.assertEqual(existing[chart], links[chart])
            examples = source / sync.VISION_EXAMPLES
            self.assertEqual(existing[examples / "caliper.cpp"], "/assets/screw-metrology/examples/caliper.cpp")
            self.assertEqual(existing[examples / "measurement-flow.svg"], "/assets/screw-metrology/measurement-flow.svg")
            self.assertNotIn(examples / "validate_notes.py", existing)

    def test_reclassified_post_refreshes_only_after_a_new_source_edit(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            relative = Path("OpenCV与工业视觉/02-图像内存.md")
            source, post = root / "notes" / relative, root / "posts" / relative
            for path in (source, post):
                path.parent.mkdir(parents=True)
            source.write_text("# 图像内存\n\n正文\n", encoding="utf-8")
            post.write_text(sync.render_front_matter(
                "图像内存", "2020-01-01", ["学习"], "/notes/original/", False, "原分类", 2
            ) + "正文\n", encoding="utf-8")
            argv = ["sync", "--source", str(root / "notes"), "--posts", str(root / "posts"),
                    "--assets", str(root / "assets")]
            with patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(sync.main(), 0)
                current = post.read_text(encoding="utf-8")
                self.assertIn("updated: 2020-01-01\nsource_updated:", current)
                post.write_text(current + "\n博客补充\n", encoding="utf-8")
                self.assertEqual(sync.main(), 0)
                self.assertTrue(post.read_text(encoding="utf-8").endswith("博客补充\n"))
                newer = source.stat().st_mtime + 60
                source.write_text("# 图像内存\n\n修订后的正文\n", encoding="utf-8")
                os.utime(source, (newer, newer))
                self.assertEqual(sync.main(), 0)
                refreshed = post.read_text(encoding="utf-8")
                self.assertIn("修订后的正文", refreshed)
                self.assertNotIn("source_updated:", refreshed)

    def test_reviewed_png_preserves_dimensions_and_escapes_alt_text(self):
        with tempfile.TemporaryDirectory() as temp:
            image = Path(temp).resolve() / "chart.png"
            image.write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" +
                              (1280).to_bytes(4, "big") + (720).to_bytes(4, "big"))
            note = image.with_name("test.md")
            result = sync.rewrite_markdown_links(
                '[实测] ![a < "b"](chart.png) [下载](chart.png)', note, {}, {image: "/img/a.png"})
            self.assertTrue(result.startswith('[实测] <img src="/img/a.png"'))
            self.assertIn('alt="a &lt; &quot;b&quot;"', result)
            self.assertIn('width="1280" height="720" loading="lazy"', result)
            self.assertTrue(result.endswith("[下载](/img/a.png)"))
            plot = sync.rewrite_markdown_links('![训练曲线](chart.png)', note, {}, {image: "/img/a.png"})
            self.assertTrue(plot.startswith('<a href="/img/a.png" data-zoom><img src="/img/a.png"'))
            self.assertTrue(plot.endswith('</a>'))

    def test_rag_sync_rewrites_sibling_links_without_importing_private_metadata(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, posts = root / "source", root / "posts"
            guide = Path("AI模型开发/开发进度记录.md")
            record = Path("AI模型开发/RAG工程实践/[23]检索与重排.md")
            (source / record).parent.mkdir(parents=True)
            (source / guide).write_text(
                '---\ndescription: 检索的 "分数"\nlocal: scratch\n---\n\n'
                '# 工程复盘\n\n[实验](RAG工程实践/%5B23%5D检索与重排.md)\n', encoding="utf-8")
            (source / record).write_text("# 检索与重排\n\n[复盘](../开发进度记录.md)", encoding="utf-8")
            argv = ["sync", "--source", str(source), "--posts", str(posts),
                    "--assets", str(root / "assets"), "--include", str(guide), "--include", str(record)]
            with patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(sync.main(), 0)
            text = (posts / guide).read_text(encoding="utf-8")
            self.assertIn('description: ' + sync.yaml_quote('检索的 "分数"'), text)
            self.assertNotIn("scratch", text)
            self.assertNotIn("# 工程复盘", text)
            self.assertIn("[实验](/notes/ai模型开发/rag工程实践/23-检索与重排/)", text)
            experiment = (posts / record).read_text(encoding="utf-8")
            self.assertIn("series_order: 23", experiment)
            self.assertIn("[复盘](/notes/ai模型开发/开发进度记录/)", experiment)

    def test_selected_import_keeps_routes_and_does_not_copy_sibling_files(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, posts, assets = root / "source", root / "posts", root / "assets"
            relative = Path("现代C++实践/[1]更新.md")
            note = source / relative
            note.parent.mkdir(parents=True)
            note.write_text("# 新内容\n\n## 正文\n", encoding="utf-8")
            (note.parent / "简历.md").write_text("private", encoding="utf-8")
            (note.parent / "unused.png").write_bytes(b"unused")
            post = posts / relative
            post.parent.mkdir(parents=True)
            post.write_text(sync.render_front_matter("旧标题", "2020-01-01", ["学习"],
                            "/notes/original/", False, "现代 C++ 实践", 2.5), encoding="utf-8")
            archived = posts / "archive.md"
            archived.write_text("archive", encoding="utf-8")
            assets.mkdir()
            (assets / "existing.png").write_bytes(b"existing")
            argv = ["sync", "--source", str(source), "--posts", str(posts),
                    "--assets", str(assets), "--include", str(relative)]
            with patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(sync.main(), 0)
            text = post.read_text(encoding="utf-8")
            for part in ["date: 2020-01-01", "permalink: /notes/original/", "series_order: 2.5", "## 正文"]:
                self.assertIn(part, text)
            self.assertEqual(archived.read_text(), "archive")
            self.assertEqual(list(assets.rglob("*")), [assets / "existing.png"])
            self.assertFalse((post.parent / "简历.md").exists())

    def test_private_files_and_symlinks_are_refused(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            topic = root / "现代C++实践"
            topic.mkdir()
            (topic / "简历.md").write_text("test")
            (topic / "article.md").write_text("test@example.invalid")
            (topic / "alias.md").symlink_to(topic / "简历.md")
            for path in ["简历.md", "article.md", "alias.md", "../other.md", ".draft.md"]:
                with self.subTest(path=path), self.assertRaises(ValueError):
                    sync.collect_paths(root, [Path(topic.name) / path])

    def test_full_sync_preserves_zero_and_fractional_editorial_orders(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, posts, assets = root / "notes", root / "posts", root / "assets"
            for filename, order in [("[00]导读.md", 0), ("[2]测试.md", 2.5)]:
                note = source / "现代C++实践" / filename
                note.parent.mkdir(parents=True, exist_ok=True)
                note.write_text("# 页面标题\n\n## 正文\n内容\n", encoding="utf-8")
                post = posts / "现代C++实践" / filename
                post.parent.mkdir(parents=True, exist_ok=True)
                post.write_text(sync.render_front_matter(
                    "旧标题", "2026-01-01", ["学习"],
                    sync.build_permalink(note.relative_to(source)), False,
                    "现代 C++ 实践", order
                ) + "旧正文\n", encoding="utf-8")
            expected = sync.read_series_orders(posts)
            argv = ["sync", "--source", str(source), "--posts", str(posts), "--assets", str(assets)]
            with patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(sync.main(), 0)
                self.assertEqual(sync.main(), 0)
            self.assertEqual(sync.read_series_orders(posts), expected)
            for post in posts.rglob("*.md"):
                text = post.read_text(encoding="utf-8")
                self.assertIn("## 正文", text)
                self.assertNotIn("# 页面标题", text)

    def test_new_fractional_filename_and_invalid_existing_order(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, posts = root / "source", root / "posts"
            note = source / "现代C++实践/[02.5]插入.md"
            note.parent.mkdir(parents=True)
            note.write_text("## 新文章\n", encoding="utf-8")
            existing = posts / "invalid.md"
            existing.parent.mkdir()
            existing.write_text("---\npermalink: /invalid/\nseries_order: NaN\n---\n", encoding="utf-8")
            self.assertEqual(sync.read_series_orders(posts), {})
            mapping = {note.resolve(): sync.build_permalink(note.relative_to(source))}
            sync.sync_notes(source, posts, [note], mapping, {})
            self.assertEqual(sync.read_series_orders(posts)[mapping[note.resolve()]], 2.5)


if __name__ == "__main__":
    unittest.main()
