'use strict';

const { text } = require('node:stream/consumers');
const path = require('node:path');
const { projectList } = require('../lib/portfolio');

const SERIES = [
  {
    key: '现代C++实践',
    label: '现代 C++ 实践',
    anchor: 'modern-cpp',
    description: '从对象构造和内存分配，到容器、接口设计、跨线程任务交接与协程。',
    chapters: { 0: '对象、所有权与内存', 7: '容器与接口设计', 11: '多态与设计模式', 14: '泛型与标准库', 18: '并发任务、网络与协程' }
  },
  {
    key: 'C++高性能与并行编程',
    label: 'C++ 高性能与并行编程',
    anchor: 'parallel-cpp',
    description: '先建立性能基线，再分析对象布局、访存与向量化，最后比较多线程和 GPU 的执行成本。',
    chapters: { 0: '性能基线与对象模型', 7: '单线程优化', 12: '并发与并行调度', 18: 'GPU 与仿真' }
  },
  {
    key: 'Linux网络编程与高性能服务器开发',
    label: 'Linux 网络编程与高性能服务器开发',
    anchor: 'linux-server',
    description: '从阻塞式 Echo 服务器到事件驱动、线程池、反向代理与流式转发。',
    chapters: { 0: '协议与 Socket', 5: 'I/O 与事件循环', 9: '进程与线程', 11: '网络服务实战', 14: '服务运行与排障' },
    practice: { start: 11, anchor: 'network-services', label: '网络服务实战', intro: 'protocol', introLabel: 'HTTP 与端口' }
  },
  {
    key: 'Linux与C++工程化',
    label: 'Linux 与 C++ 工程化',
    anchor: 'cpp-engineering',
    description: '沿六周工具链计划，练习编译与链接、自动化测试、系统调试、性能分析和容器部署。',
    chapters: { 0: '编译、构建与依赖', 4: '测试与调试', 7: '系统原理与性能分析', 10: '日志与部署' }
  },
  {
    key: 'AI模型开发',
    label: 'AI 模型开发',
    anchor: 'ai-model',
    description: '从切片、训练和检索到服务部署与测试，结合 Model Lab 验证问答和引用，再对照 ONNX 推理后端。',
    chapters: { 0: '导读与模型基础', 3: '训练、检索与索引', 12: '服务框架与任务调度', 17: '部署与测试', 22: 'Model Lab · RAG 工程实践', 29: 'ONNX 导出与推理' },
    practice: { start: 22, anchor: 'rag-practice', label: 'RAG 工程实践', intro: 'rag', introLabel: '阅读路线' }
  },
  {
    key: 'OpenCV与工业视觉',
    label: 'OpenCV 与工业视觉',
    anchor: 'opencv-vision',
    description: '沿螺钉测量流程，逐步验证成像、分割、定位、标定和公差判断，配套可运行的 C++ 示例。',
    chapters: { 0: '成像与图像内存', 3: '分割、定位与测量', 8: '标定与公差', 12: '缺陷检测与在线验收', 14: '配套实验' }
  },
  {
    key: '实时竞技游戏开发',
    label: '实时竞技游戏开发',
    anchor: 'fighting-netcode',
    description: '双人对战的权威服务器、UDP 协议、预测校正、录制与渲染。'
  }
];

// RK3588 has its own reading order, separate from the seven main topics.
const BOARD = { key: 'RK3588', label: 'RK3588 专项', anchor: 'rk3588' };
const INDEX_SERIES = [...SERIES, BOARD];
const SERIES_BY_KEY = new Map(INDEX_SERIES.map(series => [series.key, series]));
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

// Editorial references resolve to each post's existing permalink, never a new route.
const NOTES = {
  life: '现代C++实践/01-对象生命周期、特殊成员函数与移动语义.md',
  ownership: '现代C++实践/02-智能指针与所有权.md',
  allocation: '现代C++实践/04-从new到内存页的分配与释放.md',
  handoff: '现代C++实践/20-多线程任务交接与多态对象的生命周期.md',
  queue: '现代C++实践/18-生产者-消费者模式与阻塞队列.md',
  api: '现代C++实践/09-const正确性、API设计与现代属性.md',
  testing: 'Linux与C++工程化/05-测试调试与Sanitizer.md',
  memory: 'C++高性能与并行编程/02-C指针与内存模型.md',
  dispatch: 'C++高性能与并行编程/06-虚函数、多态与动态派发.md',
  threads: 'C++高性能与并行编程/12-C++11多线程编程.md',
  atomic: 'C++高性能与并行编程/14-原子操作、内存序与无锁基础.md',
  locality: 'C++高性能与并行编程/10-访存优化.md',
  benchmark: 'C++高性能与并行编程/01-Benchmark与性能分析方法.md',
  socket: 'Linux网络编程与高性能服务器开发/02-Socket基础与TCP编程.md',
  tcp: 'Linux网络编程与高性能服务器开发/01-TCPIP协议族、IP与TCP协议详解.md',
  epoll: 'Linux网络编程与高性能服务器开发/06-epoll与Reactor.md',
  libevent: 'Linux网络编程与高性能服务器开发/07-libevent服务端.md',
  monitoring: 'Linux网络编程与高性能服务器开发/15-服务器调试、测试与系统监测.md',
  pool: 'Linux网络编程与高性能服务器开发/10-多进程、多线程与进程池线程池.md',
  task: 'Linux网络编程与高性能服务器开发/09-task_struct.md',
  toolchain: 'Linux与C++工程化/00-Linux工程工具链六周学习计划.md',
  cmake: 'Linux与C++工程化/02-CMake工程实践.md',
  ctest: 'Linux与C++工程化/04-GoogleTest与CTest.md',
  sanitizer: 'Linux与C++工程化/06-Sanitizer与Fuzz实战.md',
  logging: 'Linux与C++工程化/10-日志系统.md',
  performance: 'Linux与C++工程化/08-Linux性能分析与优化.md',
  docker: 'Linux与C++工程化/11-Docker容器化部署.md',
  onnx: 'AI模型开发/29-ONNX模型导出与部署优化.md',
  inference: 'AI模型开发/30-ONNX模型加载与双后端推理.md',
  opencv: 'OpenCV与工业视觉/00-OpenCV实战导读.md',
  roi: 'OpenCV与工业视觉/02-OpenCV图像内存与ROI工程实践.md',
  calibration: 'OpenCV与工业视觉/08-张正友相机标定.md',
  examples: 'OpenCV与工业视觉/OpenCV工业视觉示例/README.md',
  segmentation: 'OpenCV与工业视觉/03-OpenCV图像分割.md',
  subpixel: 'OpenCV与工业视觉/07-OpenCV亚像素测量.md',
  tolerance: 'OpenCV与工业视觉/11-OpenCV尺度公差与误差评估.md',
  data: 'AI模型开发/05-数据集构建与难负例挖掘.md',
  embedding: 'AI模型开发/07-句子嵌入模型评估.md',
  lora: 'AI模型开发/06-LoRA微调与检查点选择.md',
  retrieval: 'AI模型开发/23-检索与重排.md',
  agent: 'AI模型开发/24-Agent工具与引用.md',
  streams: 'AI模型开发/25-网关与流式恢复.md',
  router: 'AI模型开发/26-意图路由评测.md',
  generation: 'AI模型开发/27-生成模型验收.md',
  serving: 'AI模型开发/28-推理服务压测.md',
  chunk: 'AI模型开发/03-文档切片与Chunk实验.md',
  database: 'AI模型开发/11-RAG数据库关系与引用回滚.md',
  rag: 'AI模型开发/00-RAG工程实践与开发进度.md',
  acceptance: 'AI模型开发/22-RAG入库与问答的分层验收.md',
  llm: 'AI模型开发/17-LLM部署与显存规划.md',
  protocol: 'Linux网络编程与高性能服务器开发/04-HTTP常见端口及协议.md',
  proxy: 'Linux网络编程与高性能服务器开发/12-HTTP反向代理.md',
  async: 'Linux网络编程与高性能服务器开发/11-线程模型、异步回调、协程接口.md',
  sse: 'Linux网络编程与高性能服务器开发/13-SSE流式转发.md',
  netcode: '实时竞技游戏开发/Fighting Netcode 项目知识笔记.md',
  simulation: '实时竞技游戏开发/模拟.md',
  network: '实时竞技游戏开发/网络.md',
  server: '实时竞技游戏开发/server.md',
  client: '实时竞技游戏开发/client.md',
  rendering: '实时竞技游戏开发/渲染.md'
};

const LEARNING_PATHS = {
  'modern-cpp': [['生命周期', 'life'], ['所有权', 'ownership'], ['内存分配', 'allocation'], ['API 设计', 'api'], ['任务交接', 'handoff']],
  'parallel-cpp': [['基准测试', 'benchmark'], ['内存模型', 'memory'], ['访存优化', 'locality'], ['多线程', 'threads'], ['原子与内存序', 'atomic']],
  'linux-server': [['TCP', 'tcp'], ['Socket', 'socket'], ['epoll', 'epoll'], ['libevent', 'libevent'], ['进程与线程', 'task']],
  'cpp-engineering': [['CMake', 'cmake'], ['CTest', 'ctest'], ['Sanitizer', 'sanitizer'], ['性能分析', 'performance'], ['容器部署', 'docker']],
  'ai-model': [['数据构建', 'data'], ['LoRA', 'lora'], ['检索重排', 'retrieval'], ['Agent 引用', 'agent'], ['ONNX', 'onnx']],
  'opencv-vision': [['分割', 'segmentation'], ['亚像素测量', 'subpixel'], ['相机标定', 'calibration'], ['公差', 'tolerance'], ['配套实验', 'examples']],
  'fighting-netcode': [['系统总览', 'netcode'], ['模拟', 'simulation'], ['UDP 协议', 'network'], ['权威服务器', 'server'], ['预测校正', 'client'], ['渲染', 'rendering']]
};

const SERIES_PROJECTS = {
  'modern-cpp': 'chat',
  'parallel-cpp': 'rk3588',
  'linux-server': 'chat',
  'cpp-engineering': 'rk3588',
  'ai-model': 'rag',
  'opencv-vision': 'screw',
  'fighting-netcode': 'fighting',
  'rk3588': 'rk3588'
};

const FEATURED = {
  'modern-cpp': ['ownership', 'allocation', 'handoff'],
  'parallel-cpp': ['benchmark', 'dispatch', 'atomic'],
  'linux-server': ['task', 'proxy', 'sse'],
  'cpp-engineering': ['ctest', 'performance', 'docker'],
  'ai-model': ['embedding', 'agent', 'serving'],
  'opencv-vision': ['roi', 'subpixel', 'calibration']
};

function practiceLink(series, catalog) {
  const project = catalog.projects.get(SERIES_PROJECTS[series.anchor]);
  return project ? `<a class="practice-link" href="${project.href}">项目实践 · ${escapeHtml(project.name)} ${arrowIcon()}</a>` : '';
}

const CURATED_RELATED = {
  allocation: ['ownership', 'locality', 'handoff'],
  handoff: ['queue', 'dispatch', 'roi'],
  task: ['threads', 'memory', 'monitoring'],
  toolchain: ['cmake', 'ctest', 'performance'],
  ctest: ['sanitizer', 'cmake', 'logging', 'testing'],
  rag: ['lora', 'retrieval', 'agent'],
  data: ['lora', 'retrieval', 'rag'],
  lora: ['embedding', 'data', 'serving'],
  embedding: ['retrieval', 'lora', 'agent'],
  chunk: ['retrieval', 'database', 'generation'],
  database: ['acceptance', 'retrieval', 'streams'],
  acceptance: ['database', 'agent', 'serving'],
  retrieval: ['chunk', 'database', 'embedding'],
  agent: ['rag', 'generation', 'database'],
  streams: ['acceptance', 'sse', 'serving'],
  router: ['agent', 'serving', 'lora'],
  generation: ['retrieval', 'agent', 'chunk'],
  serving: ['streams', 'acceptance', 'router'],
  libevent: ['socket', 'pool', 'proxy'],
  onnx: ['inference', 'llm', 'benchmark'],
  netcode: ['server', 'client', 'network'],
  simulation: ['rendering', 'client', 'server'],
  network: ['client', 'netcode', 'socket'],
  server: ['network', 'libevent', 'netcode'],
  client: ['network', 'simulation', 'netcode'],
  rendering: ['simulation', 'server', 'netcode'],
  opencv: ['segmentation', 'subpixel', 'examples'],
  examples: ['opencv', 'calibration', 'tolerance']
};

// Match named concepts rather than generic words such as “工程” or “实践”.
const KNOWLEDGE_KEYWORDS = [
  /cmake|fetchcontent|vcpkg|conan/i,
  /ctest|googletest|googlemock|fixture|单元测试/i,
  /sanitizer|fuzz|asan|ubsan|tsan/i,
  /pytest|monkeypatch|testclient/i,
  /线程池|线程模型|thread|mutex|并发|多线程/i,
  /atomic|memory_order|内存序|无锁/i,
  /raii|智能指针|所有权|生命周期/i,
  /缓存行|访存|numa|simd|内存池|pmr/i,
  /benchmark|火焰图|性能分析|性能排查|perf\b/i,
  /socket|tcp|udp|epoll|libevent|bufferevent|reactor/i,
  /零拷贝|zero.copy|sendfile|splice/i,
  /http|https|tls|反向代理/i,
  /sse|流式|断线续传|背压/i,
  /协程|异步|async|drogon|fastapi|celery/i,
  /rag|chunk|embedding|嵌入|向量|faiss|检索|召回/i,
  /mysql|redis|数据库|幂等|租户/i,
  /llm|vllm|qwen|显存|大模型|lora/i,
  /onnx|openvino|rknn|量化|模型导出/i,
  /dma-buf|dmaengine|iommu|v4l2|rga\b/i,
  /设备树|驱动绑定|gpio|中断处理/i,
  /opencv|图像分割|亚像素|标定|公差|测量/i,
  /rollback|回滚|netcode|tick|权威|确定性|预测|渲染/i,
  /systemd|docker|容器|部署/i,
  /日志|logging|spdlog/i
];

let cachedCatalog;
hexo.extend.filter.register('before_generate', () => { cachedCatalog = null; });

// Old Hexo category and pagination URLs can still be bookmarked outside the notebook.
const CATEGORY_BOOKMARKS = {
  'parallel-cpp': ['高性能-C-并行编程', '高性能-C-并行编程/page/2'],
  'linux-server': ['Linux-服务器编程', 'Linux-服务器编程/page/2'],
  'network-services': ['网络服务实战'],
  'cpp-engineering': ['Linux-与-C-工程化/page/3'],
  'rag-practice': ['AI-模型开发/RAG工程实践'],
  'ai-model': ['AI-模型开发/知识点学习', 'AI-模型开发/知识点学习/page/2'],
  'ai-model-03': ['AI-模型开发/知识点学习/句子嵌入模型'],
  'ai-model-12': ['AI-模型开发/知识点学习/框架', 'AI-模型开发/知识点学习/框架/page/2'],
  'ai-model-17': ['AI-模型开发/知识点学习/大模型部署', 'AI-模型开发/详细分析纪录', 'AI-模型开发/详细分析纪录/VLLM']
};

function restoreCategoryBookmarks(route) {
  for (const [anchor, categories] of Object.entries(CATEGORY_BOOKMARKS)) {
    const href = `/articles/#${anchor}`;
    for (const category of categories) {
      const file = `categories/学习/${category}/index.html`;
      // The category generator owns the URL if the series grows into this page again.
      if (route.get(file)) continue;
      route.set(file, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta http-equiv="refresh" content="0; url=${href}">
<title>分类已调整 | 无名</title></head><body><a href="${href}">前往新的文章目录</a></body></html>`);
    }
  }
}

hexo.extend.filter.register('after_generate', async function() {
  restoreCategoryBookmarks(this.route);
  // Explicit /notes/ permalinks already include a slash. searchdb prepends the site root again.
  const file = this.config.search?.path;
  if (!file?.endsWith('.xml')) return;
  const stream = this.route.get(file);
  if (!stream) return;
  const original = await text(stream);
  // Keep path separators intact when the search client truncates excerpts mid-entity.
  const normalized = original.replaceAll('<url>//notes/', '<url>/notes/').replaceAll('&#x2F;', '/');
  if (original !== normalized) this.route.set(file, normalized);
});

hexo.extend.filter.register('after_post_render', function(post) {
  if (!post.content) return;
  // Standalone notebooks use full site links. Keep previews, anchors and media local in Hexo.
  if (post.source?.startsWith('_posts/') && this.config?.url) {
    const site = this.config.url.replace(/\/$/, '');
    post.content = post.content.replace(/<(?:a|img)\b[^>]*>/gi, tag =>
      tag.replace(/(\s(?:href|src)=")([^"]+)"/g, (attr, prefix, url) => {
        if (!url.startsWith(site + '/projects/') && !url.startsWith(site + '/assets/')) return attr;
        return prefix + url.slice(site.length) + '"';
      }));
  }
  // Keep older citations on the same historical tree when changing the repository name.
  const prefix = 'href="https://github.com/ChutianDuan/Repo/blob/';
  if (post.content.includes(prefix)) {
    const rag = this.locals.get('data').homepage.projects.find(project => project.id === 'rag');
    post.content = post.content.replaceAll(prefix, `href="${rag.source}/blob/`);
  }
});

// Marked otherwise consumes TeX delimiters, line breaks and primes before MathJax sees them.
// Match code first so shell variables, examples and diagrams stay byte-for-byte intact.
function protectMath(post) {
  if (!post.content || post.mathjax === false || !/^\s*(?:\\\[|\$\$)/m.test(post.content)) return;
  const tokens = /^(?:~~~|```)[^\n]*\n[\s\S]*?^(?:~~~|```)[ \t]*$|`[^`\n]*`|\\\[[\s\S]+?\\\]|\\\([^\n]+?\\\)|\$\$[\s\S]+?\$\$|\$[^\s$][^$\n]*?\$/gm;
  post.content = post.content.replace(tokens, token => {
    if (token.startsWith('`') || token.startsWith('~~~')) return token;
    post.mathjax = true;
    const block = token.startsWith('\\[') || token.startsWith('$$');
    const tag = block ? 'div' : 'span';
    const html = '<' + tag + ' class="note-math">' + escapeHtml(token.trim()) + '</' + tag + '>';
    return '<hexoPostRenderCodeBlock>' + html + '</hexoPostRenderCodeBlock>';
  });
}

// Let NexT render diagrams before Hexo's highlighter turns them into plain code.
hexo.extend.filter.register('before_post_render', post => {
  // NexT renders front-matter titles as text, while the index already strips code delimiters.
  if (post.title && post.source?.startsWith('_posts/')) {
    post.title = post.title.replace(/`([^`]+)`/g, '$1');
  }
  if (post.source?.startsWith('_posts/')) protectMath(post);
  if (post.mermaid && post.content) {
    post.content = post.content.replace(/^```mermaid[ \t]*\n([\s\S]*?)^```[ \t]*$/gm,
      '{% mermaid %}\n$1{% endmermaid %}');
  }
}, 5);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sourceName(post) {
  return String(post.source || '').replace(/^_posts\//, '');
}

function seriesKey(post) {
  return sourceName(post).split('/')[0];
}

function fileName(post) {
  const parts = sourceName(post).split('/');
  return (parts[parts.length - 1] || '').replace(/\.md$/i, '');
}

function fileNumber(post) {
  const match = fileName(post).match(/^(?:\[(\d+(?:\.\d+)?)\]|(\d{2,})-)/);
  return match ? match[1] || match[2] : null;
}

function explicitOrder(post) {
  const value = post.series_order;
  if ((typeof value === 'number' || (typeof value === 'string' && value.trim())) && Number.isFinite(Number(value))) {
    return Number(value);
  }
  if (/^README$/i.test(fileName(post))) return sourceName(post) === NOTES.examples ? 14 : 0;
  const number = fileNumber(post);
  return number === null ? null : Number(number);
}

function comparePosts(left, right) {
  const leftOrder = explicitOrder(left);
  const rightOrder = explicitOrder(right);
  if (leftOrder !== null || rightOrder !== null) {
    if (leftOrder === null) return 1;
    if (rightOrder === null) return -1;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
  }
  return collator.compare(sourceName(left), sourceName(right)) || collator.compare(postHref(left), postHref(right));
}

function groupedPosts(posts) {
  const groups = new Map(INDEX_SERIES.map(series => [series.key, []]));
  for (const post of posts) {
    const group = groups.get(seriesKey(post));
    if (group) group.push(post);
  }
  for (const group of groups.values()) group.sort(comparePosts);
  return groups;
}

function postHref(post) {
  return `/${String(post.path || '').replace(/^\//, '')}`;
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

function readingMinutes(post) {
  const plain = String(post.content || '')
    .replace(/<pre[\s\S]*?<\/pre>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&\w+;/g, ' ');
  const chinese = (plain.match(/[\u3400-\u9fff]/g) || []).length;
  const words = (plain.replace(/[\u3400-\u9fff]/g, ' ').match(/[\w.+#-]+/g) || []).length;
  return Math.max(1, Math.ceil((chinese + words) / 400));
}

function displayOrder(post) {
  // The filename number is an existing article identifier, not its reading position.
  if (seriesKey(post) === BOARD.key) {
    return post.series_order === 0 ? '导读' : String(post.series_order).padStart(2, '0');
  }
  if (sourceName(post) === NOTES.examples) return '附录';
  return fileNumber(post)?.padStart(2, '0') || '—';
}

function shortTitle(post) {
  return String(post.title || fileName(post)).replace(/`/g, '');
}

function guidePost(posts, series, catalog) {
  if (series.anchor === 'ai-model') return catalog.references.get('rag');
  if (series.anchor === 'fighting-netcode') return catalog.references.get('netcode');
  return posts.find(post => explicitOrder(post) === 0) || posts[0];
}

function buildCatalog(posts, projects = []) {
  const groups = groupedPosts(posts);
  const bySource = new Map(posts.map(post => [sourceName(post), post]));
  const references = new Map(Object.entries(NOTES).map(([key, source]) => {
    const post = bySource.get(source);
    if (!post) throw new Error(`Knowledge navigation target missing: ${source}`);
    return [key, post];
  }));
  const ordered = INDEX_SERIES.flatMap(series => groups.get(series.key));
  const concepts = new Map(posts.map(post => {
    const headings = String(post.content || '').match(/<h[23]\b[^>]*>[\s\S]*?<\/h[23]>/gi) || [];
    const text = `${post.title || ''} ${sourceName(post)} ${headings.join(' ').replace(/<[^>]+>/g, ' ')}`;
    return [post.path, KNOWLEDGE_KEYWORDS.map((pattern, index) => pattern.test(text) ? index : -1).filter(index => index >= 0)];
  }));
  return { groups, references, ordered, concepts, total: posts.length, projects: new Map(projects.map(item => [item.id, item])) };
}

function getCatalog(site) {
  return cachedCatalog ||= buildCatalog(site.posts.toArray(), projectList(site.data.homepage));
}

function seriesNeighbors(post, catalog) {
  const posts = catalog.groups.get(seriesKey(post)) || [];
  const index = posts.findIndex(item => item.path === post.path);
  return { posts, index, previous: index > 0 ? posts[index - 1] : null, next: index >= 0 ? posts[index + 1] || null : null };
}

function recommendedPosts(post, catalog) {
  const { previous, next } = seriesNeighbors(post, catalog);
  const excluded = new Set([post.path, previous?.path, next?.path]);
  const result = [];
  const curatedKey = Object.keys(CURATED_RELATED).find(key => catalog.references.get(key).path === post.path);
  for (const key of CURATED_RELATED[curatedKey] || []) {
    const target = catalog.references.get(key);
    if (!excluded.has(target.path)) {
      result.push(target);
      excluded.add(target.path);
    }
  }
  const ownConcepts = new Set(catalog.concepts.get(post.path) || []);
  const candidates = catalog.ordered.map((target, position) => ({
    target,
    position,
    score: (catalog.concepts.get(target.path) || []).filter(concept => ownConcepts.has(concept)).length,
    sameSeries: seriesKey(target) === seriesKey(post) ? 1 : 0
  })).filter(item => item.score > 0 && !excluded.has(item.target.path));
  candidates.sort((left, right) => right.score - left.score || right.sameSeries - left.sameSeries || left.position - right.position);
  for (const { target } of candidates) {
    if (result.length >= 3) break;
    result.push(target);
  }
  return result.slice(0, 3);
}

function statistics(catalog) {
  const boardCount = catalog.groups.get(BOARD.key).length;
  return `<span>${SERIES.length} 个主专题 · ${catalog.ordered.length - boardCount} 篇工程笔记</span>
    <p class="engineering-statistics">全站 ${catalog.total} 篇笔记，包括 <a href="/articles/#rk3588">RK3588 专项 ${boardCount} 篇</a>、Redis 与代码练习。后两篇可通过<a href="/timeline/">时间归档</a>或搜索查找。</p>`;
}

function boardChapter(post) {
  const [, folder, file] = sourceName(post).split('/');
  return file ? folder.replace(/^(\d+)-/, '$1　') : '';
}

function arrowIcon(direction = 'right') {
  const path = direction === 'left' ? 'M15 4 9 10l6 6M9 10h9' : 'm9 4 6 6-6 6m6-6H6';
  // Keep an open stroke and a bounded box before the stylesheet loads, including cached pages.
  return `<svg aria-hidden="true" width="24" height="20" viewBox="0 0 24 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="${path}"></path></svg>`;
}

function knowledgeMap(catalog) {
  const { groups } = catalog;
  const board = groups.get(BOARD.key);
  const chapters = [...new Set(board.map(boardChapter).filter(Boolean))];
  const rows = SERIES.map((series, seriesIndex) => {
    const posts = groups.get(series.key);
    const guide = guidePost(posts, series, catalog);
    const featured = FEATURED[series.anchor]
      ? FEATURED[series.anchor].map(key => catalog.references.get(key))
      : posts.filter(post => post !== guide).slice(0, 3);
    const steps = LEARNING_PATHS[series.anchor].map(([label, key]) =>
      `<li><a href="${postHref(catalog.references.get(key))}">${escapeHtml(label)}</a></li>`);
    if (series.practice) {
      const { anchor, label } = series.practice;
      steps.push(`<li><a id="${anchor}" href="/articles/#${anchor}">${escapeHtml(label)}</a></li>`);
    }
    const project = catalog.projects.get(SERIES_PROJECTS[series.anchor]);
    return `
      <section class="knowledge-row" id="${series.anchor}">
        <div class="knowledge-topic">
          <span class="knowledge-number">${String(seriesIndex + 1).padStart(2, '0')}</span>
          <h2><a href="/articles/#${series.anchor}">${escapeHtml(series.label)}</a></h2>
          <span class="knowledge-count">${posts.length}</span>
        </div>
        <div class="knowledge-description"><p>${escapeHtml(series.description)}</p>
          <ol class="knowledge-learning-path" aria-label="${escapeHtml(series.label)}学习路线">${steps.join('')}</ol>
          <a class="knowledge-project" href="/projects/#${project.anchor}">项目实践 · ${escapeHtml(project.name)} ${arrowIcon()}</a>
        </div>
        <a class="knowledge-guide" href="${postHref(guide)}">${escapeHtml(shortTitle(guide, series))} ${arrowIcon()}</a>
        <div class="knowledge-featured">${featured.map(post => `<a href="${postHref(post)}">${escapeHtml(shortTitle(post, series))}</a>`).join('')}</div>
      </section>`;
  }).join('');

  return `<div class="engineering-page knowledge-map">
    <header class="engineering-page-header">
      <div>
        <h1>知识地图</h1>
        <p>从学习路线入手，沿着指南、文章和项目实践继续阅读。</p>
        ${statistics(catalog)}
      </div>
      <nav aria-label="知识地图辅助导航">
        <a href="/articles/">全部文章</a>
        <a href="/timeline/">按时间浏览</a>
      </nav>
    </header>
    <nav class="knowledge-board" aria-label="RK3588 专项">
      <a href="${postHref(board[0])}">RK3588 学习导航 ${arrowIcon()}</a>
      ${practiceLink(BOARD, catalog)}
      ${chapters.map(chapter => `<a href="/articles/#rk3588-${chapter.slice(0, 2)}">${escapeHtml(chapter.slice(3))}</a>`).join('')}
    </nav>
    <div class="knowledge-columns" aria-hidden="true"><span>专题</span><span>描述与学习路线</span><span>指南文章</span><span>精选文章</span></div>
    <div class="knowledge-list">${rows}</div>
  </div>`;
}

function chapterHeading(series, post, catalog) {
  const order = explicitOrder(post);
  const title = series.chapters?.[order];
  if (!title) return '';
  if (series.practice?.start !== order) {
    const id = `${series.anchor}-${String(order).padStart(2, '0')}`;
    return `<h3 class="article-index-chapter" id="${id}">${escapeHtml(title)}</h3>`;
  }

  // The introductory article also belongs at its numbered position in the main series.
  const { anchor, intro, introLabel } = series.practice;
  const guide = catalog.references.get(intro);
  return `<h3 class="article-index-chapter" id="${anchor}">${escapeHtml(title)}
    <a href="${postHref(guide)}">${displayOrder(guide)} · ${escapeHtml(introLabel)} ${arrowIcon()}</a></h3>`;
}

function articleIndex(catalog) {
  const { groups } = catalog;
  const jumps = INDEX_SERIES.map(series => `<a href="#${series.anchor}">${escapeHtml(series.label)}</a>`).join('');
  const sections = INDEX_SERIES.map(series => {
    const posts = groups.get(series.key);
    let previousChapter = '';
    const rows = posts.map(post => {
      const chapter = series === BOARD ? boardChapter(post) : '';
      const heading = chapter && chapter !== previousChapter
        ? `<h3 class="article-index-chapter" id="rk3588-${chapter.slice(0, 2)}">${escapeHtml(chapter)}</h3>` : '';
      previousChapter = chapter;
      return `${heading}${chapterHeading(series, post, catalog)}<a class="article-index-row" href="${postHref(post)}">
      <span class="article-index-number">${displayOrder(post)}</span>
      <span class="article-index-title">${escapeHtml(shortTitle(post, series))}</span>
      <span class="article-index-path">${escapeHtml(series.label)}</span>
      <time datetime="${formatDate(post.updated || post.date)}">${formatDate(post.updated || post.date)}</time>
      ${arrowIcon()}
    </a>`;
    }).join('');
    const jump = series.practice
      ? `<a class="article-practice-jump" href="#${series.practice.anchor}">${escapeHtml(series.practice.label)}</a>` : '';
    return `<section class="article-index-series" id="${series.anchor}">
      <header><h2>${escapeHtml(series.label)}</h2><span>${posts.length} 篇</span>${jump}${practiceLink(series, catalog)}</header>
      <div>${rows}</div>
    </section>`;
  }).join('');

  return `<div class="engineering-page article-index">
    <header class="engineering-page-header">
      <div>
        <h1>全部文章</h1>
        <p>按专题列出笔记，也可以搜索标题和正文。</p>
        ${statistics(catalog)}
      </div>
      <nav aria-label="文章索引辅助导航">
        <a href="/archives/">返回知识地图</a>
        <a href="/timeline/">按时间浏览</a>
      </nav>
    </header>
    <button class="engineering-search-button popup-trigger" type="button"><span>搜索文章标题与正文</span><kbd>⌘K / Ctrl+K</kbd></button>
    <nav class="article-index-jumps" aria-label="跳转到专题">${jumps}</nav>
    ${sections}
  </div>`;
}

hexo.extend.generator.register('engineering-notebook', locals => {
  const catalog = getCatalog(locals);
  return [
    {
      path: 'archives/index.html',
      layout: ['page'],
      data: {
        title: '知识地图',
        header: false,
        sidebar: false,
        toc: { enable: false },
        comments: false,
        content: knowledgeMap(catalog)
      }
    },
    {
      path: 'articles/index.html',
      layout: ['page'],
      data: {
        title: '全部文章',
        header: false,
        sidebar: false,
        toc: { enable: false },
        comments: false,
        content: articleIndex(catalog)
      }
    }
  ];
});

hexo.extend.helper.register('engineering_post_meta', function(post) {
  const key = seriesKey(post);
  const series = SERIES_BY_KEY.get(key);
  const number = displayOrder(post);
  const category = series ? `<a href="/articles/#${series.anchor}">${escapeHtml(series.label)}${number === '—' ? '' : ` / ${number}`}</a>` : escapeHtml(key);
  return `<div class="engineering-post-meta"><span>${category}</span><span>更新于 ${formatDate(post.updated || post.date)}</span><span>预计阅读 ${readingMinutes(post)} 分钟</span></div>`;
});

hexo.extend.helper.register('engineering_breadcrumb', function(post) {
  const series = SERIES_BY_KEY.get(seriesKey(post));
  return `<nav class="engineering-breadcrumb" aria-label="当前位置"><ol>
    <li><a href="/">首页</a></li><li><a href="/archives/">知识地图</a></li>
    ${series ? `<li><a href="/articles/#${series.anchor}">${escapeHtml(series.label)}</a></li>` : ''}
    <li aria-current="page">${escapeHtml(shortTitle(post))}</li>
  </ol></nav>`;
});

// Use the same keyboard-accessible, full-resolution viewer on posts that opt in.
hexo.extend.helper.register('engineering_has_plots', function(post) {
  return this.is_post() && /<a\b[^>]*\sdata-zoom(?:\s|=|>)/i.test(post.content || '');
});

hexo.extend.helper.register('engineering_image_tools', function() {
  return hexo.render.renderSync({ path: path.join(__dirname, '../templates/projects/tools.ejs') });
});

hexo.extend.helper.register('engineering_mobile_toc', function(post) {
  if (!this.is_post() || post.toc?.enable === false) return '';
  const contents = this.toc(post.content || '', { min_depth: 2, max_depth: 3, list_number: false });
  if (!contents) return '';
  return `<details class="engineering-mobile-toc"><summary>本篇目录</summary><nav aria-label="本篇目录">${contents}</nav></details>`;
});

function seriesNavigation(post, catalog) {
  const key = seriesKey(post);
  const series = SERIES_BY_KEY.get(key);
  const { posts, index, previous, next } = seriesNeighbors(post, catalog);
  const recommendations = recommendedPosts(post, catalog);
  const related = recommendations.length ? `<section class="engineering-related" aria-label="推荐继续阅读">
    <p class="related-label">推荐继续阅读</p><ul>${recommendations.map(target => `<li><a href="${postHref(target)}"><span>${escapeHtml(shortTitle(target))}</span>${arrowIcon()}</a></li>`).join('')}</ul>
  </section>` : '';
  let navigation = '';
  if (series && index >= 0) {
    navigation = `<nav class="engineering-series-nav" aria-label="系列文章导航">
      <div class="series-progress"><span>${escapeHtml(series.label)} · 第 ${index + 1} 篇，共 ${posts.length} 篇</span><a href="/articles/#${series.anchor}">返回系列目录</a></div>
      <div class="series-context"><p class="series-current">${escapeHtml(shortTitle(post))}</p>${practiceLink(series, catalog)}</div>
      ${related}
      <div class="series-links">
        <div>${previous ? `<a href="${postHref(previous)}">${arrowIcon('left')}<span><small>上一篇</small>${escapeHtml(shortTitle(previous, series))}</span></a>` : ''}</div>
        <div>${next ? `<a href="${postHref(next)}"><span><small>下一篇</small>${escapeHtml(shortTitle(next, series))}</span>${arrowIcon()}</a>` : ''}</div>
      </div>
    </nav>`;
  }
  return `${navigation || related}<p class="engineering-license">本文采用 CC BY-NC-SA 4.0 许可协议，转载请注明出处。</p>`;
}

hexo.extend.helper.register('engineering_series_nav', function(post) {
  return seriesNavigation(post, getCatalog(this.site));
});

module.exports = { explicitOrder, comparePosts, groupedPosts, buildCatalog, recommendedPosts, seriesNeighbors, seriesNavigation, displayOrder, shortTitle, LEARNING_PATHS, CURATED_RELATED, NOTES };
