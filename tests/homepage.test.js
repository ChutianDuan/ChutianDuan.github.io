'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { data, render } = require('./portfolio-fixture');

global.hexo = { extend: { generator: { register() {} } } };
const { homepagePage } = require('../scripts/homepage');
delete global.hexo;

const home = data.homepage;
const page = () => homepagePage(structuredClone(data), render);

test('homepage is one NexT page with a single heading and no article TOC', () => {
  const output = page();
  assert.equal(output.path, 'index.html');
  assert.deepEqual(output.layout, ['page']);
  assert.equal(output.data.header, false);
  assert.equal(output.data.sidebar, false);
  assert.equal(output.data.toc.enable, false);
  assert.equal((output.data.content.match(/<h1\b/g) || []).length, 1);
  assert.equal((output.data.content.match(/src="\/assets\/portfolio\/homepage\.js(?:\?[^\"]+)?"/g) || []).length, 1);
});

test('panels, tabs and script-free links follow the same numbered project order', () => {
  const html = page().data.content;
  const order = ['rk3588', 'rag', 'fighting', 'chat', 'screw'];
  const numbered = order.map((id, i) => [id, '0' + (i + 1)]);
  assert.deepEqual(home.projects.map(item => item.id), order);
  const pairs = pattern => [...html.matchAll(pattern)].map(match => match.slice(1));
  assert.deepEqual(pairs(/id="showcase-panel-([^"]+)"[^>]*>[\s\S]*?class="showcase-index">(\d+) \/ 05</g), numbered);
  assert.deepEqual(pairs(/id="showcase-tab-([^"]+)"[^>]*>\s*<span class="showcase-tab-index">(\d+)</g), numbered);
  const links = html.match(/<noscript>([\s\S]+?)<\/noscript>/)[1];
  assert.deepEqual([...links.matchAll(/href="([^"]+)"/g)].map(match => match[1]),
    home.projects.map(item => item.href || '/projects/#' + item.anchor));
});

test('five projects keep their exact slogans, anchors, sources and tab-panel relationships', () => {
  const html = page().data.content;
  assert.equal(home.projects.length, 5);
  assert.equal((html.match(/role="tabpanel"/g) || []).length, 5);
  assert.equal((html.match(/role="tab"/g) || []).length, 5);
  for (const project of home.projects) {
    assert.ok(html.includes(project.name), project.name);
    assert.ok(project.slogan.every(line => html.includes(line)), project.id);
    assert.ok(html.includes(`href="${project.href || '/projects/#' + project.anchor}"`), project.id);
    assert.ok(html.includes(`href="${project.source}"`), project.source);
    assert.ok(html.includes(`aria-controls="showcase-panel-${project.id}"`));
    assert.ok(html.includes(`aria-labelledby="showcase-tab-${project.id}"`));
    const cover = project.cover || project.id;
    assert.ok(html.includes(`/assets/portfolio/covers/${cover}-480.webp 480w`));
    assert.ok(html.includes(`/assets/portfolio/covers/${cover}-960.webp 960w`));
  }
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size);
});

test('the RK panel is initially readable and other panels remain hidden until selected', () => {
  const html = page().data.content;
  for (const [index, project] of home.projects.entries()) {
    const panel = html.match(new RegExp(`<section[^>]*id="showcase-panel-${project.id}"[^>]*>`))?.[0];
    assert.ok(panel, project.id);
    assert.equal(/\shidden(?:\s|>)/.test(panel), index !== 0);
  }
  assert.match(html, /<noscript>[\s\S]*?class="showcase-project-links"[\s\S]*?<\/noscript>/);
  assert.match(html, /class="showcase-rail"[^>]*\shidden/);
});

test('the RK cover and introduction describe pedestrian association before the dual replay conditions', () => {
  const html = page().data.content;
  const panel = html.match(/<section[^>]+id="showcase-panel-rk3588"[^>]*>([\s\S]*?)<\/section>/)[1];
  assert.match(panel, /双摄像头，[\s\S]*跨镜跟踪同一目标。/);
  assert.match(panel, /YOLO.*行人.*OSNet.*外观特征.*全局 ID/);
  assert.match(panel, /rk3588-dual-960\.webp[^>]*alt="[^"]*行人"/);
  assert.match(panel, /查看专题[\s\S]*双路检测合计[\s\S]*双路同源 MJPEG 回放/);
});

test('three case studies share measurements and immutable sources on the five-project homepage', () => {
  const changed = structuredClone(data);
  const rk = changed.measurements.rk3588;
  const rag = changed.measurements.rag;
  rk.schedule['共享 · OSNet 开'].detection_fps = 51.47;
  rag.rankings.lora['Recall@1'] = 0.9;
  const output = homepagePage(changed, render).data.content;
  assert.match(output, /51\.47 <small>FPS/);
  assert.ok(output.includes((Math.round(0.9 * rag.queries) / rag.queries * 100).toFixed(2) + '%'));
  for (const [id, key] of [['rk3588', 'pipeline'], ['rag', 'training']]) {
    assert.ok(output.includes('/blob/' + changed.measurements[id].revision + '/' + changed[id].sources[key]));
  }
  assert.equal((output.match(/class="project-numbers"/g) || []).length, 3);
  assert.equal((output.match(/class="experiment-note"/g) || []).length, 3);
  assert.equal((output.match(/class="showcase-tags"/g) || []).length, 2);
  assert.equal((output.match(/fetchpriority="high"/g) || []).length, 1);
  assert.doesNotMatch(output, /\/ChutianDuan\/Repo\b|单路回放基准|查看详情/);
});
