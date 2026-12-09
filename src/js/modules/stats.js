/* ===========================================================
   总览核心指标卡
   —— 五张卡内部结构各不相同：材料点阵 / 堆叠条 / 环形仪表 /
      槽位占用图 / 预警分段条，全部来自 Spoolman 真实数据。
   =========================================================== */
import { state } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { num, fmtWeight, fmtDelta } from '../core/format.js';
import { MAT_COLORS } from '../core/constants.js';
import {
  boundTrayOf, statusOf, filamentOf,
  materialStats, trayList, boundOf
} from '../core/spools.js';

export function computeSnapshot() {
  var cur = {
    ts: Date.now(),
    count: state.spools.length,
    weight: state.spools.reduce(function (a, s) { return a + num(s.remaining_weight); }, 0),
    bound: state.spools.filter(function (s) { return boundTrayOf(s); }).length,
    usable: state.spools.filter(function (s) { return num(s.remaining_weight) > 0; }).length,
    low: state.spools.filter(function (s) { return statusOf(s).key === 'low'; }).length,
    used: state.spools.reduce(function (a, s) { return a + num(s.used_weight); }, 0)
  };
  state.cur = cur;
  try {
    var raw = localStorage.getItem('spoolman_dash_snapshot');
    state.snap = raw ? JSON.parse(raw) : null;
    if (state.snap && state.snap.ts === cur.ts) state.snap = null;
    localStorage.setItem('spoolman_dash_snapshot', JSON.stringify(cur));
  } catch (e) { state.snap = null; }
}

function deltaHtml(cur, prevKey, unit) {
  if (!state.snap) return '<span class="ov-card__sub">首次记录</span>';
  var d = num(state.cur[prevKey]) - num(state.snap[prevKey]);
  var txt = fmtDelta(d, unit);
  if (txt === null) return '<span class="ov-card__sub">—</span>';
  var cls = d > 0 ? 'delta-up' : d < 0 ? 'delta-down' : '';
  return '<span class="ov-card__sub">较上次 <span class="' + cls + '">' + esc(txt) + '</span></span>';
}

var ARROW = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 12h14M13 6l6 6-6 6"/></svg>';

function foot(txt) {
  return '<span class="ov-card__foot">' + esc(txt) + ARROW + '</span>';
}

/* ── 卡 1：耗材总数 ── 材料点阵（真实材料类型与卷数） */
function cardCount(cur, mats) {
  var chips = mats.length
    ? mats.map(function (m) {
        var name = m.key === 'OTHER' ? '其他' : m.key;
        return '<span class="ov-chip"><i style="background:' + MAT_COLORS[m.key] + '"></i>' +
          esc(name) + '<b class="num">' + m.count + '</b></span>';
      }).join('')
    : '<span class="ov-chip is-empty">暂无耗材</span>';

  return '<a class="ov-card ov-card--count" href="#/inventory/list">' +
    '<span class="ov-card__label">耗材总数</span>' +
    '<span class="ov-card__value num">' + cur.count + '<u>卷</u></span>' +
    deltaHtml(cur, 'count', 'count') +
    '<span class="ov-card__body ov-chips">' + chips + '</span>' +
    foot('查看库存明细') +
    '</a>';
}

/* ── 卡 2：库存总重量 ── 按材料的堆叠占比条 */
function cardWeight(cur, mats) {
  var total = cur.weight || 0;
  var seg = '';
  var legend = '';
  mats.forEach(function (m) {
    if (total <= 0) return;
    var share = m.weight / total * 100;
    if (share <= 0) return;
    seg += '<i style="width:' + share.toFixed(2) + '%;background:' + MAT_COLORS[m.key] + '"></i>';
  });
  var top = mats.slice(0, 3).map(function (m) {
    var name = m.key === 'OTHER' ? '其他' : m.key;
    return '<span><i style="background:' + MAT_COLORS[m.key] + '"></i>' + esc(name) +
      '<b class="num">' + (total ? (m.weight / total * 100).toFixed(0) : 0) + '%</b></span>';
  }).join('');

  return '<a class="ov-card ov-card--weight" href="#/inventory/material">' +
    '<span class="ov-card__label">库存总重量</span>' +
    '<span class="ov-card__value num">' + (total / 1000).toFixed(2) + '<u>kg</u></span>' +
    '<span class="ov-card__sub">剩余 ' + fmtWeight(total) + ' · 已用 ' + fmtWeight(cur.used) + '</span>' +
    '<span class="ov-card__body">' +
      '<span class="ov-stack" role="img" aria-label="按材料占比">' + (seg || '<i style="width:100%"></i>') + '</span>' +
      '<span class="ov-stack-legend">' + top + '</span>' +
    '</span>' +
    foot('材料分布') +
    '</a>';
}

/* ── 卡 3：可用耗材 ── 环形仪表（可用率） */
function cardUsable(cur) {
  var total = cur.count || 0;
  var usable = cur.usable || 0;
  var rate = total ? usable / total : 0;
  var C = 2 * Math.PI * 26;
  var dash = (C * rate).toFixed(2);

  var ring = '<svg class="ov-gauge" viewBox="0 0 64 64" aria-hidden="true">' +
    '<circle class="ov-gauge__track" cx="32" cy="32" r="26"/>' +
    '<circle class="ov-gauge__val" cx="32" cy="32" r="26" stroke-dasharray="' + dash + ' ' + (C - dash).toFixed(2) + '"/>' +
    '</svg>';

  var out = total - usable;

  return '<a class="ov-card ov-card--usable" href="#/inventory/list">' +
    '<span class="ov-card__label">可用耗材</span>' +
    '<span class="ov-card__split">' +
      '<span class="ov-card__value num">' + usable + '<u>卷</u></span>' +
      '<span class="ov-gauge-wrap">' + ring +
        '<span class="ov-gauge__txt num">' + Math.round(rate * 100) + '<i>%</i></span>' +
      '</span>' +
    '</span>' +
    '<span class="ov-card__sub">剩余大于 0 g · 共 ' + total + ' 卷</span>' +
    '<span class="ov-card__body">' +
      '<span class="ov-split" role="img" aria-label="可用与耗尽占比">' +
        '<i class="is-ok" style="width:' + (rate * 100).toFixed(1) + '%"></i>' +
        (out ? '<i class="is-off" style="width:' + ((1 - rate) * 100).toFixed(1) + '%"></i>' : '') +
      '</span>' +
      '<span class="ov-split-legend">' +
        '<span><i class="is-ok"></i>可用 <b class="num">' + usable + '</b></span>' +
        '<span><i class="is-off"></i>耗尽 <b class="num">' + out + '</b></span>' +
      '</span>' +
    '</span>' +
    foot('查看可用清单') +
    '</a>';
}

/* ── 卡 4：已绑定托盘 ── 槽位占用图（真实槽位与耗材颜色） */
function cardTray(cur) {
  var trays = trayList();
  var dots = '';
  var groups = {};
  var boundGroups = {};
  trays.forEach(function (t) {
    var sp = boundOf(t.id);
    var hex = sp ? (filamentOf(sp).color || '') : (t.color && t.color !== '#00000000' ? t.color : '');
    var cls = sp ? 'is-on' : 'is-off';
    var title = t.meta.label + ' · ' + (sp ? filamentOf(sp).name : '未绑定');
    dots += '<i class="ov-slot ' + cls + '"' + (hex ? ' style="background:' + esc(hex) + '"' : '') +
      ' title="' + esc(title) + '"></i>';
    groups[t.meta.group] = (groups[t.meta.group] || 0) + 1;
    if (sp) boundGroups[t.meta.group] = (boundGroups[t.meta.group] || 0) + 1;
  });
  if (!dots) dots = '<span class="ov-card__sub">未读取到槽位</span>';

  // 分组占用情况：AMS 1 · 4/4 槽位已绑
  var groupTxt = Object.keys(groups).map(function (g) {
    var b = boundGroups[g] || 0;
    return esc(g) + ' ' + b + '/' + groups[g] + ' 槽';
  }).join(' · ');

  return '<a class="ov-card ov-card--tray" href="#/trays">' +
    '<span class="ov-card__label">已绑定托盘</span>' +
    '<span class="ov-card__value num">' + cur.bound + '<u>个槽位</u></span>' +
    '<span class="ov-card__sub">' + (groupTxt || '设备槽位未知') + '</span>' +
    '<span class="ov-card__body ov-slots">' + dots + '</span>' +
    foot('查看托盘状态') +
    '</a>';
}

/* ── 卡 5：低库存 ── 预警分级条（真实分级数量） */
function cardLow(cur) {
  var low = [];
  var out = 0;
  state.spools.forEach(function (s) {
    var st = statusOf(s);
    if (st.key === 'out') out++;
    else if (st.key === 'low') low.push(st.pct);
  });
  var crit = low.filter(function (p) { return p <= 10; }).length;
  var mild = low.length - crit;
  var total = low.length + out || 1;
  var seg = '';
  if (out) seg += '<i class="is-danger" style="width:' + (out / total * 100).toFixed(1) + '%"></i>';
  if (crit) seg += '<i class="is-warn" style="width:' + (crit / total * 100).toFixed(1) + '%"></i>';
  if (mild) seg += '<i class="is-soft" style="width:' + (mild / total * 100).toFixed(1) + '%"></i>';

  var legend = '<span><i class="is-danger"></i>已耗尽 <b class="num">' + out + '</b></span>' +
    '<span><i class="is-warn"></i>即将耗尽 <b class="num">' + crit + '</b></span>' +
    '<span><i class="is-soft"></i>偏低 <b class="num">' + mild + '</b></span>';

  // 没有任何低库存时给出健康状态，而不是一条无意义的空条
  var body = (out || low.length)
    ? '<span class="ov-seg" role="img" aria-label="低库存分级">' + seg + '</span>' +
      '<span class="ov-seg-legend">' + legend + '</span>'
    : '<span class="ov-ok-note"><i></i>所有耗材库存充足，暂无低库存</span>';

  return '<a class="ov-card ov-card--low' + (cur.low || out ? ' has-alert' : '') + '" href="#/inventory/list">' +
    '<span class="ov-card__label">低库存</span>' +
    '<span class="ov-card__value num">' + cur.low + '<u>卷</u></span>' +
    '<span class="ov-card__sub">剩余低于 30%</span>' +
    '<span class="ov-card__body">' + body + '</span>' +
    foot('前往库存处理') +
    '</a>';
}

export function renderStats() {
  var cur = state.cur || { count: 0, weight: 0, bound: 0, usable: 0, low: 0, used: 0 };
  var mats = materialStats();
  $('#statGrid').innerHTML =
    cardCount(cur, mats) +
    cardWeight(cur, mats) +
    cardUsable(cur) +
    cardTray(cur) +
    cardLow(cur);
}
