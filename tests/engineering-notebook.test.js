'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const yaml = require('js-yaml');
const toc = require('hexo/dist/plugins/helper/toc');
const { data, render: renderTemplate } = require('./portfolio-fixture');

const generators = new Map();
const helpers = new Map();
const filters = new Map();
global.hexo = { extend: {
  filter: { register(name, filter) { filters.set(name, filter); } },
  generator: { register(name, generate) { generators.set(name, generate); } },
  helper: { register(name, helper) { helpers.set(name, helper); } }
} };
const notebook = require('../scripts/engineering-notebook');
const { projectPages } = require('../scripts/project-pages');
delete global.hexo;

function loadPosts(directory = path.join(__dirname, '../source/_posts')) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return loadPosts(file);
    if (!entry.name.endsWith('.md')) return [];
    const text = fs.readFileSync(file, 'utf8');
    const [, frontMatter, body] = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    const data = yaml.load(frontMatter);
    return [{ ...data, source: `_posts/${path.relative(path.join(__dirname, '../source/_posts'), file)}`, path: data.permalink.slice(1), content: body.replace(/^###? (.+)$/gm, '<h2>$1</h2>') }];
  });
}

const posts = loadPosts();
const catalog = notebook.buildCatalog(posts);

test('only opted-in Mermaid fences bypass syntax highlighting', () => {
  const content = '```mermaid\nflowchart LR\nA-->B\n```\n\n```cpp\nint i;\n```';
  const post = { content };
  const render = filters.get('before_post_render');
  render(post);
  assert.equal(post.content, content);
  post.mermaid = true;
  render(post);
  assert.equal(post.content, '{% mermaid %}\nflowchart LR\nA-->B\n{% endmermaid %}\n\n```cpp\nint i;\n```');
});

test('series order accepts zero and fractions, rejects invalid metadata, and keeps original numbers', () => {
  assert.equal(notebook.explicitOrder({ series_order: 0, source: '_posts/topic/[9]note.md' }), 0);
  assert.equal(notebook.explicitOrder({ series_order: '2.5', source: '_posts/topic/[2]note.md' }), 2.5);
  for (const series_order of ['', null, true, Infinity, 'invalid']) {
    assert.equal(notebook.explicitOrder({ series_order, source: '_posts/topic/[2]note.md' }), 2);
  }
  assert.equal(notebook.explicitOrder({ source: '_posts/topic/[02.5]note.md' }), 2.5);
  assert.equal(notebook.displayOrder({ series_order: 2.5, source: '_posts/topic/[2]note.md' }), '02');
  assert.equal(notebook.explicitOrder({ source: '_posts/topic/00-guide.md' }), 0);
  assert.equal(notebook.explicitOrder({ series_order: 2.5, source: '_posts/topic/12-queue.md' }), 2.5);
  assert.equal(notebook.displayOrder({ series_order: 2.5, source: '_posts/topic/12-queue.md' }), '12');
});

test('duplicate orders are stable and dates never change the series sequence', () => {
  const items = [
    { source: '_posts/现代C++实践/b.md', path: 'b/', series_order: 2, date: '2020-01-01' },
    { source: '_posts/现代C++实践/a.md', path: 'a/', series_order: 2, date: '2030-01-01' },
    { source: '_posts/现代C++实践/intro.md', path: 'intro/', series_order: 0 },
    { source: '_posts/现代C++实践/insert.md', path: 'insert/', series_order: 2.5 }
  ];
  const sequence = values => notebook.groupedPosts(values).get('现代C++实践').map(post => post.path);
  assert.deepEqual(sequence(items), ['intro/', 'a/', 'b/', 'insert/']);
  assert.deepEqual(sequence(items.toReversed().map(post => ({ ...post, date: '2040-01-01' }))), sequence(items));
});

test('the six reorganized topics follow their reading order and keep archive-only posts out of the index', () => {
  assert.equal(new Set(posts.map(post => post.path)).size, posts.length);
  assert.equal(catalog.ordered.length, posts.length - 2);
  assert.deepEqual(posts.filter(p => !catalog.ordered.includes(p)).map(p => p.source.split('/')[1]).sort(),
    ['redis设计与实现', '代码练习']);
  assert.ok(catalog.ordered.every(post => Number.isFinite(post.series_order)));
  for (const [topic, count] of Object.entries({
    '现代C++实践': 23, 'C++高性能与并行编程': 20, 'Linux网络编程与高性能服务器开发': 16,
    'Linux与C++工程化': 12, 'AI模型开发': 31, 'OpenCV与工业视觉': 15
  })) {
    const group = catalog.groups.get(topic);
    assert.deepEqual(group.map(p => p.series_order), Array.from({ length: count }, (_, i) => i), topic);
    for (const post of group) {
      assert.deepEqual(post.categories, ['学习', post.series]);
      assert.equal(post.series.replaceAll(' ', ''), topic);
      assert.equal(notebook.displayOrder(post), post === catalog.references.get('examples')
        ? '附录' : String(post.series_order).padStart(2, '0'));
    }
  }
  assert.ok(posts.some(post => post.path === 'notes/高性能c-并行编程/13-std-pmr与内存池/'));
  assert.equal(catalog.references.get('opencv').path, 'notes/liunx-c-工程化/12-opencv实战导读/');
  assert.equal(catalog.references.get('testing').path, 'notes/现代c-实践/17-测试-调试与sanitizer工具链/');
  assert.equal(catalog.references.get('onnx').path, 'notes/liunx-c-工程化/5-onnx模型导出与部署优化/');
  assert.ok(catalog.references.get('handoff').content.includes('/' + catalog.references.get('roi').path));
  assert.ok(catalog.references.get('toolchain').content.includes('/' + catalog.references.get('allocation').path));
});

test('the network services bookmark keeps all four articles inside the Linux series', () => {
  const [map, index] = generators.get('engineering-notebook')({ data, posts: { toArray: () => posts } })
    .map(page => page.data.content);
  assert.match(map, /id="network-services" href="\/articles\/#network-services"/);
  const section = index.split('id="linux-server"')[1].split('</section>')[0];
  assert.match(section, /href="#network-services"/);
  const practice = section.split('id="network-services"')[1].split('<h3')[0];
  for (const key of ['protocol', 'async', 'proxy', 'sse']) {
    const post = catalog.references.get(key);
    assert.ok(post.path.startsWith('notes/网络服务实战/'));
    assert.ok(practice.includes('href="/' + post.path + '"'));
    assert.match(notebook.seriesNavigation(post, catalog), /href="\/articles\/#linux-server"/);
  }
});

test('retired category pages link to the new index without replacing live pagination', async () => {
  const [, index] = generators.get('engineering-notebook')({ data, posts: { toArray: () => posts } })
    .map(page => page.data.content);
  const generate = filters.get('after_generate');
  const route = new Map();
  await generate.call({ config: {}, route });
  assert.equal(route.size, 15);
  for (const [file, page] of route) {
    assert.ok(file.startsWith('categories/学习/'));
    const [, anchor] = page.match(/href="\/articles\/#([a-z0-9-]+)"/);
    assert.ok(page.includes(`http-equiv="refresh" content="0; url=/articles/#${anchor}"`));
    assert.ok(index.includes(`id="${anchor}"`), file);
  }
  assert.ok(route.get('categories/学习/网络服务实战/index.html').includes('/articles/#network-services'));
  const current = 'categories/学习/Linux-与-C-工程化/page/3/index.html';
  route.set(current, 'new posts');
  await generate.call({ config: {}, route });
  assert.equal(route.get(current), 'new posts');
});

test('RK3588 chapters have stable links, a separate series and a working return route', () => {
  const board = catalog.groups.get('RK3588');
  assert.deepEqual(board.map(post => post.series_order), Array.from({ length: 27 }, (_, i) => i));
  assert.equal(board[0].path, 'notes/rk3588/');
  const [map, index] = generators.get('engineering-notebook')({ data, posts: { toArray: () => posts } })
    .map(page => page.data.content);
  assert.ok(map.includes(`7 个主专题 · ${catalog.ordered.length - board.length} 篇工程笔记`));
  assert.ok(map.includes(`全站 ${posts.length} 篇笔记`));
  assert.match(map, /href="\/notes\/rk3588\/"/);
  assert.equal((index.match(/class="article-index-row"/g) || []).length, catalog.ordered.length);
  assert.equal((index.match(/class="article-index-chapter" id="rk3588-/g) || []).length, 6);
  for (let i = 1; i <= 6; i++) {
    assert.ok(map.includes(`href="/articles/#rk3588-0${i}"`));
    assert.ok(index.includes(`id="rk3588-0${i}"`));
  }
  for (const post of board) {
    assert.ok(index.includes(`href="/${post.path}"`));
    assert.match(notebook.seriesNavigation(post, catalog), /href="\/articles\/#rk3588"/);
  }
});

test('Model Lab reading path, series and case links resolve to the same published notes', () => {
  const [map, index] = generators.get('engineering-notebook')({ data, posts: { toArray: () => posts } })
    .map(page => page.data.content);
  assert.match(index, /href="#rag-practice"/);
  assert.match(index, /id="rag-practice">Model Lab · RAG 工程实践/);
  const keys = ['rag', 'acceptance', 'retrieval', 'agent', 'streams', 'router', 'generation', 'serving'];
  const ai = catalog.groups.get('AI模型开发');
  const practice = [ai[0], ...ai.slice(22, 29)];
  const pages = index.split('id="rag-practice"')[1].split('<h3')[0];
  keys.forEach((key, i) => {
    const post = catalog.references.get(key);
    assert.equal(practice[i], post);
    assert.equal(notebook.displayOrder(post), i === 0 ? '00' : String(i + 21));
    assert.ok(pages.includes('href="/' + post.path + '"'));
    assert.ok(Object.values(data.rag.sources).includes('/' + post.path));
  });
  for (const [, key] of notebook.LEARNING_PATHS['ai-model']) {
    assert.ok(map.includes('href="/' + catalog.references.get(key).path + '"'));
  }
});

test('article and navigation arrows remain small unfilled strokes without the stylesheet', () => {
  const examples = generators.get('engineering-notebook')({ data, posts: { toArray: () => posts } })
    .map(page => page.data.content);
  examples.push(notebook.seriesNavigation(catalog.references.get('agent'), catalog));
  for (const html of examples) {
    const icons = html.match(/<svg [^>]+>/g) || [];
    assert.ok(icons.length > 1);
    for (const icon of icons) {
      assert.match(icon, /width="24" height="20"/);
      assert.match(icon, /fill="none" stroke="currentColor"/);
    }
  }
});

test('first and last posts have only a valid in-series neighbor', () => {
  for (const group of catalog.groups.values()) {
    const first = notebook.seriesNeighbors(group[0], catalog);
    const last = notebook.seriesNeighbors(group.at(-1), catalog);
    assert.equal(first.previous, null);
    assert.equal(first.next, group[1]);
    assert.equal(last.next, null);
    assert.equal(last.previous, group.at(-2));
    assert.match(notebook.seriesNavigation(group[0], catalog), /第 1 篇，共/);
    assert.doesNotMatch(notebook.seriesNavigation(group.at(-1), catalog), /<small>下一篇<\/small>/);
  }
});

test('learning routes and editorial recommendations resolve, with no duplicate or neighboring recommendations', () => {
  for (const steps of Object.values(notebook.LEARNING_PATHS)) {
    for (const [, key] of steps) assert.ok(catalog.references.has(key), key);
  }
  for (const post of catalog.ordered) {
    const related = notebook.recommendedPosts(post, catalog);
    const { previous, next } = notebook.seriesNeighbors(post, catalog);
    assert.ok(related.length <= 3);
    assert.equal(new Set(related.map(item => item.path)).size, related.length);
    assert.ok(related.every(item => item.path !== post.path && item.path !== previous?.path && item.path !== next?.path));
  }
  const ctestRelated = notebook.recommendedPosts(catalog.references.get('ctest'), catalog);
  assert.equal(ctestRelated[0], catalog.references.get('sanitizer'));
  assert.equal(ctestRelated[1], catalog.references.get('cmake'));
  assert.equal(ctestRelated[2], catalog.references.get('logging'));
  assert.equal(notebook.seriesNeighbors(catalog.references.get('ctest'), catalog).next, catalog.references.get('testing'));
  assert.equal(notebook.shortTitle(catalog.references.get('ctest')), 'TEST() 明明写了，为什么 CTest 却说没有测试？');
});

test('unrelated articles receive no filler recommendation', () => {
  const unrelated = { source: '_posts/现代C++实践/unrelated.md', path: 'unrelated/', title: '无共同知识点', content: '' };
  const extended = notebook.buildCatalog([...posts, unrelated]);
  assert.deepEqual(notebook.recommendedPosts(unrelated, extended), []);
});

test('knowledge-map topics link to their existing project practices', () => {
  const pages = generators.get('engineering-notebook')({ data, posts: { toArray: () => posts } });
  const map = pages.find(page => page.path === 'archives/index.html').data.content;
  const projectSource = projectPages(data, renderTemplate).find(page => page.path === 'projects/index.html').data.content;
  const expected = {
    'modern-cpp': 'libevent-chat-server',
    'parallel-cpp': 'yolo-tracking-service',
    'linux-server': 'libevent-chat-server',
    'cpp-engineering': 'yolo-tracking-service',
    'ai-model': 'rag-agent-platform',
    'opencv-vision': 'screw-metrology',
    'fighting-netcode': 'fighting-authoritative-server'
  };
  assert.equal((map.match(/class="knowledge-project"/g) || []).length, 7);
  for (const [topic, project] of Object.entries(expected)) {
    const row = map.match(new RegExp(`<section class="knowledge-row" id="${topic}">([\\s\\S]*?)</section>`));
    assert.ok(row, topic);
    assert.match(row[1], new RegExp(`class="knowledge-project" href="/projects/#${project}"`));
    assert.match(projectSource, new RegExp(`id="${project}"`));
  }
});

test('mobile article contents reuse H2/H3 IDs without numbering or auto-expansion', () => {
  const render = helpers.get('engineering_mobile_toc');
  const post = { content: '<h1 id="title">文章</h1><h2 id="queue">1. 队列</h2><h3 id="队列-退出">1.1 退出 &amp; 回收</h3><h4 id="detail">细节</h4>' };
  const output = render.call({ is_post: () => true, toc }, post);
  assert.match(output, /^<details class="engineering-mobile-toc"><summary>本篇目录<\/summary>/);
  assert.match(output, /class="toc-item toc-level-2"/);
  assert.match(output, /class="toc-item toc-level-3"/);
  assert.match(output, /退出 &amp; 回收/);
  assert.doesNotMatch(output, / open|toc-number|href="#title"|href="#detail"/);
  for (const [, encodedId] of output.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(post.content.includes(`id="${decodeURIComponent(encodedId)}"`), encodedId);
  }
  assert.equal((output.match(/class="toc-link"/g) || []).length, 2);
});

test('mobile article contents are absent on pages and articles without eligible headings', () => {
  const render = helpers.get('engineering_mobile_toc');
  const context = { is_post: () => true, toc };
  assert.equal(render.call({ ...context, is_post: () => false }, { content: '<h2 id="page">页面</h2>' }), '');
  assert.equal(render.call(context, { toc: { enable: false }, content: '<h2 id="disabled">关闭目录</h2>' }), '');
  assert.equal(render.call(context, { content: '<h1 id="title">文章</h1><p>正文</p>' }), '');
  assert.equal(render.call(context, {}), '');
});

test('series footer and article index link selected fields directly to their case studies', () => {
  const index = generators.get('engineering-notebook')({ data, posts: { toArray: () => posts } })
    .find(page => page.path === 'articles/index.html').data.content;
  assert.equal((index.match(/class="practice-link"/g) || []).length, 8);
  const withProjects = notebook.buildCatalog(posts, data.homepage.projects);
  for (const [series, href] of [['RK3588', '/projects/rk3588/'], ['AI模型开发', '/projects/rag/'], ['实时竞技游戏开发', '/projects/fighting/']]) {
    const post = withProjects.groups.get(series)[0];
    const footer = notebook.seriesNavigation(post, withProjects);
    for (const html of [footer, index]) assert.ok(html.includes(`class="practice-link" href="${href}"`));
  }
});

test('inline code delimiters are stripped from rendered titles without changing source text or paths', () => {
  const post = { title: '理解 `std::move` 的语义', source: '_posts/notes/file.md', path: 'notes/old/', content: '正文 `std::move`' };
  filters.get('before_post_render')(post);
  assert.equal(post.title, '理解 std::move 的语义');
  assert.equal(post.content, '正文 `std::move`');
  assert.equal(post.path, 'notes/old/');
});

test('normalizes only doubled note URLs in search XML and leaves unrelated resources intact', async () => {
  const { Readable } = require('node:stream');
  const generate = filters.get('after_generate');
  const before = '<url>//notes/engine/</url><url>/notes/other/</url><url>//example.org/</url><content><![CDATA[2026&#x2F;05]]></content>';
  const writes = [];
  const route = {
    get: () => Readable.from([Buffer.from(before)]),
    set: (file, value) => writes.push([file, value])
  };
  for (const path of ['search.xml', 'search.json', undefined]) {
    await generate.call({ config: { search: { path } }, route });
  }
  assert.deepEqual(writes, [['search.xml', before.replace('//notes/', '/notes/').replace('&#x2F;', '/')]]);
});

test('article project and architecture links work on previews without changing examples or other hosts', () => {
  const render = filters.get('after_post_render');
  const site = 'https://example.org';
  const fixed = '<code>href="https://example.org/projects/"</code><a href="https://x.example.org/assets/p.png">图</a>';
  const sample = root => '<a href="' + root + '/projects/rag/#rag-diagram">项目</a>' +
    '<a href="' + root + '/assets/plot.png" data-zoom><img src="' + root + '/assets/plot.webp"></a>' + fixed;
  const post = { source: '_posts/notes/file.md', content: sample(site) };
  const context = { config: { url: site + '/' } };
  render.call(context, post);
  assert.equal(post.content, sample(''));
  const hasPlots = helpers.get('engineering_has_plots');
  assert.equal(hasPlots.call({ is_post: () => true }, post), true);
  assert.equal(hasPlots.call({ is_post: () => false }, post), false);
  assert.equal(hasPlots.call({ is_post: () => true }, { content: '<img src="other.jpg">' }), false);
  const page = { source: 'projects/index.md', content: sample(site) };
  render.call(context, page);
  assert.equal(page.content, sample(site));
});

test('old RAG citations keep their historical revision and path when the repository is renamed', () => {
  const prefix = 'https://github.com/ChutianDuan/' + 'Repo/blob/';
  const target = data.homepage.projects.find(p => p.id === 'rag').source + '/blob/';
  const filename = '0771a82d698eb155b110653dc5e97831ef3ca46e/README.md';
  const post = { content: '<a href="' + prefix + filename + '">源码</a><code>' + prefix + '</code>' };
  filters.get('after_post_render').call({ locals: { get: () => data } }, post);
  assert.equal(post.content, '<a href="' + target + filename + '">源码</a><code>' + prefix + '</code>');
});

test('protects display and inline TeX before Markdown without transforming code', () => {
  const render = filters.get('before_post_render');
  const fenced = '```sh\n$$ test $$\n```';
  const inline = '`$HOME$\x60';
  const code = { source: '_posts/example.md', content: fenced + '\n\n' + inline };
  const content = code.content;
  render(code);
  assert.equal(code.content, content);
  assert.equal(code.mathjax, undefined);

  const article = { source: '_posts/equations.md', content: "\\[\nW' = W + \\Delta W\n\\]\n\n其中 $C_i$ 和 \\(W\\)\n\n" + content };
  render(article);
  assert.equal(article.mathjax, true);
  assert.ok(article.content.includes('<div class="note-math">\\[\nW&#39; = W + \\Delta W\n\\]</div>'));
  assert.ok(article.content.includes('<span class="note-math">$C_i$</span>'));
  assert.ok(article.content.includes('<span class="note-math">\\(W\\)</span>'));
  assert.ok(article.content.endsWith(content));
});
