'use strict';

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const ejsRenderer = require('hexo-renderer-ejs/lib/renderer');

const data = Object.fromEntries(['homepage', 'rk3588', 'rag', 'fighting'].map(key => [
  key, yaml.load(fs.readFileSync(path.join(__dirname, '../source/_data', key + '.yml'), 'utf8'))
]));
data.netcode = require('../source/_data/netcode.json');
data.measurements = require('../source/_data/measurements.json');

function render(template, locals) {
  return ejsRenderer({ ...template, text: fs.readFileSync(template.path, 'utf8') }, locals);
}

module.exports = { data, render };
