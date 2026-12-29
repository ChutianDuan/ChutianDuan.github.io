'use strict';

const path = require('node:path');
const { portfolio } = require('../lib/portfolio');

function projectPages(data, render) {
  const context = portfolio(data);
  const { projects, rk, rag, fighting } = context;
  const byId = new Map([
    [rk.id, { ...rk, template: 'detail' }],
    [rag.id, { ...rag, template: 'rag' }],
    [fighting.id, { ...fighting, template: 'fighting' }]
  ]);
  // Follow the homepage catalog for both the directory and the next-study links.
  const studies = projects.map(item => byId.get(item.id)).filter(Boolean);
  const others = projects.filter(item => !byId.has(item.id));
  return [
    { href: '/projects/', name: '项目', summary: context.home.description, template: 'index' },
    ...studies
  ].map(project => ({
    path: project.href.slice(1) + 'index.html',
    layout: ['page'],
    data: {
      title: project.name,
      description: project.summary,
      __page: true,
      portfolio: true,
      header: false,
      sidebar: false,
      toc: { enable: false },
      comments: false,
      content: render({ path: path.join(__dirname, '../templates/projects', project.template + '.ejs') },
        { ...context, studies, others, project })
    }
  }));
}

hexo.extend.generator.register('project-pages', locals => projectPages(
  locals.data,
  (template, data) => hexo.render.renderSync(template, data)
));

module.exports = { projectPages };
