'use strict';

const path = require('node:path');
const { portfolio } = require('../lib/portfolio');

function homepagePage(data, render) {
  const context = portfolio(data);
  return {
    path: 'index.html',
    layout: ['page'],
    data: {
      title: context.home.title,
      description: context.home.description,
      __page: true,
      portfolio: true,
      header: false,
      sidebar: false,
      toc: { enable: false },
      comments: false,
      content: render({ path: path.join(__dirname, '../templates/homepage.ejs') }, context)
    }
  };
}

hexo.extend.generator.register('homepage', locals => [homepagePage(
  locals.data,
  (template, data) => hexo.render.renderSync(template, data)
)]);

module.exports = { homepagePage };
