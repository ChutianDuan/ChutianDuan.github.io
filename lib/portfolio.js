'use strict';

const number = value => Number.isFinite(value) ? value.toLocaleString('en-US') : '未测试';
const fixed = (value, places = 2) => Number.isFinite(value) ? value.toFixed(places) : '未测试';
const percent = value => Number.isFinite(value) ? fixed(value * 100) + '%' : '未测试';
const sum = values => values.reduce((total, value) => total + value, 0);

function description(project, profile, results) {
  const sources = {};
  for (const [key, file] of Object.entries(profile.sources)) {
    sources[key] = /^(https:\/\/|\/)/.test(file) ? file : `${project.source}/blob/${results.revision}/${file}`;
  }
  return { ...project, ...profile, ...results, sources };
}

function projectList(home) {
  return home.projects.map((project, index) => ({
    ...project,
    displayNumber: String(index + 1).padStart(2, '0'),
    href: project.href || '/projects/#' + project.anchor
  }));
}

function portfolio(data) {
  const { homepage: home, measurements } = data;
  if (!home?.projects?.length || !measurements?.rk3588 || !measurements?.rag || !data.netcode) {
    throw new Error('Missing project catalog or measurements in source/_data');
  }
  const projects = projectList(home);
  const projectById = id => projects.find(project => project.id === id);
  const rk = description(projectById('rk3588'), data.rk3588, measurements.rk3588);
  const rag = description(projectById('rag'), data.rag, measurements.rag);
  const fighting = description(projectById('fighting'), data.fighting, data.netcode);
  const load = fighting.udp.find(row => row.rooms === 64);
  if (!load) throw new Error('Missing 64-room UDP comparison');
  const reduction = (before, after) => Number.isFinite(before) && before > 0 && Number.isFinite(after)
    ? fixed(100 * (1 - after / before), 1) + '%' : '未测试';
  const shared = rk.schedule['共享 · OSNet 开'];
  const dedicated = rk.schedule['独占 · OSNet 开'];
  if (!shared || !dedicated) throw new Error('Missing dual replay measurements with OSNet');

  // Each query has exactly one labelled positive. Recover integer counts before rounding percentages.
  const stages = ['base', 'stage1', 'lora'];
  const rankingMetrics = ['Recall@1', 'Recall@5', 'Recall@10', 'MRR@10', 'NDCG@10', 'triplet'];
  const rankings = rankingMetrics.map(key => {
    const rate = key.startsWith('Recall') || key === 'triplet';
    const scores = stages.map(id => rag.rankings[id][key]);
    const hits = scores.map(value => Number.isFinite(value) ? Math.round(value * rag.queries) : null);
    const values = scores.map((value, i) => rate && hits[i] != null ? hits[i] / rag.queries : value);
    const difference = values.every(Number.isFinite) ? values[2] - values[0] : null;
    return {
      key, hits, values, label: key === 'triplet' ? '三元组准确率' : key,
      display: values.map(value => rate ? percent(value) : fixed(value, 4)),
      gain: difference == null ? '未测试' : (difference > 0 ? '+' : '') + (rate ? fixed(100 * difference) : fixed(difference, 4)),
      unit: rate ? '个百分点' : ''
    };
  });
  const highlights = {
    rk3588: {
      stats: [['双路检测合计', fixed(shared.detection_fps), 'FPS'], ['检测 P99', fixed(shared.detection_p99_ms), 'ms']],
      condition: rk.condition, report: rk.sources.pipeline
    },
    rag: {
      stats: [['微调后 Recall@1', rankings[0].display[2]], ['较基座提升', rankings[0].gain, '个百分点']],
      condition: `KaLM-Embedding-0.5B · DuReader 弱监督复评，${number(rag.queries)} 条查询、${number(rag.candidates)} 篇去重候选。验证集参与选点。`,
      report: rag.sources.training
    },
    fighting: {
      stats: [['整轮工作 P99', fixed(load.v7.p99, 3), 'ms'], ['双向载荷降幅', reduction(load.v6.payload, load.v7.payload)]],
      condition: fighting.condition, report: fighting.sources.report
    }
  };
  return { home, projects, highlights, rk, rag, fighting, reduction, shared, dedicated, rankings, fixed, percent, number, sum };
}

module.exports = { portfolio, projectList };
