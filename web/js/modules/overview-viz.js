/* ===========================================================
   总览 · 库存数据可视化
   —— 材料构成环形图 / 材料重量比例条 / 真实颜色分布 / 低库存清单
   —— 全部来自 Spoolman 真实数据，没有数据的项显示空状态。
   =========================================================== */
import { state } from '../core/state.js';
import { $, $$, esc } from '../core/dom.js';
import { num, r1, fmtWeight, pct } from '../core/format.js';
import { MAT_COLORS } from '../core/constants.js';
import { materialStats, colorStats, lowSpools, trayList, boundOf, filamentOf } from '../core/spools.js';
import { emptyBlock } from '../core/ui.js';

var R = 60;
var C = 2 * Math.PI * R;

/** 材料构成环形图（SVG，不引第三方图表库） */
function donutHtml(mats, total) {
  var segs = '';
  var offset = 0;
  mats.forEach(function (m) {
    if (total <= 0 || m.weight <= 0) return;
    var len = C * (m.weight / total);
    segs += '<circle class="ov-ring__seg" cx="80" cy="80" r="' + R + '"' +
      ' stroke="' + MAT_COLORS[m.key] + '"' +
      ' stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) + '"' +
      ' stroke-dashoffset="' + (-offset).toFixed(2) + '"></circle>';
    offset += len;
  });

  var legend = mats.map(function (m) {
    var name = m.key === 'OTHER' ? '其他材料' : m.key;
    var share = total ? (m.weight / total * 100) : 0;
    return '<span class="ov-ring-legend__item">' +
      '<i style="background:' + MAT_COLORS[m.key] + '"></i>' +
      '<span class="ov-ring-legend__name">' + esc(name) + '</span>' +
      '<span class="ov-ring-legend__val num">' + fmtWeight(m.weight) + '</span>' +
      '<span class="ov-ring-legend__pct num">' + share.toFixed(1) + '%</span>' +
      '</span>';
  }).join('');

  return '<svg class="ov-ring" viewBox="0 0 160 160" role="img" aria-label="材料构成环形图">' +
    '<circle class="ov-ring__track" cx="80" cy="80" r="' + R + '"></circle>' +
    '<g class="ov-ring__segs">' + segs + '</g>' +
    '<text class="ov-ring__val" x="80" y="76" text-anchor="middle">' + (total / 1000).toFixed(2) + '</text>' +
    '<text class="ov-ring__unit" x="80" y="94" text-anchor="middle">kg 库存</text>' +
    '</svg>' +
    '<div class="ov-ring-legend">' + legend + '</div>';
}

/** 材料库存重量：容量条（剩余 / 已用）+ 各材料比例条 */
function matListHtml(mats, total, used) {
  if (!mats.length) return emptyBlock('暂无库存数据', 'Spoolman 中还没有耗材记录');
  var init = total + used;
  var usedPct = init ? (used / init * 100) : 0;

  var cap = '<div class="ov-cap">' +
    '<div class="ov-cap__bar">' +
      '<i class="is-remain" style="width:' + (100 - usedPct).toFixed(1) + '%"></i>' +
      '<i class="is-used" style="width:' + usedPct.toFixed(1) + '%"></i>' +
    '</div>' +
    '<div class="ov-cap__legend">' +
      '<span><i class="is-remain"></i>剩余 <b class="num">' + fmtWeight(total) + '</b></span>' +
      '<span><i class="is-used"></i>已用 <b class="num">' + fmtWeight(used) + '</b></span>' +
      '<span>初始 <b class="num">' + fmtWeight(init) + '</b></span>' +
    '</div>' +
    '</div>';

  var rows = mats.map(function (m) {
    var name = m.key === 'OTHER' ? '其他材料' : m.key;
    var share = total ? (m.weight / total * 100) : 0;
    return '<a class="ov-mat" href="#/inventory/material">' +
      '<span class="ov-mat__top">' +
        '<span class="ov-mat__name"><i style="background:' + MAT_COLORS[m.key] + '"></i>' + esc(name) + '</span>' +
        '<span class="ov-mat__val num">' + fmtWeight(m.weight) + ' · ' + m.count + ' 卷</span>' +
      '</span>' +
      '<span class="ov-mat__track"><span style="width:' + share.toFixed(1) + '%;background:' + MAT_COLORS[m.key] + '"></span></span>' +
      '<span class="ov-mat__pct num">' + share.toFixed(1) + '%</span>' +
      '</a>';
  }).join('');

  return cap + rows;
}

/** 颜色分布：按重量的占比条 + 真实 HEX 色块墙 */
function colorListHtml(colors) {
  if (!colors.length) return emptyBlock('暂无颜色数据', '耗材档案里没有 color_hex');
  var total = colors.reduce(function (a, c) { return a + c.weight; }, 0);

  var bar = colors.map(function (c) {
    var share = total ? (c.weight / total * 100) : 0;
    return '<i style="width:' + share.toFixed(2) + '%;background:' + esc(c.hex) + '"' +
      ' title="' + esc(c.hex.toUpperCase() + ' · ' + c.count + ' 卷') + '"></i>';
  }).join('');

  var swatches = colors.map(function (c) {
    return '<a class="ov-swatch" href="#/inventory/color"' +
      ' style="--sw:' + esc(c.hex) + '"' +
      ' title="' + esc(c.hex.toUpperCase() + ' · ' + c.count + ' 卷 · ' + fmtWeight(c.weight)) + '">' +
      '<i></i><span>' + esc(c.hex.toUpperCase()) + '</span></a>';
  }).join('');

  return '<span class="ov-color-bar">' + bar + '</span>' +
    '<span class="ov-swatch-wall">' + swatches + '</span>' +
    '<span class="ov-color-note">共 ' + colors.length + ' 种颜色 · 按剩余重量占比</span>';
}

/** 低库存耗材：按剩余比例升序，低于 30% 的排在前面并高亮 */
function lowListHtml() {
  // 取剩余比例最低的几卷（含未低库存的），保证面板始终有可读内容
  var list = lowSpools(101).slice(0, 5);
  if (!list.length) {
    return '<div class="ov-low-empty">' +
      '<span class="ov-low-empty__dot"></span>' +
      '<span>暂无库存数据</span>' +
      '</div>';
  }
  return list.map(function (x) {
    var f = x.filament;
    var hex = f.color || '#8A93A3';
    var lv = x.remain <= 0 ? 'is-danger' : (x.p <= 10 ? 'is-warn' : (x.p < 30 ? 'is-mid' : 'is-soft'));
    return '<a class="ov-low' + (x.p < 30 ? ' is-low' : '') + '" href="#/inventory/list?focus=' + x.spool.id + '">' +
      '<span class="ov-low__dot" style="background:' + esc(hex) + '"></span>' +
      '<span class="ov-low__main">' +
        '<span class="ov-low__name">' + esc(f.vendor + ' · ' + f.name) + '</span>' +
        '<span class="ov-low__meta">' + esc(f.material) + ' · 剩余 ' + r1(x.remain) + ' g</span>' +
      '</span>' +
      '<span class="ov-low__bar ' + lv + '"><span style="width:' + Math.max(2, x.p).toFixed(1) + '%"></span></span>' +
      '<span class="ov-low__pct num">' + x.p.toFixed(0) + '%</span>' +
      '</a>';
  }).join('');
}

/** 设备槽位用料：每个槽位装的真实耗材与剩余量 */
function slotListHtml() {
  var trays = trayList();
  if (!trays.length) {
    return '<div class="ov-low-empty"><span class="ov-low-empty__dot"></span>' +
      '<span>未读取到设备槽位</span></div>';
  }
  return trays.map(function (t) {
    var sp = boundOf(t.id);
    var d = state.ams && state.ams.trays ? state.ams.trays[t.id] : null;
    var hex = '';
    var name = '未装料';
    var meta = t.type && t.type !== 'Empty' ? t.type : '空槽';
    var pctTxt = '';
    var lv = '';
    if (sp) {
      var f = filamentOf(sp);
      hex = f.color || '';
      name = f.name;
      var total = num(sp.initial_weight) || num(f.weight);
      var p = pct(sp.remaining_weight, total);
      // 剩余量按状态分级着色：充足=绿、偏低=琥珀、告急=红
      lv = p <= 10 ? ' is-danger' : (p <= 30 ? ' is-warn' : ' is-ok');
      meta = f.vendor + ' · ' + f.material + ' · ' + r1(sp.remaining_weight) + ' g';
      pctTxt = p.toFixed(0) + '%';
    }
    var feeding = state.activeTrayName && t.name === state.activeTrayName;
    return '<a class="ov-slotrow' + (sp ? ' is-bound' : '') + '" href="#/trays">' +
      '<span class="ov-slotrow__chip"' + (hex ? ' style="background:' + esc(hex) + '"' : '') + '></span>' +
      '<span class="ov-slotrow__main">' +
        '<span class="ov-slotrow__name">' + esc(t.meta.label) + (feeding ? ' · 供料中' : '') + '</span>' +
        '<span class="ov-slotrow__meta">' + esc(name) + ' · ' + esc(meta) + '</span>' +
      '</span>' +
      '<span class="ov-slotrow__pct num' + lv + '">' + (pctTxt || (d && d.active ? '供料' : '—')) + '</span>' +
      '</a>';
  }).join('');
}

export function renderOverviewViz() {
  var mats = materialStats();
  var colors = colorStats();
  var total = mats.reduce(function (a, m) { return a + m.weight; }, 0);
  var used = state.spools.reduce(function (a, s) { return a + num(s.used_weight); }, 0);

  var donut = $('#ovDonut');
  if (donut) {
    donut.innerHTML = total > 0
      ? donutHtml(mats, total)
      : emptyBlock('暂无库存数据', 'Spoolman 中还没有耗材记录');
  }

  var matList = $('#ovMatList');
  if (matList) matList.innerHTML = matListHtml(mats, total, used);

  var colorList = $('#ovColorList');
  if (colorList) colorList.innerHTML = colorListHtml(colors);

  var lowList = $('#ovLowList');
  if (lowList) lowList.innerHTML = lowListHtml();

  var slotList = $('#ovSlotList');
  if (slotList) slotList.innerHTML = slotListHtml();
}
