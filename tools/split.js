#!/usr/bin/env node
/* ===========================================================
   拆分工具：把单文件 dashboard.js / dashboard.css 切成模块化源码
   用法：node tools/split.js
   规则：
   - JS 按「行区间」精确切割，代码逻辑零改动
   - 只剥离原 IIFE 的 2 空格缩进，并给导出符号加 export 前缀
   - CSS 按「行区间」切成连续段，保持原有层叠顺序
   =========================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
// 旧版单文件实现已归档到项目根的 legacy/（原 src/_legacy/ 内容与其完全一致）
const LEGACY = path.join(ROOT, 'legacy');

const jsLines = fs.readFileSync(path.join(LEGACY, 'dashboard.js'), 'utf8').split('\n');
const cssLines = fs.readFileSync(path.join(LEGACY, 'dashboard.css'), 'utf8').split('\n');

// 取 1-based 闭区间 [a, b]
function slice(lines, a, b) {
  return lines.slice(a - 1, b).join('\n');
}

/* ---------------- 模块定义 ---------------- */
const MODULES = [
  {
    out: 'js/core/dom.js',
    title: 'DOM 查询与 HTML 转义',
    imports: [],
    exports: ['$', '$$', 'esc'],
    segments: [[37, 43]]
  },
  {
    out: 'js/core/api.js',
    title: '后端接口地址与 JSON 请求',
    imports: [],
    exports: ['API', 'fetchJSON'],
    segments: [[9, 21], [139, 144]]
  },
  {
    out: 'js/core/state.js',
    title: '全局共享状态',
    imports: [],
    exports: ['state'],
    segments: [[23, 35]]
  },
  {
    out: 'js/core/spools.js',
    title: '耗材数据模型：Spoolman 原始数据 → 视图模型',
    imports: [
      { from: './state.js', names: ['state'] },
      { from: './format.js', names: ['num', 'normHex', 'pct'] },
      { from: './constants.js', names: ['MAT_COLORS'] }
    ],
    exports: [
      'classifyTray', 'trayList', 'boundTrayOf', 'filamentOf', 'matKey', 'statusOf',
      'boundOf', 'amsPrefixOf', 'printerPrefixOf', 'printSpoolTargets'
    ],
    segments: [[164, 242], [608, 613], [651, 663], [1128, 1141]]
  },
  {
    out: 'js/core/ui.js',
    title: '通用 UI 片段',
    imports: [
      { from: './dom.js', names: ['esc'] },
      { from: './icons.js', names: ['ICON'] }
    ],
    exports: ['emptyBlock'],
    segments: [[1507, 1510]]
  },
  {
    out: 'js/modules/stats.js',
    title: '库存概览统计卡',
    imports: [
      { from: '../core/state.js', names: ['state'] },
      { from: '../core/dom.js', names: ['$', 'esc'] },
      { from: '../core/format.js', names: ['num', 'fmtDelta'] },
      { from: '../core/spools.js', names: ['boundTrayOf', 'statusOf'] }
    ],
    exports: ['computeSnapshot', 'renderStats'],
    segments: [[245, 262], [265, 290]]
  },
  {
    out: 'js/modules/charts.js',
    title: '库存分析图表：材料分布 / 品牌分布',
    imports: [
      { from: '../core/state.js', names: ['state'] },
      { from: '../core/dom.js', names: ['$', '$$', 'esc'] },
      { from: '../core/format.js', names: ['num', 'fmtWeight'] },
      { from: '../core/constants.js', names: ['MAT_COLORS'] },
      { from: '../core/spools.js', names: ['filamentOf', 'matKey'] },
      { from: '../core/ui.js', names: ['emptyBlock'] }
    ],
    exports: ['chartDefaults', 'killChart', 'renderMaterialChart', 'renderBrandChart', 'renderBrandDetail'],
    segments: [[293, 315], [318, 351], [354, 399], [401, 415]]
  },
  {
    out: 'js/modules/inventory.js',
    title: '库存管理：耗材清单与颜色墙',
    imports: [
      { from: '../core/state.js', names: ['state'] },
      { from: '../core/dom.js', names: ['$', 'esc'] },
      { from: '../core/format.js', names: ['num', 'r1', 'fmtWeight', 'pct'] },
      { from: '../core/spools.js', names: ['filamentOf', 'statusOf', 'boundTrayOf', 'classifyTray'] },
      { from: '../core/ui.js', names: ['emptyBlock'] }
    ],
    exports: ['renderColors', 'renderStock'],
    segments: [[417, 433], [435, 477]]
  },
  {
    out: 'js/modules/consumption.js',
    title: '物资消耗：柱状图与消耗记录',
    imports: [
      { from: '../core/state.js', names: ['state'] },
      { from: '../core/dom.js', names: ['$', 'esc'] },
      { from: '../core/format.js', names: ['num', 'r1', 'fmtWeight', 'daysAgo', 'relTime'] },
      { from: '../core/constants.js', names: ['MAT_COLORS'] },
      { from: '../core/icons.js', names: ['ICON'] },
      { from: '../core/spools.js', names: ['filamentOf', 'matKey'] },
      { from: '../core/ui.js', names: ['emptyBlock'] },
      { from: './charts.js', names: ['killChart'] }
    ],
    exports: ['inRange', 'renderUsage'],
    segments: [[480, 484], [486, 592]]
  },
  {
    out: 'js/modules/trays.js',
    title: 'AMS 设备托盘：占用状态、供料判定与槽位绑定',
    imports: [
      { from: '../core/state.js', names: ['state'] },
      { from: '../core/api.js', names: ['API'] },
      { from: '../core/dom.js', names: ['$', '$$', 'esc'] },
      { from: '../core/format.js', names: ['num', 'normHex', 'r1', 'pct', 'fmtWeight'] },
      { from: '../core/constants.js', names: ['NOZZLE_CN'] },
      { from: '../core/spools.js', names: ['trayList', 'boundTrayOf', 'filamentOf', 'boundOf', 'amsPrefixOf', 'printerPrefixOf', 'statusOf'] },
      { from: '../core/ui.js', names: ['emptyBlock'] },
      { from: './binding.js', names: ['bindSpool'] }
    ],
    exports: [
      'spoolOptionsHtml', 'TRAY_FLAG', 'AMS_STATUS_CN', 'fetchHAState', 'parseAmsTray',
      'loadAmsState', 'renderAmsPanel', 'applyTrayColumns', 'groupHtml', 'trayCardHtml', 'refreshAms'
    ],
    segments: [
      [595, 605], [622, 628], [631, 647], [666, 673], [676, 709], [712, 793],
      [796, 874], [877, 896], [898, 937], [940, 1017], [1020, 1031]
    ]
  },
  {
    out: 'js/modules/print.js',
    title: '当前打印：实时进度、层数与本次用料',
    imports: [
      { from: '../core/state.js', names: ['state'] },
      { from: '../core/dom.js', names: ['$', 'esc'] },
      { from: '../core/format.js', names: ['num', 'r1', 'fmtTime'] },
      { from: '../core/constants.js', names: ['NOZZLE_CN'] },
      { from: '../core/spools.js', names: ['trayList', 'printerPrefixOf', 'classifyTray', 'printSpoolTargets'] },
      { from: './trays.js', names: ['fetchHAState'] },
      { from: './log-usage.js', names: ['openLogModal'] }
    ],
    exports: [
      'PRINT_KEYS', 'PRINT_STATUS_CN', 'currentPrinterPrefix', 'slotNameToTrayId',
      'loadPrintState', 'renderPrintLive', 'pf', 'refreshPrint', 'updatePrintPill'
    ],
    segments: [
      [1041, 1050], [1053, 1061], [1065, 1071], [1074, 1125],
      [1144, 1218], [1220, 1224], [1382, 1387], [1742, 1753]
    ]
  },
  {
    out: 'js/modules/log-usage.js',
    title: '耗材用量手动补记（Spoolman use 增量写入）',
    imports: [
      { from: '../core/state.js', names: ['state'] },
      { from: '../core/api.js', names: ['API'] },
      { from: '../core/dom.js', names: ['$', 'esc'] },
      { from: '../core/format.js', names: ['num', 'r1'] },
      { from: '../core/spools.js', names: ['filamentOf', 'boundOf', 'printSpoolTargets'] },
      { from: '../core/data.js', names: ['load'] }
    ],
    exports: ['openLogModal', 'syncLogFields', 'closeLogModal', 'submitLogUse'],
    segments: [[1228, 1245], [1247, 1275], [1278, 1317], [1319, 1323], [1325, 1379]]
  },
  {
    out: 'js/modules/binding.js',
    title: '料卷与托盘槽位绑定',
    imports: [
      { from: '../core/api.js', names: ['API'] },
      { from: '../core/data.js', names: ['load'] }
    ],
    exports: ['bindSpool'],
    segments: [[1389, 1407]]
  },
  {
    out: 'js/modules/alerts.js',
    title: '库存提醒',
    imports: [
      { from: '../core/state.js', names: ['state'] },
      { from: '../core/dom.js', names: ['$', 'esc'] },
      { from: '../core/format.js', names: ['num', 'r1', 'daysAgo', 'fmtTime'] },
      { from: '../core/icons.js', names: ['ICON'] },
      { from: '../core/spools.js', names: ['filamentOf', 'statusOf'] },
      { from: '../core/ui.js', names: ['emptyBlock'] }
    ],
    exports: ['renderAlerts'],
    segments: [[1410, 1448]]
  },
  {
    out: 'js/modules/activity.js',
    title: '最近活动',
    imports: [
      { from: '../core/state.js', names: ['state'] },
      { from: '../core/dom.js', names: ['$', 'esc'] },
      { from: '../core/format.js', names: ['num', 'fmtWeight', 'fmtTime', 'relTime'] },
      { from: '../core/spools.js', names: ['filamentOf', 'boundTrayOf', 'classifyTray'] },
      { from: '../core/ui.js', names: ['emptyBlock'] }
    ],
    exports: ['renderActivity'],
    segments: [[1451, 1505]]
  },
  {
    out: 'js/modules/scan.js',
    title: '扫码绑定耗材',
    imports: [
      { from: '../core/api.js', names: ['API', 'fetchJSON'] },
      { from: '../core/dom.js', names: ['$', 'esc'] },
      { from: '../core/spools.js', names: ['trayList', 'filamentOf', 'classifyTray'] },
      { from: '../core/data.js', names: ['load'] }
    ],
    exports: ['openScan', 'closeScan', 'startScan'],
    segments: [[1513, 1589]]
  },
  {
    out: 'js/modules/history.js',
    title: '打印历史：服务端分页列表与汇总统计',
    imports: [
      { from: '../core/state.js', names: ['state'] },
      { from: '../core/api.js', names: ['API', 'fetchJSON'] },
      { from: '../core/dom.js', names: ['$', '$$', 'esc'] },
      { from: '../core/format.js', names: ['num', 'fmtWeight'] }
    ],
    exports: ['loadHistory', 'loadHistSummary', 'renderHistory', 'renderHistStats', 'initHistory'],
    segments: [
      [1762, 1773], [1777, 1785], [1788, 1824], [1827, 1846], [1849, 1857],
      [1859, 1867], [1872, 1889], [1891, 1994], [1997, 2059], [2062, 2103]
    ],
    replace: [
      [
        `    var head = '<div class="ht-head">' +
      '<div>开始时间</div>' +
      '<div>模型</div>' +
      '<div style="text-align:right" class="ht-col-weight">重量</div>' +
      '<div style="text-align:right" class="ht-col-dur">时长</div>' +
      '<div class="ht-col-tray">耗用槽位</div>' +
      '<div>状态</div>' +
      '</div>';`,
        `    var head = '<div class="ht-head" role="row">' +
      '<div role="columnheader">开始时间</div>' +
      '<div role="columnheader">模型</div>' +
      '<div role="columnheader" style="text-align:right" class="ht-col-weight">重量</div>' +
      '<div role="columnheader" style="text-align:right" class="ht-col-dur">时长</div>' +
      '<div role="columnheader" class="ht-col-tray">耗用槽位</div>' +
      '<div role="columnheader">状态</div>' +
      '</div>';`
      ],
      [
        `      return '<div class="ht-row' + (p.status === 'running' ? ' is-running' : '') + '">' +
        '<div class="ht-time"><b>' + date + '</b><span>' + time + '</span></div>' +
        '<div class="ht-name">' + esc(p.task_name) +
          (p.total_layer ? '<small>共 ' + num(p.total_layer) + ' 层</small>' : '') + '</div>' +
        '<div class="ht-num ht-col-weight' + (w ? ' is-strong' : '') + '">' +
          (w ? fmtWeight(w) : '—') + '</div>' +
        '<div class="ht-num ht-col-dur">' + histDur(p.duration_min) + '</div>' +
        '<div class="ht-num ht-col-tray">' + (tray ? esc(tray) : '—') + '</div>' +
        '<div><span class="ht-badge ' + cls + '">' +
          (HIST_STATUS[p.status] || p.status) + warn + '</span></div>' +
        '</div>';`,
        `      return '<div class="ht-row' + (p.status === 'running' ? ' is-running' : '') + '" role="row">' +
        '<div class="ht-time" role="cell"><b>' + date + '</b><span>' + time + '</span></div>' +
        '<div class="ht-name" role="cell">' + esc(p.task_name) +
          (p.total_layer ? '<small>共 ' + num(p.total_layer) + ' 层</small>' : '') + '</div>' +
        '<div class="ht-num ht-col-weight' + (w ? ' is-strong' : '') + '" role="cell">' +
          (w ? fmtWeight(w) : '—') + '</div>' +
        '<div class="ht-num ht-col-dur" role="cell">' + histDur(p.duration_min) + '</div>' +
        '<div class="ht-num ht-col-tray" role="cell">' + (tray ? esc(tray) : '—') + '</div>' +
        '<div role="cell"><span class="ht-badge ' + cls + '">' +
          (HIST_STATUS[p.status] || p.status) + warn + '</span></div>' +
        '</div>';`
      ]
    ]
  },
  {
    out: 'js/modules/palette.js',
    title: '页脚色板：点击复制色值',
    imports: [
      { from: '../core/dom.js', names: ['$', '$$'] }
    ],
    exports: ['initPalette'],
    segments: [[2111, 2170]],
    replace: [[
      `  function initPalette() {
    var pal = $('#palette');
    if (!pal) return;
    $$('.pal-item', pal).forEach(function (b) {
      b.onclick = function () {
        var c = b.getAttribute('data-color');
        if (c) copyText(c);
      };
    });
  }`,
      `  // 页脚色板：10 个色块由 <template> 克隆生成。
  // 色值属于数据而非结构，不在 HTML 里重复 10 段相同标签。
  var PALETTE_COLORS = [
    '#e11d48', '#f472b6', '#fb923c', '#facc15', '#84cc16',
    '#10b981', '#0ea5e9', '#3b82f6', '#8b5cf6', '#a78bfa'
  ];

  function initPalette() {
    var host = $('#palItems');
    var tpl = $('#tplPaletteItem');
    if (!host || !tpl) return;

    host.textContent = '';
    PALETTE_COLORS.forEach(function (color) {
      var btn = tpl.content.firstElementChild.cloneNode(true);
      btn.setAttribute('data-color', color);
      btn.setAttribute('aria-label', '复制颜色 ' + color);
      btn.style.setProperty('--color', color);
      host.appendChild(btn);
    });

    $$('.pal-item', host).forEach(function (b) {
      b.onclick = function () {
        var c = b.getAttribute('data-color');
        if (c) copyText(c);
      };
    });
  }`
    ]]
  },
  {
    out: 'js/render.js',
    title: '渲染入口：统一调度各模块，单模块失败不影响整体',
    imports: [
      { from: './core/state.js', names: ['state'] },
      { from: './core/dom.js', names: ['$', '$$'] },
      { from: './core/ui.js', names: ['emptyBlock'] },
      { from: './modules/stats.js', names: ['renderStats'] },
      { from: './modules/charts.js', names: ['chartDefaults', 'renderMaterialChart', 'renderBrandChart'] },
      { from: './modules/inventory.js', names: ['renderColors', 'renderStock'] },
      { from: './modules/consumption.js', names: ['renderUsage'] },
      { from: './modules/trays.js', names: ['renderAmsPanel', 'refreshAms'] },
      { from: './modules/alerts.js', names: ['renderAlerts'] },
      { from: './modules/activity.js', names: ['renderActivity'] },
      { from: './modules/print.js', names: ['renderPrintLive', 'refreshPrint'] },
      { from: './modules/history.js', names: ['loadHistory'] },
      { from: './router.js', names: ['parseHash'] }
    ],
    exports: ['renderAll'],
    segments: [[1593, 1601], [1603, 1646]]
  },
  {
    out: 'js/router.js',
    title: '多级页面路由：hash 驱动，支持深链接与前进后退',
    imports: [
      { from: './core/state.js', names: ['state'] },
      { from: './core/dom.js', names: ['$', '$$'] },
      { from: './modules/consumption.js', names: ['renderUsage'] },
      { from: './modules/trays.js', names: ['applyTrayColumns'] },
      { from: './modules/history.js', names: ['loadHistory', 'renderHistory', 'renderHistStats'] }
    ],
    exports: ['ROUTES', 'parseHash', 'applyRoute', 'syncViewLayout', 'initNav'],
    segments: [[1656, 1662], [1665, 1676], [1679, 1711], [1715, 1739], [2173, 2188]],
    replace: [
      [
        `    $$('#topnav a[data-view]').forEach(function (a) {
      a.classList.toggle('active', a.getAttribute('data-view') === r.view);
    });`,
        `    $$('#topnav a[data-view]').forEach(function (a) {
      var on = a.getAttribute('data-view') === r.view;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });`
      ],
      [
        `      $$('#stockSubnav button[data-sub]').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-sub') === r.sub);
      });`,
        `      $$('#stockSubnav button[data-sub]').forEach(function (b) {
        var on = b.getAttribute('data-sub') === r.sub;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });`
      ],
      [
        `      $$('#histSubnav button[data-sub]').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-sub') === r.sub);
      });`,
        `      $$('#histSubnav button[data-sub]').forEach(function (b) {
        var on = b.getAttribute('data-sub') === r.sub;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });`
      ]
    ]
  }
];

/* ---------------- 生成 JS 模块 ---------------- */
function buildJsModule(mod) {
  const chunks = [];
  for (const [a, b] of mod.segments) {
    chunks.push(slice(jsLines, a, b));
  }

  // 先做精确替换：把单文件写法改造成标准化后的写法
  // （必须早于 export 前缀处理，否则锚点会被 export function 抢先匹配）
  let code = chunks.join('\n\n');
  for (const [from, to] of mod.replace || []) {
    if (code.indexOf(from) === -1) {
      throw new Error('替换锚点未找到：' + mod.out + '\n' + from.slice(0, 90));
    }
    code = code.split(from).join(to);
  }

  // 再剥离原 IIFE 的 2 空格缩进 + 给导出符号加 export 前缀
  code = code
    .split('\n')
    .map((line) => {
      const out = line.startsWith('  ') ? line.slice(2) : line;
      for (const name of mod.exports) {
        // 注意：不能用 \b 做词边界——`$` 这类非单词字符后面没有边界，
        // 会导致 `var $ = ...` 匹配失败、export 前缀丢失。
        const re = new RegExp(
          '^(var|function)\\s+' + name.replace(/[$]/g, '\\$') + '(?![\\w$])'
        );
        if (re.test(out)) return 'export ' + out;
      }
      return out;
    })
    .join('\n');

  const head = [
    '/* ===========================================================',
    '   ' + mod.title,
    '   =========================================================== */',
    ''
  ];

  let importBlock = '';
  if (mod.imports.length) {
    importBlock = mod.imports.map((im) => {
      const names = im.names.length === 1 && im.names[0] === 'default'
        ? 'default'
        : '{ ' + im.names.join(', ') + ' }';
      return 'import ' + names + ' from \'' + im.from + '\';';
    }).join('\n') + '\n\n';
  }

  return head.join('\n') + importBlock + code.trim() + '\n';
}

/* ---------------- CSS 分段（严格保持原顺序，层叠不变） ---------------- */
const CSS_PARTS = [
  { out: '01-tokens.css',   title: '设计令牌与基础样式',        range: [1, 84] },
  { out: '02-layout.css',   title: '顶栏 / 页面容器 / 主区域',   range: [85, 362],
    replace: [[
      `.main {
  max-width: 1560px;
  margin: 0 auto;
  padding: 0 var(--pad) 56px;
}`,
      `.main {
  max-width: 1560px;
  margin: 0 auto;
  padding: 0 var(--pad);
}`
    ]] },
  { out: '03-overview.css', title: '概览条与当前打印',          range: [363, 560] },
  { out: '04-trays.css',    title: 'AMS 设备托盘',              range: [561, 825] },
  { out: '05-controls.css', title: '选择器与按钮',              range: [826, 902] },
  { out: '06-consumption.css', title: '数据分析区与消耗区',     range: [903, 1219] },
  { out: '07-inventory.css', title: '库存清单 / 预警 / 活动',   range: [1220, 1372] },
  { out: '08-feedback.css', title: '空状态与页脚',              range: [1373, 1422],
    replace: [[
      `.footer {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin-top: 40px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
  font-size: 11px;
  color: var(--txt-3);
}`,
      `.footer {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  max-width: 1560px;
  margin: 40px auto 0;
  padding: 16px var(--pad) 56px;
  border-top: 1px solid var(--line);
  font-size: 11px;
  color: var(--txt-3);
}`
    ]] },
  { out: '09-palette.css',  title: '页脚色板卡片',              range: [1423, 1642] },
  { out: '10-modals.css',   title: '扫码弹窗与补记弹窗',        range: [1643, 1823] },
  { out: '11-responsive.css', title: '响应式适配',             range: [1824, 1873] },
  { out: '12-history.css',  title: '打印历史页',                range: [1874, 2259] }
];

function buildCssPart(part) {
  let body = slice(cssLines, part.range[0], part.range[1]);
  for (const [from, to] of part.replace || []) {
    if (body.indexOf(from) === -1) {
      throw new Error('CSS 替换锚点未找到：' + part.out + '\n' + from.slice(0, 90));
    }
    body = body.split(from).join(to);
  }
  return '/* ===========================================================\n' +
    '   ' + part.title + '\n' +
    '   =========================================================== */\n\n' +
    body.replace(/^\n+/, '') + '\n';
}

/* ---------------- 执行 ---------------- */
let count = 0;
for (const mod of MODULES) {
  const target = path.join(SRC, mod.out);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buildJsModule(mod));
  count++;
}
for (const part of CSS_PARTS) {
  const target = path.join(SRC, 'css', part.out);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buildCssPart(part));
  count++;
}
console.log('已生成 ' + count + ' 个模块文件');
console.log('JS 模块: ' + MODULES.length + ' 个');
console.log('CSS 模块: ' + CSS_PARTS.length + ' 个');
