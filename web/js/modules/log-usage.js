/* ===========================================================
   耗材用量手动补记（Spoolman use 增量写入）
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
function logMarked(spoolId, taskKey) {
  try { return !!localStorage.getItem(logMarkKey(spoolId, taskKey)); } catch (e) { return false; }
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

  modal.hidden = false;
  syncLogFields();
}

export function syncLogFields() {
  if (!logCtx) return;
  var p = logCtx.print;
  var v = $('#logSpoolSel').value;
  var spool = null, trayId = '';

  if (v.indexOf('spool:') === 0) {
    spool = state.spools.filter(function (s) { return String(s.id) === v.slice(6); })[0] || null;
  } else {
    trayId = v;
    spool = boundOf(trayId);
  }

  var t = null;
  (p.slotUse || []).forEach(function (s) { if (s.trayId === trayId) t = s; });

  var total = t ? t.weight : p.weight;
  var suggest = total * Math.max(0, Math.min(100, p.progress)) / 100;

  $('#logBefore').textContent = spool ? r1(spool.used_weight) + ' g' : '—';
  $('#logTotal').textContent = r1(total) + ' g';
  $('#logSuggest').textContent = r1(suggest) + ' g';

  var input = $('#logInput');
  if (document.activeElement !== input) {
    input.value = total > 0 ? String(r1(total)) : '';
  }

  var hint = $('#logHint');
  hint.className = 'log-hint';
  if (spool && logMarked(spool.id, logCtx.taskKey)) {
    hint.className = 'log-hint is-err';
    hint.textContent = '本次任务似乎已经补记过（本地标记），再次写入会重复累加，请确认。';
  } else if (spool && !boundTrayOf(spool)) {
    // 该料卷当前没有绑定任何槽位，说明它没在这台机器上，
    // 补记消耗多半是选错了 —— 明确提示，避免把柜子里的料记成已消耗
    hint.className = 'log-hint is-err';
    hint.textContent = '「' + filamentOf(spool).vendor + ' ' + filamentOf(spool).name + '」当前未绑定任何槽位' +
      '（位置：' + (spool.location || '未标注') + '），可能并未参与本次打印。' +
      '确认它确实用掉了，再写入本次消耗量。';
  } else if (p.running) {
    hint.textContent = 'Spoolman 的 use 接口按增量累加。此处填本次实际消耗量并累加到该料卷的已用重量上；' +
      '任务尚未结束，建议打印完成后再补记。';
  } else {
    hint.textContent = 'Spoolman 的 use 接口按增量累加。此处填本次实际消耗量并累加到该料卷的已用重量上。';
  }
}

export function closeLogModal() {
  var modal = $('#logModal');
  if (modal) modal.hidden = true;
  logCtx = null;
}

export function submitLogUse() {
  if (!logCtx) return;
  var p = logCtx.print;
  var v = $('#logSpoolSel').value;
  var spool = null, trayId = '';

  if (v.indexOf('spool:') === 0) {
    spool = state.spools.filter(function (s) { return String(s.id) === v.slice(6); })[0] || null;
  } else {
    trayId = v;
    spool = boundOf(trayId);
  }
  if (!spool) {
    var h = $('#logHint');
    h.className = 'log-hint is-err';
    h.textContent = '请选择一个已绑定的料卷。';
    return;
  }

  var amount = num($('#logInput').value);
  if (!(amount > 0)) {
    var h2 = $('#logHint');
    h2.className = 'log-hint is-err';
    h2.textContent = '请填写大于 0 的增量（单位 g）。';
    return;
  }

  var btn = $('#logSubmit');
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
    btn.disabled = false;
    btn.textContent = '确认写入';
    var h = $('#logHint');
    h.className = 'log-hint';
    h.textContent = '已写入：' + filamentOf(spool).vendor + ' ' + filamentOf(spool).name +
      ' 已用 ' + r1(res.used_weight) + ' g（本次 +' + r1(amount) + ' g）。';
    return load();
  }).catch(function (e) {
    btn.disabled = false;
    btn.textContent = '确认写入';
    var h = $('#logHint');
    h.className = 'log-hint is-err';
    h.textContent = '写入失败：' + (e.message || e);
  });
}
