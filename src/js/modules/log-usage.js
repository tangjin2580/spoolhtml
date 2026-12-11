/* ===========================================================
   耗材用量手动补记（Spoolman use 增量写入）

   ⚠️ 写保护设计（2026-12-11 事故后加固）
   Spoolman 的 use 接口是「增量累加」，且无法撤销、无法精确回滚。
   曾经因为「默认填整卷 1000g + 重复点击只警告不拦截」，
   8 秒内连点 5 次把一卷新料直接扣光。
   因此这里设三道防线：
     1) 输入框默认填「按进度折算的估算值」，不是整卷总量；
     2) 写入量不得超过该料卷当前剩余重量；
     3) 同一任务 + 同一料卷只允许写入一次，本地标记后按钮永久锁定。
   =========================================================== */
import { state } from '../core/state.js';
import { API } from '../core/api.js';
import { $, esc } from '../core/dom.js';
import { num, r1 } from '../core/format.js';
import { filamentOf, boundOf, boundTrayOf, printSpoolTargets } from '../core/spools.js';
import { load } from '../core/data.js';

function logMarkKey(spoolId, taskKey) {
  return 'spoolman_dash_log:' + spoolId + ':' + taskKey;
}

/** 读取补记标记（含当时写入量），用于硬拦截重复写入 */
function loggedMark(spoolId, taskKey) {
  try {
    var raw = localStorage.getItem(logMarkKey(spoolId, taskKey));
    if (!raw) return null;
    var o = JSON.parse(raw);
    return o && typeof o === 'object' ? o : { ts: 0, amount: 0 };
  } catch (e) { return null; }
}

function logMarked(spoolId, taskKey) {
  return !!loggedMark(spoolId, taskKey);
}

function markLogged(spoolId, taskKey, amount) {
  try {
    localStorage.setItem(logMarkKey(spoolId, taskKey), JSON.stringify({ ts: Date.now(), amount: amount }));
  } catch (e) { /* 隐私模式下忽略 */ }
}

// 任务唯一标识：开始时间 + 任务名，避免同名任务互相影响
function printTaskKey(p) {
  return (p.startTime || '') + '|' + (p.taskName || '');
}

var logCtx = null;
var submitting = false;

/** 根据下拉框的当前值解析出目标料卷 */
function selectedSpool() {
  var v = $('#logSpoolSel').value;
  if (v.indexOf('spool:') === 0) {
    return state.spools.filter(function (s) { return String(s.id) === v.slice(6); })[0] || null;
  }
  return boundOf(v);
}

export function openLogModal(p) {
  var modal = $('#logModal');
  if (!modal) return;

  var targets = printSpoolTargets(p);
  if (!targets.length) return;

  var sel = $('#logSpoolSel');
  var opts = targets.map(function (t) {
    var label = t.trayLabel + ' → ' +
      (t.spool ? (filamentOf(t.spool).vendor + ' ' + filamentOf(t.spool).name) : '（未绑定料卷）');
    return '<option value="' + esc(t.trayId) + '"' + (t.spool ? '' : ' disabled') + '>' + esc(label) + '</option>';
  }).join('');
  // 目标全部未绑定时，退化为可选在库料卷，让用户自行指定
  var anyBound = targets.some(function (t) { return !!t.spool; });
  if (!anyBound) {
    // 标注每卷的位置：柜子里没上机的料卷不该被记消耗，写入时一眼可辨
    opts = state.spools.map(function (s) {
      var f = filamentOf(s);
      var where = s.location ? s.location : '未标注位置';
      return '<option value="spool:' + s.id + '">' + esc(f.vendor + ' ' + f.name) +
        '（' + r1(s.remaining_weight) + ' g · ' + esc(where) + '）</option>';
    }).join('');
  }
  sel.innerHTML = opts;

  $('#logTask').textContent = p.taskName || '未命名任务';
  logCtx = { print: p, taskKey: printTaskKey(p) };
  submitting = false;

  modal.hidden = false;
  syncLogFields();
}

export function syncLogFields() {
  if (!logCtx) return;
  var p = logCtx.print;
  var spool = selectedSpool();
  var btn = $('#logSubmit');
  var hint = $('#logHint');
  var input = $('#logInput');

  // 找到当前下拉项对应的槽位用量
  var v = $('#logSpoolSel').value;
  var t = null;
  (p.slotUse || []).forEach(function (s) { if (s.trayId === v) t = s; });

  var total = t ? t.weight : p.weight;
  var suggest = total * Math.max(0, Math.min(100, num(p.progress))) / 100;
  var remain = spool ? Math.max(0, num(spool.remaining_weight)) : 0;

  $('#logBefore').textContent = spool ? r1(spool.used_weight) + ' g' : '—';
  $('#logTotal').textContent = r1(total) + ' g';
  $('#logSuggest').textContent = r1(suggest) + ' g';

  // 硬上限：不能写入超过料卷剩余重量的值
  if (remain > 0) input.max = String(r1(remain));
  else input.removeAttribute('max');

  // 默认填「按进度折算」，不是整卷总量 —— 避免一打开就是 1000g
  if (document.activeElement !== input && !submitting) {
    input.value = suggest > 0 ? String(r1(Math.min(suggest, remain || suggest))) : '';
  }

  hint.className = 'log-hint';

  // 防线 3：同一任务 + 同一料卷已经补记过 → 直接锁死，不再允许写入
  var mark = spool ? loggedMark(spool.id, logCtx.taskKey) : null;
  if (mark) {
    hint.className = 'log-hint is-err';
    hint.textContent = '本次任务已对该料卷补记过 ' + r1(num(mark.amount)) + ' g，不能重复写入' +
      '（Spoolman 的 use 接口按增量累加，重复写会翻倍扣除）。' +
      '如需更正，请到 Spoolman 原生界面调整。';
    btn.disabled = true;
    btn.textContent = '已补记 · 不可重复';
    return;
  }

  // 写入进行中：锁住按钮
  if (submitting) {
    btn.disabled = true;
    btn.textContent = '写入中…';
    return;
  }

  btn.disabled = false;
  btn.textContent = '确认写入';

  if (spool && !boundTrayOf(spool)) {
    // 该料卷当前没有绑定任何槽位，说明它没在这台机器上
    hint.className = 'log-hint is-err';
    hint.textContent = '「' + filamentOf(spool).vendor + ' ' + filamentOf(spool).name + '」当前未绑定任何槽位' +
      '（位置：' + (spool.location || '未标注') + '），可能并未参与本次打印。' +
      '确认它确实用掉了，再写入本次消耗量。';
  } else if (p.running) {
    hint.textContent = '建议值按打印进度折算。Spoolman 的 use 接口按增量累加且无法撤销；' +
      '任务尚未结束，建议打印完成后再补记。';
  } else {
    hint.textContent = '建议值按打印进度折算。Spoolman 的 use 接口按增量累加且无法撤销，' +
      '请核对写入量后再确认。';
  }
}

export function closeLogModal() {
  var modal = $('#logModal');
  if (modal) modal.hidden = true;
  logCtx = null;
}

export function submitLogUse() {
  if (!logCtx || submitting) return;   // 防连点：写入中直接忽略
  var p = logCtx.print;
  var spool = selectedSpool();

  if (!spool) {
    var h = $('#logHint');
    h.className = 'log-hint is-err';
    h.textContent = '请选择一个已绑定的料卷。';
    return;
  }

  // 防线 3：提交时再查一次标记（防止 UI 状态与本地标记不同步）
  var mark = loggedMark(spool.id, logCtx.taskKey);
  if (mark) {
    var h3 = $('#logHint');
    h3.className = 'log-hint is-err';
    h3.textContent = '本次任务已对该料卷补记过 ' + r1(num(mark.amount)) + ' g，不能重复写入。';
    $('#logSubmit').disabled = true;
    return;
  }

  var amount = num($('#logInput').value);
  if (!(amount > 0)) {
    var h2 = $('#logHint');
    h2.className = 'log-hint is-err';
    h2.textContent = '请填写大于 0 的增量（单位 g）。';
    return;
  }

  // 防线 2：写入量不得超过剩余重量
  var remain = Math.max(0, num(spool.remaining_weight));
  if (remain > 0 && amount > remain + 0.05) {
    var h4 = $('#logHint');
    h4.className = 'log-hint is-err';
    h4.textContent = '写入量 ' + r1(amount) + ' g 超过该料卷当前剩余 ' + r1(remain) +
      ' g，已阻止。请核对后填写实际消耗量。';
    return;
  }

  var btn = $('#logSubmit');
  submitting = true;                    // 同步置锁，连点第二次会在函数入口被挡掉
  btn.disabled = true;
  btn.textContent = '写入中…';

  fetch(API.use + spool.id, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ use_weight: amount })
  }).then(function (r) {
    if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
    return r.json();
  }).then(function (res) {
    markLogged(spool.id, logCtx.taskKey, amount);
    submitting = false;
    // 成功后保持禁用：本次任务该料卷不许再写第二次
    btn.disabled = true;
    btn.textContent = '已写入 +' + r1(amount) + ' g';
    var h = $('#logHint');
    h.className = 'log-hint';
    h.textContent = '已写入：' + filamentOf(spool).vendor + ' ' + filamentOf(spool).name +
      ' 已用 ' + r1(res.used_weight) + ' g（本次 +' + r1(amount) + ' g）。' +
      '本次任务不再允许重复写入。';
    return load();
  }).catch(function (e) {
    submitting = false;
    btn.disabled = false;
    btn.textContent = '确认写入';
    var h = $('#logHint');
    h.className = 'log-hint is-err';
    h.textContent = '写入失败：' + (e.message || e);
  });
}
