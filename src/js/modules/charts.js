/* ===========================================================
   库存分析图表：材料分布 / 品牌分布
   =========================================================== */
import { state } from '../core/state.js';
import { $, $$, esc } from '../core/dom.js';
import { num, fmtWeight } from '../core/format.js';
import { MAT_COLORS } from '../core/constants.js';
import { filamentOf, matKey } from '../core/spools.js';
import { emptyBlock } from '../core/ui.js';

/* 读取 CSS 变量：图表配色跟随主题切换 */
export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function chartDefaults() {
  if (!window.Chart) return;
  Chart.defaults.color = cssVar('--chart-tick');
  Chart.defaults.font.family = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", Inter, sans-serif';
  Chart.defaults.font.size = 11;
  Chart.defaults.plugins.legend.labels.boxWidth = 8;
  Chart.defaults.plugins.legend.labels.boxHeight = 8;
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.tooltip.backgroundColor = cssVar('--chart-tip-bg');
  Chart.defaults.plugins.tooltip.borderColor = cssVar('--chart-tip-line');
  Chart.defaults.plugins.tooltip.borderWidth = 1;
  Chart.defaults.plugins.tooltip.padding = 9;
  Chart.defaults.plugins.tooltip.titleColor = cssVar('--chart-tip-title');
  Chart.defaults.plugins.tooltip.bodyColor = cssVar('--chart-tick');
  Chart.defaults.plugins.tooltip.cornerRadius = 6;
  Chart.defaults.plugins.tooltip.displayColors = false;
  Chart.defaults.maintainAspectRatio = false;
  Chart.defaults.animation.duration = 320;
}

/** 换肤后刷新图表配色：默认项 + 已建图表的坐标轴 */
export function applyChartTheme() {
  chartDefaults();
  var uc = state.charts.usage;
  if (!uc) return;
  var sc = uc.options && uc.options.scales;
  if (sc) {
    if (sc.x) {
      sc.x.grid = sc.x.grid || {};
      sc.x.grid.color = cssVar('--chart-grid');
      sc.x.ticks = sc.x.ticks || {};
      sc.x.ticks.color = cssVar('--chart-tick');
    }
    if (sc.y) {
      sc.y.ticks = sc.y.ticks || {};
      sc.y.ticks.color = cssVar('--chart-tick');
    }
  }
  uc.update('none');
}

export function killChart(name) {
  if (state.charts[name]) { state.charts[name].destroy(); state.charts[name] = null; }
}

export function renderMaterialChart() {
  var groups = {};
  state.spools.forEach(function (s) {
    var f = filamentOf(s);
    var k = matKey(f.material);
    groups[k] = groups[k] || { weight: 0, count: 0 };
    groups[k].weight += num(s.remaining_weight);
    groups[k].count += 1;
  });
  var keys = Object.keys(groups).sort(function (a, b) { return groups[b].weight - groups[a].weight; });
  var total = keys.reduce(function (a, k) { return a + groups[k].weight; }, 0);

  var box = $('#materialBars');
  if (!box) return;

  if (!total || !keys.length) {
    box.innerHTML = '<div class="empty-state">暂无库存数据</div>';
    return;
  }

  box.innerHTML = keys.map(function (k) {
    var g = groups[k];
    var share = total ? (g.weight / total * 100) : 0;
    var name = k === 'OTHER' ? '其他材料' : k;
    return '<div class="mat-row">' +
      '<div class="mat-row-top">' +
      '<span class="mat-row-name"><i style="background:' + MAT_COLORS[k] + '"></i>' + esc(name) + '</span>' +
      '<span class="mat-row-val num">' + fmtWeight(g.weight) + ' · ' + g.count + ' 卷</span>' +
      '</div>' +
      '<div class="mat-row-track"><span style="width:' + share.toFixed(1) + '%;background:' + MAT_COLORS[k] + '"></span></div>' +
      '<span class="mat-row-share num">' + share.toFixed(1) + '%</span>' +
      '</div>';
  }).join('');
}

export function renderBrandChart() {
  var groups = {};
  state.spools.forEach(function (s) {
    var f = filamentOf(s);
    groups[f.vendor] = groups[f.vendor] || { count: 0, weight: 0, mats: {} };
    groups[f.vendor].count += 1;
    groups[f.vendor].weight += num(s.remaining_weight);
    groups[f.vendor].mats[f.material] = (groups[f.vendor].mats[f.material] || 0) + 1;
  });
  var names = Object.keys(groups).sort(function (a, b) {
    return groups[b].weight - groups[a].weight || groups[b].count - groups[a].count;
  });

  var box = $('#brandBars');
  if (!names.length) {
    box.innerHTML = '<div class="empty-state">暂无库存数据</div>';
    $('#brandDetail').hidden = true;
    return;
  }

  // 条长与占比统一按「库存重量」计算，与材料类型分布口径一致
  var totalW = names.reduce(function (a, n) { return a + groups[n].weight; }, 0);
  box.innerHTML = names.map(function (n) {
    var g = groups[n];
    var share = totalW ? (g.weight / totalW * 100) : 0;
    return '<div class="brand-row' + (state.brand === n ? ' is-on' : '') + '" data-brand="' + esc(n) + '">' +
      '<div class="brand-row-top">' +
      '<span class="brand-row-name">' + esc(n) + '</span>' +
      '<span class="brand-row-val num">' + g.count + ' 卷 · ' + fmtWeight(g.weight) + '</span>' +
      '</div>' +
      '<div class="brand-row-track"><span style="width:' + share.toFixed(1) + '%"></span></div>' +
      '<span class="brand-row-share num">' + share.toFixed(1) + '%</span>' +
      '</div>';
  }).join('');

  $$('#brandBars .brand-row').forEach(function (el) {
    el.onclick = function () {
      var n = el.getAttribute('data-brand');
      state.brand = state.brand === n ? null : n;
      renderBrandChart();
      renderBrandDetail();
    };
  });

  renderBrandDetail();
}

export function renderBrandDetail() {
  var box = $('#brandDetail');
  if (!state.brand) { box.hidden = true; return; }
  var list = state.spools.filter(function (s) { return filamentOf(s).vendor === state.brand; });
  var weight = list.reduce(function (a, s) { return a + num(s.remaining_weight); }, 0);
  var mats = {};
  list.forEach(function (s) { var m = filamentOf(s).material; mats[m] = (mats[m] || 0) + 1; });
  var matTxt = Object.keys(mats).map(function (m) { return m + ' × ' + mats[m]; }).join('、');
  box.hidden = false;
  box.innerHTML = '<button type="button" class="close-x" id="brandClose">✕</button>' +
    '<b>' + esc(state.brand) + '</b> · ' + list.length + ' 卷 · 剩余 ' + fmtWeight(weight) +
    '<br>' + esc(matTxt || '无材料信息');
  var btn = $('#brandClose');
  if (btn) btn.onclick = function () { state.brand = null; renderBrandChart(); renderBrandDetail(); };
}
