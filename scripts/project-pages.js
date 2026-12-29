'use strict';

const path = require('node:path');
const { portfolio } = require('../lib/portfolio');

function projectPages(data, render) {
  const context = portfolio(data);
  const { rk, rag, fighting } = context;
  return [
    { href: '/projects/', name: '项目', summary: context.home.description, template: 'index' },
    { ...rk, template: 'detail' },
    { ...rag, template: 'rag' },
    { ...fighting, template: 'fighting' }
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
        { ...context, project })
    }
  }));
}

hexo.extend.generator.register('project-pages', locals => projectPages(
  locals.data,
  (template, data) => hexo.render.renderSync(template, data)
));

module.exports = { projectPages };
