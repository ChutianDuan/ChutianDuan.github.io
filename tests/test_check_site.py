from pathlib import Path
import tempfile
import unittest

from tools.check_site import PAGES, STYLES, check_site


class SiteCheckTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.write("_config.yml", "url: https://example.org")
        for path in PAGES:
            self.write("public" + path + "index.html", "<main>Example</main>")
        for name, selectors in STYLES.items():
            self.write("public/" + name, "\n".join(s + " {}" for s in selectors))
        for name, series in [("示例", "series: Test\n"), ("extra", "")]:
            self.write(f"source/_posts/{name}.md", f"---\npermalink: /notes/{name}/\n{series}---\n")
            self.write(f"public/notes/{name}/index.html",
                       f'<link rel="canonical" href="https://example.org/notes/{name}/"><h2 id="标题">标题</h2>')
        self.write("public/articles/index.html", '<a class="article-index-row" href="/notes/示例/">示例</a>')
        self.write("public/search.xml", "<search><url>/notes/extra/</url><url>/notes/%E7%A4%BA%E4%BE%8B/</url></search>")

    def write(self, path, content):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")

    def test_series_and_search_have_different_scopes(self):
        self.write("public/index.html", '<a href="notes/示例/index.html#%E6%A0%87%E9%A2%98">Read</a>')
        self.assertIn("2 notes, 1 indexed", check_site(self.root, ["/notes/extra/"]))

    def test_missing_and_duplicate_permalinks(self):
        with self.assertRaisesRegex(ValueError, "lost permalink"):
            check_site(self.root, ["/notes/old/"])
        self.write("source/_posts/other.md", "---\npermalink: /notes/extra/\n---\n")
        with self.assertRaisesRegex(ValueError, "duplicate permalink"):
            check_site(self.root)

    def test_rejects_broken_local_references_and_metadata(self):
        for snippet, error in [
            ('<a href="/notes/extra/#gone">', "broken fragment"),
            ('<img srcset="missing.webp 960w, alt.webp 1920w">', "missing missing.webp"),
            ('<p id="id"></p><h2 id="id">', "duplicate anchor"),
            ('<meta property="article:author" content="other">', "unexpected author"),
            ('<nav class="post-toc">', "article TOC"),
            ('<a data-zoom href="/notes/extra/">plot</a>', "incomplete image viewer"),
        ]:
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                self.write("public/index.html", snippet)
                check_site(self.root)

    def test_search_must_contain_each_note_once(self):
        self.write("public/search.xml", "<search><url>/notes/示例/</url><url>/notes/示例/</url></search>")
        with self.assertRaisesRegex(ValueError, "occurs 2 times"):
            check_site(self.root)
