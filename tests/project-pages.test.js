'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { data, render } = require('./portfolio-fixture');
const { portfolio } = require('../lib/portfolio');

global.hexo = { extend: { generator: { register() {} } } };
const { projectPages } = require('../scripts/project-pages');
const { homepagePage } = require('../scripts/homepage');
delete global.hexo;

const pages = (input = structuredClone(data)) => projectPages(input, render);
const [index, vision, lab, game] = pages().map(page => page.data.content);

test('directory and all three studies are unique NexT pages, with no article sidebar or automatic TOC', () => {
  const output = pages();
  assert.deepEqual(output.map(page => page.path), ['projects/index.html', 'projects/rk3588/index.html', 'projects/rag/index.html', 'projects/fighting/index.html']);
  for (const page of output) {
    assert.deepEqual(page.layout, ['page']);
    assert.equal(page.data.sidebar, false);
    assert.equal(page.data.toc.enable, false);
    assert.equal(page.data.header, false);
    assert.equal(page.data.portfolio, true);
    assert.equal((page.data.content.match(/<h1\b/g) || []).length, 1);
    assert.equal((page.data.content.match(/src="\/assets\/portfolio\/projects\.js"/g) || []).length, 1);
    assert.doesNotMatch(page.data.content, /<details\b|<summary\b|accordion|show.more|ChutianDuan\/Repo\b|undefined|NaN|Infinity/i);
  }
});

test('three studies precede the other projects and the footer cycles through the catalog', () => {
  const anchors = ['yolo-tracking-service', 'rag-agent-platform', 'fighting-authoritative-server', 'libevent-chat-server', 'screw-metrology'];
  const rows = [...index.matchAll(/<article\b[^>]* id="([^"]+)"[^>]*>[\s\S]*?class="project-count">(\d+)</g)];
  assert.deepEqual(rows.map(match => match.slice(1)), anchors.map((id, i) => [id, '0' + (i + 1)]));
  const other = index.split('id="other-projects"')[1];
  assert.ok(other.includes('id="libevent-chat-server"') && !other.includes('id="fighting-authoritative-server"'));

  function checkOrder(input) {
    const [directory, ...studies] = pages(input).map(page => page.data.content);
    const ordered = input.homepage.projects.filter(item => item.href);
    const nav = directory.match(/<nav aria-label="跳转到项目">([\s\S]+?)<\/nav>/)[1];
    assert.deepEqual([...nav.matchAll(/href="#([^"]+)"/g)].map(match => match[1]),
      [...ordered.map(item => item.anchor), 'other-projects']);
    assert.deepEqual([...directory.matchAll(/<article class="project-feature" id="([^"]+)"/g)].map(match => match[1]),
      ordered.map(item => item.anchor));
    for (const [i, study] of studies.entries()) {
      const footer = study.match(/<nav class="case-footer"[^>]*>([\s\S]+?)<\/nav>/)[1];
      const next = ordered[(i + 1) % ordered.length];
      assert.ok(study.includes('id="' + ordered[i].id + '-diagram"'));
      const target = next.id + '-project';
      assert.ok(footer.includes('href="' + next.href + '#' + target + '">' + next.name));
      assert.ok(studies[(i + 1) % studies.length].includes('id="' + target + '"'));
    }
  }
  checkOrder(data);
  const changed = structuredClone(data);
  const projects = changed.homepage.projects;
  [projects[1], projects[2]] = [projects[2], projects[1]];
  checkOrder(changed);
});

test('five stable project anchors and all deep links remain available without JavaScript', () => {
  for (const evidence of ['socketpair', '背压', '回滚', '亚像素', 'CSV', 'Chronos Workspace']) assert.ok(index.includes(evidence), evidence);
  for (const [key, html] of [['rk3588', vision], ['rag', lab], ['fighting', game]]) {
    for (const [anchor] of data[key].sections) {
      assert.ok(index.includes(`href="/projects/${key}/#${anchor}"`));
      assert.ok(html.includes(`href="#${anchor}"`));
      assert.ok(html.includes(`class="case-section" id="${anchor}"`));
    }
    const revision = (key === 'fighting' ? data.netcode : data.measurements[key]).revision;
    assert.match(revision, /^[a-f0-9]{40}$/);
    assert.ok(html.includes('/blob/' + revision + '/' + data[key].sources.diagram));
    assert.ok(html.includes('id="' + key + '-diagram"'));
    assert.ok(html.includes('href="#' + key + '-diagram"'));
  }
  assert.match(vision, /id="rk-tools"[\s\S]*href="\/tools\/camera-calibration\.html" download/);
  assert.ok(index.includes('href="/projects/fighting/#fighting-diagram"'));
});

test('older VisionTrack bookmarks reach their chapter links and the corresponding case content', () => {
  const shared = [
    'rk-project-title', 'rk-baseline', 'rk-camera-title', 'rk-accuracy-title', 'rk-tools-title',
    ...['architecture', 'benchmark', 'cross-camera', 'journal', 'scheduling', 'sources'].map(key => 'rk-' + key + '-title'),
    ...Array.from({ length: 5 }, (_, i) => 'rk-journal-entry-' + i)
  ];
  for (const id of shared) {
    assert.ok(index.includes(`id="${id}"`), id);
    assert.ok(vision.includes(`id="${id}"`), id);
  }
  for (const [section, aliases] of Object.entries(data.rk3588.directoryAliases)) {
    const link = index.split(`href="/projects/rk3588/#${section}"`)[1].split('</a>')[0];
    const content = vision.split(`class="case-section" id="${section}"`)[1].split('</section>')[0];
    for (const id of aliases) {
      assert.ok(link.includes(`id="${id}"`) && content.includes(`id="${id}"`), id);
    }
  }
  assert.ok(index.includes('id="other-projects-title"'));
  assert.ok(vision.includes('id="rk-input-contract-title"'));
  assert.ok(vision.includes('id="rk-metric-explanation-title"'));
});

test('project previews use the original diagrams with contextual screenshots inside the studies', () => {
  assert.doesNotMatch(index, /\/workbench\//);
  const features = [...index.matchAll(/<article class="project-feature"[^>]*>([\s\S]*?)<\/article>/g)];
  assert.equal(features.length, 3);
  for (const [i, key] of ['rk3588', 'rag', 'fighting'].entries()) {
    const feature = features[i][1];
    const { path, preview } = data[key].diagram;
    assert.ok(feature.includes('href="' + path + '.png" data-zoom'));
    assert.ok(feature.includes('src="' + path + '-' + preview + '.webp"'));
    const start = feature.indexOf('id="' + key + '-diagram"');
    assert.ok(start > 0 && start < feature.indexOf('class="project-results"'));
    assert.ok(feature.includes(i ? 'loading="lazy"' : 'loading="eager"'));
  }
  const hero = vision.split('</header>')[0];
  assert.match(hero, /id="rk3588-diagram"/);
  assert.doesNotMatch(hero, /\/workbench\//);
  assert.equal((vision.match(/id="rk3588-diagram"/g) || []).length, 1);
});

test('the public screenshots and all project diagrams are backed by local files with reserved image sizes', () => {
  const assets = new Set();
  for (const html of [index, vision, lab, game]) {
    for (const [, file, width, height] of html.matchAll(/<img src="([^"]+)"[^>]*?width="(\d+)" height="(\d+)"/g)) {
      assert.equal(fs.existsSync(path.join(__dirname, '../source', file)), true, file);
      if (file.endsWith('.png')) {
        const png = fs.readFileSync(path.join(__dirname, '../source', file));
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Number(width), Number(height)], file);
      }
      assets.add(file);
    }
    for (const [, file] of html.matchAll(/href="(\/assets\/[^"]+)" data-zoom/g)) {
      assert.equal(fs.existsSync(path.join(__dirname, '../source', file)), true, file);
    }
  }
  assert.equal((lab.match(/-mobile\.png" data-zoom data-caption=/g) || []).length, 3);
  assert.equal([...assets].filter(file => file.includes('/workbench/')).length, 10);
  for (const key of ['rk3588', 'rag', 'fighting']) {
    const { path: name, preview, width, height } = data[key].diagram;
    const png = fs.readFileSync(path.join(__dirname, '../source', name + '.png'));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [width, height]);
    for (const size of [960, preview]) {
      const webp = fs.readFileSync(path.join(__dirname, '../source', name + '-' + size + '.webp'));
      assert.equal(webp.subarray(8, 12).toString(), 'WEBP');
      assert.ok(webp.length < 512 * 1024);
    }
  }
});

test('replay, real capture, single frame accuracy and cross-camera identity evidence remain distinct', () => {
  assert.match(vision, /双路同源 MJPEG 回放[\s\S]*全局 ID[\s\S]*512 维[\s\S]*WILDTRACK/);
  for (const text of ['DMA-BUF', 'MPP × 2', '独立 NV12 池', '单路 YUYV', '各自 Context', '释放租约', '单台 USB 实摄', '逐帧召回', '标注帧覆盖', '4,400 框', '原理示意']) {
    assert.ok(vision.includes(text), text);
  }
  assert.equal((vision.match(/class="pipeline-diagram/g) || []).length, 2);
  for (const name of ['shared', 'dedicated']) {
    const mode = data.rk3588.schedules[name];
    assert.equal(mode.lanes.length, 3);
    assert.ok(mode.lanes.every(lane => lane.length === mode.steps.length));
    assert.ok(vision.includes('data-view="' + name + '" data-steps'));
  }
  const { shared, dedicated, rk } = portfolio(data);
  assert.deepEqual([shared.detected_frames, dedicated.detected_frames, shared.valid_frames], [2407, 1833, 2408]);
  assert.equal(rk.soak.dual.frames.reduce((a, b) => a + b), 35935);
  assert.equal(rk.soak.single.frames.reduce((a, b) => a + b), 18003);
  assert.match(vision, /52\.125[\s\S]*0\.4707/);
  assert.match(vision, /39\.00%[\s\S]*27\.13%[\s\S]*10\.96%/);
});

test('Model Lab uses all and only the real recorded steps, with independent training and evaluation samples', () => {
  const { rag, rankings } = portfolio(data);
  assert.deepEqual(rankings[0].hits, [1260, 1420, 1528]);
  assert.deepEqual(rankings[0].display, ['72.96%', '82.22%', '88.48%']);
  assert.equal(rankings[0].gain, '+15.52');
  assert.equal(rankings[2].display[0], '98.20%');
  assert.deepEqual(rankings[5].display, ['75.97%', '91.08%', '91.08%']);
  assert.deepEqual(rag.training.map(t => [t.steps, t.loss.length, t.accuracy.length, t.learningRate.length]),
    [[5292, 105, 10, 105], [9677, 193, 19, 193]]);
  const plots = [...lab.matchAll(/<polyline class="plot-line" points="([^"]+)"/g)].map(m => m[1].split(' '));
  assert.deepEqual(plots.map(points => points.length), [105, 193, 10, 19, 105, 193]);
  assert.ok(plots.every(points => Number(points.at(-1).split(',')[0]) < 600));
  for (const txt of ['91.14%', '91.08%', '0.0083', '0.0063', '76,443', '531', '每条查询只认一个 BM25 正例', '验证集参与选点']) {
    assert.ok(lab.includes(txt), txt);
  }
});

test('Agent evidence is navigable both ways and the single- and dual-GPU reports keep separate units', () => {
  assert.equal(data.rag.agent.trace.length, 6);
  assert.match(lab, /大模型需求误分[\s\S]*8 \/ 30[\s\S]*0 \/ 30[\s\S]*0\.4712[\s\S]*0\.3333[\s\S]*37\.39[\s\S]*78\.06/);
  for (const [i, citation] of data.rag.agent.citations.entries()) {
    assert.ok(lab.includes(citation.excerpt));
    assert.ok(lab.includes(`href="#evidence-${i + 1}"`));
    assert.ok(lab.includes(`href="#answer-${i + 1}"`));
  }
  for (const term of ['knowledge_search', 'LanceDB', 'CrossEncoder', 'Drogon', 'Qwen3-Embedding-0.6B', 'kalm_local']) {
    assert.ok(lab.includes(term));
  }
  assert.match(lab, /Qwen3\.5-27B-FP8[\s\S]*P95 \/ s[\s\S]*Qwen2\.5-7B-Instruct[\s\S]*P50 \/ ms/);
});

test('measurements and revisions propagate across homepage, project index and matching study', () => {
  const changed = structuredClone(data);
  const { rk3588, rag } = changed.measurements;
  rk3588.schedule['共享 · OSNet 开'].detection_fps = 59.18;
  rag.rankings.lora['Recall@1'] = 1400 / rag.queries;
  rk3588.revision = 'c'.repeat(40);
  rag.revision = 'd'.repeat(40);
  changed.netcode.revision = 'e'.repeat(40);
  const load = changed.netcode.udp.find(row => row.rooms === 64);
  load.v7.p99 = 2.345;
  load.v7.payload = load.v6.payload / 4;
  const [directory, board, model, server] = pages(changed).map(page => page.data.content);
  const home = homepagePage(changed, render).data.content;
  for (const html of [home, directory, server]) {
    assert.ok(html.includes('2.345 <small>ms'));
    assert.ok(html.includes('75.0%'));
    assert.ok(html.includes(changed.fighting.condition));
    assert.ok(html.includes('/blob/' + changed.netcode.revision + '/docs/PERFORMANCE.md'));
  }
  for (const html of [home, directory, board]) {
    assert.ok(html.includes('59.18'));
    assert.ok(html.includes(rk3588.revision));
    assert.ok(html.includes(changed.rk3588.condition));
  }
  for (const html of [home, directory, model]) {
    assert.ok(html.includes('81.07%'));
    assert.ok(html.includes(rag.revision));
  }
});

test('Fighting separates its architecture, SDL state, replay evidence and workload boundaries', () => {
  const { prediction, recovery, matrix, process: processes } = data.netcode;
  assert.ok(index.includes('href="/assets/fighting/fighting-architecture.png" data-zoom'));
  assert.doesNotMatch(index, /v7-(debug|arena)\.png|netcode-flow|UPGRADE_REPORT/);
  assert.equal((game.match(/id="fighting-diagram"/g) || []).length, 1);
  assert.match(game, /fighting-architecture-1672\.webp[\s\S]*v7-debug\.png[\s\S]*v7-arena\.png/);
  assert.equal((game.match(/class="frame-trace"/g) || []).length, 2);
  assert.equal((game.match(/class="send-trace"/g) || []).length, 3);
  assert.equal((game.match(/class="load-plot"/g) || []).length, 4);
  assert.equal((game.match(/<tr data-mark=/g) || []).length, matrix.length + 3);
  assert.equal(prediction.actual, (prediction.total - prediction.hits) * prediction.lead);
  assert.equal(prediction.forced, prediction.total * prediction.lead);
  assert.deepEqual(recovery.map(r => [r.limit, r.off, r.on]), [[10,0,0],[28,0,0],[40,15,0],[56,20,0]]);
  assert.equal(processes[1].rooms, 256);
  assert.equal(processes[2].pause, 150);
  for (const value of ['15,000', '3,395', '77.4%', '7.4104', '1.2129', '1.855', '52.054',
    '1,209,024', '26,257', '26,281', '同进程 UDP 回环', '独立服务端', '最差完成超期率']) {
    assert.ok(game.includes(value), value);
  }
  for (const sha of data.netcode.builds) assert.ok(game.includes('/tree/' + sha));
  const changed = structuredClone(data);
  changed.netcode.udp.pop();
  assert.throws(() => pages(changed), /Missing 64-room UDP/);
});

test('missing metrics do not render zero bars or silently substitute a different experiment', () => {
  const changed = structuredClone(data);
  changed.measurements.rk3588.traffic.INT8.map50 = null;
  changed.measurements.rk3588.traffic['混合量化'].map50 = null;
  changed.measurements.rk3588.schedule['独占 · OSNet 开'].detection_fps = null;
  changed.measurements.rk3588.dual.FP16.global_idf1 = null;
  changed.measurements.rag.rankings.base['MRR@10'] = null;
  changed.measurements.rag.rankings.base['Recall@1'] = null;
  changed.measurements.rag.training[1].loss[0] = null;
  changed.netcode.udp.at(-1).v7.payload = null;
  for (const page of pages(changed).slice(1)) {
    assert.ok(page.data.content.includes('未测试'));
    assert.doesNotMatch(page.data.content, /NaN|Infinity|width:0\.00%|未测试%|未测试个百分点|mAP50 下降|开启 OSNet 后，共享模式|第一轮首位净增|损失从 /);
  }
  delete changed.measurements.rk3588.schedule['共享 · OSNet 开'];
  assert.throws(() => pages(changed), /Missing dual replay/);
});

test('all local section links and accessible SVG identifiers resolve without duplicates', () => {
  for (const page of pages()) {
    const html = page.data.content;
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(ids.length, new Set(ids).size, page.path);
    for (const [, href] of html.matchAll(/href="#([^"]+)"/g)) {
      assert.ok(ids.includes(decodeURIComponent(href)), href);
    }
    for (const [, labels] of html.matchAll(/aria-labelledby="([^"]+)"/g)) {
      assert.ok(labels.split(' ').every(id => ids.includes(id)), labels);
    }
  }
});

test('every SVG point and range label match a recorded sample at the original step', () => {
  const { rag, rk } = portfolio(data);
  const expected = [
    ...['loss', 'accuracy', 'learningRate'].flatMap((key, index) => rag.training.map((run, stage) => ({
      data: run[key], stride: index === 1 ? 500 : 50, end: run.steps,
      domain: [stage ? [0, .024] : [0, .1], [88, 92], stage ? [0, 3] : [0, 10]][index],
      factor: [1, 100, 100000][index], digits: [4, 2, 3][index], suffix: ['', '%', ' ×10⁻⁵'][index]
    }))),
    ...Object.values(rk.soak).map(run => ({
      data: run.p99, stride: 1, end: 10, domain: [60, 80], factor: 1, digits: 2, suffix: ' ms'
    }))
  ];
  const plots = [...(lab + vision).matchAll(/<figure class="sample-plot" data-plot data-samples="([^"]+)" data-stride="(\d+)" data-end="(\d+)"[^>]*>[\s\S]*?<polyline class="plot-line" points="([^"]+)"/g)];
  assert.equal(plots.length, expected.length);
  plots.forEach(([, labels, stride, end, line], index) => {
    const run = expected[index];
    const values = JSON.parse(labels.replace(/&(?:quot|#34);/g, '"'));
    const samples = run.data.map(n => n * run.factor);
    const min = Math.min(run.domain[0], ...samples);
    const max = Math.max(run.domain[1], ...samples);
    assert.deepEqual(values, samples.map(n => n.toFixed(run.digits) + run.suffix));
    assert.deepEqual([Number(stride), Number(end)], [run.stride, run.end]);
    const points = line.split(' ');
    assert.equal(points.length, values.length);
    points.forEach((point, i) => {
      const [x, y] = point.split(',').map(Number);
      assert.ok(Math.abs(x - (i + 1) * run.stride * 600 / run.end) < 0.006);
      assert.ok(Math.abs(y - (max - samples[i]) * 220 / (max - min)) < 0.006);
    });
  });
});
