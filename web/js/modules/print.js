/* ===========================================================
   当前打印：实时进度、层数与本次用料
   =========================================================== */
import { state } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { num, r1, fmtTime } from '../core/format.js';
import { NOZZLE_CN } from '../core/constants.js';
import { trayList, printerPrefixOf, classifyTray, printSpoolTargets, filamentOf } from '../core/spools.js';
import { fetchHAState, AMS_STATUS_CN } from './trays.js';
import { openLogModal } from './log-usage.js';

export var PRINT_KEYS = [
  'print_status', 'print_progress', 'print_weight', 'remaining_time',
  'end_time', 'start_time', 'task_name', 'current_layer',
  'total_layer_count', 'active_nozzle', 'current_stage'
];

export var PRINT_STATUS_CN = {
  running: '打印中', paused: '已暂停', prepare: '准备中',
  finished: '已完成', finish: '已完成', failed: '失败',
  idle: '空闲', init: '初始化', slicing: '切片中',
  offline: '离线', unknown: '未知'
};

export function currentPrinterPrefix() {
  if (state.ams && state.ams.printerPrefix) return state.ams.printerPrefix;
  var trays = trayList();
  for (var i = 0; i < trays.length; i++) {
    var p = printerPrefixOf(trays[i].id);
    if (p) return p;
  }
  return '';
}

export function slotNameToTrayId(name, prefix) {
  var m = String(name || '').match(/^AMS\s+(\d+)\s+Tray\s+(\d+)$/i);
  if (m) return prefix + '_ams_' + m[1] + '_tray_' + m[2];
  if (/^external spool 2$/i.test(name)) return prefix + '_externalspool2_external_spool';
  if (/^external spool$/i.test(name)) return prefix + '_externalspool_external_spool';
  return '';
}

export function loadPrintState() {
  var prefix = currentPrinterPrefix();
  if (!prefix) return Promise.resolve(null);

  var tasks = PRINT_KEYS.map(function (k) {
    return fetchHAState('sensor.' + prefix + '_' + k).then(function (e) {
      return { k: k, e: e };
    });
  });

  return Promise.all(tasks).then(function (rs) {
    var raw = { prefix: prefix, ok: 0 };
    rs.forEach(function (r) {
      if (!r.e) return;
      raw.ok++;
      raw[r.k] = r.e.state;
      if (r.k === 'print_weight' || r.k === 'task_name') {
        raw[r.k + 'Attr'] = r.e.attributes || {};
      }
    });
    if (!raw.ok) return null;

    // 本次任务在各槽位的用料
    var slotUse = [];
    var wAttr = raw.print_weightAttr || {};
    Object.keys(wAttr).forEach(function (name) {
      var tid = slotNameToTrayId(name, prefix);
      if (!tid) return;
      slotUse.push({ trayId: tid, slotName: name, weight: num(wAttr[name]) });
    });

    var status = String(raw.print_status || '').toLowerCase();
    return {
      prefix: prefix,
      running: status === 'running',
      status: status,
      statusCn: PRINT_STATUS_CN[status] || (raw.print_status || '未知'),
      taskName: raw.task_name || '',
      progress: num(raw.print_progress),
      weight: num(raw.print_weight),
      remainingTime: num(raw.remaining_time),   // 单位：小时
      startTime: raw.start_time || '',
      endTime: raw.end_time || '',
      layer: num(raw.current_layer),
      totalLayer: num(raw.total_layer_count),
      nozzle: raw.active_nozzle || '',
      stage: raw.current_stage || '',
      slotUse: slotUse,
      amsMapping: raw.task_nameAttr.ams_mapping || []
    };
  });
}

/* ── AMS 状态摘要：状态机 + 耗材检测异常 ──
   数据来自 Home Assistant 的 AMS 实体，与托盘页同一份来源。 */
function amsSummaryHtml() {
  var ams = state.ams;
  if (!ams || !ams.trays) return '';

  var prefix = Object.keys(ams.ams || {})[0] || '';
  var a = (ams.ams && ams.ams[prefix]) || {};
  var stKey = String(a.status || 'unknown');
  var stCn = AMS_STATUS_CN[stKey] || stKey;
  var busy = stKey !== 'idle' && stKey !== 'unknown';

  var total = 0, loaded = 0, anomalies = [];
  Object.keys(ams.trays).forEach(function (tid) {
    var d = ams.trays[tid];
    if (!d) return;
    total++;
    if (d.hasSpool) loaded++;
    var label = classifyTray(tid).label;
    // unknown：Home Assistant 未能识别槽内耗材类型，属于检测异常
    if (d.unknown) anomalies.push({ label: label, text: '耗材检测异常' });
  });

  var tags = '<span class="ams-tag' + (busy ? ' is-busy' : ' is-ok') + '"><i></i>AMS ' + esc(stCn) + '</span>';
  if (total) {
    tags += '<span class="ams-tag is-plain">槽位有料 ' + loaded + ' / ' + total + '</span>';
  }
  // 异常逐条列出，最多 3 条
  anomalies.slice(0, 3).forEach(function (an) {
    tags += '<span class="ams-tag is-warn"><i></i>' + esc(an.label) + ' ' + esc(an.text) + '</span>';
  });
  if (anomalies.length > 3) {
    tags += '<span class="ams-tag is-warn"><i></i>另有 ' + (anomalies.length - 3) + ' 个槽位异常</span>';
  }

  return '<div class="print-ams"><span class="pf-label">AMS 状态</span>' +
    '<span class="print-ams-tags">' + tags + '</span></div>';
}

/* ── 本次用料：耗材名称 / 槽位 / 已用重量 ── */
function filamentUseHtml(targets) {
  if (!targets.length) return '';
  var items = targets.map(function (t) {
    var sp = t.spool;
    var f = sp ? filamentOf(sp) : null;
    var hex = f ? (f.color || '#8A93A3') : '#8A93A3';
    var name = f ? (f.vendor + ' · ' + f.name) : t.slotName;
    var href = sp ? '#/inventory/list?focus=' + sp.id : '#/inventory/list';
    return '<a class="fil-item" href="' + href + '">' +
      '<i class="fil-dot" style="background:' + esc(hex) + '"></i>' +
      '<span class="fil-name">' + esc(name) + '</span>' +
      '<span class="fil-slot">' + esc(t.trayLabel) + '</span>' +
      '<span class="fil-w num">' + r1(t.weight) + ' g</span>' +
      '</a>';
  }).join('');

  return '<div class="print-fil">' +
    '<span class="pf-label">本次用料</span>' +
    '<span class="print-fil-list">' + items + '</span>' +
    '</div>';
}

export function renderPrintLive() {
  var sec = $('#printLive');
  var host = $('#printCard');
  var desc = $('#printDesc');
  if (!sec || !host) return;

  var p = state.print;
  if (!p) {
    sec.hidden = true;
    updatePrintPill();
    return;
  }
  sec.hidden = false;

  var targets = printSpoolTargets(p);

  // 空闲且没有任务信息：只给一句状态，不占版面
  if (!p.running && !p.taskName) {
    if (desc) desc.textContent = '当前没有打印任务';
    host.innerHTML = '<div class="print-idle">当前没有打印任务</div>';
    updatePrintPill();
    return;
  }

  if (desc) {
    desc.textContent = p.running
      ? '实时读取 Home Assistant 打印状态'
      : '最近一次打印（' + (p.statusCn || '未知') + '）';
  }

  var pctVal = Math.max(0, Math.min(100, p.progress));
  var head = '<div class="print-top">' +
    '<div class="print-ident">' +
      '<span class="print-badge' + (p.running ? '' : ' is-done') + '">' + esc(p.statusCn) + '</span>' +
      '<div class="print-task" title="' + esc(p.taskName) + '">' + esc(p.taskName || '未命名任务') + '</div>' +
    '</div>' +
    '<div class="print-side">' +
      '<div class="print-pct num">' + pctVal.toFixed(0) + '<u>%</u></div>' +
      // 阶段名走一遍状态映射，避免同卡内中英混排（idle → 空闲）
      '<div class="print-stage">' + (p.stage ? esc(PRINT_STATUS_CN[p.stage] || p.stage) : (p.running ? '打印中' : '已结束')) + '</div>' +
    '</div>' +
    '</div>';

  var bar = '<div class="print-bar"><span style="width:' + pctVal.toFixed(1) + '%"></span></div>';

  var facts = '<div class="print-facts">';
  if (p.totalLayer > 0) {
    facts += pf('当前层数', p.layer + ' <u>/ ' + p.totalLayer + '</u>');
  }
  if (p.remainingTime > 0 && p.running) {
    facts += pf('剩余时间', r1(p.remainingTime) + ' <u>h</u>');
  }
  if (p.endTime) facts += pf('预计完成', fmtTime(p.endTime).slice(5));
  if (p.startTime) facts += pf('开始时间', fmtTime(p.startTime).slice(5));
  if (p.nozzle) facts += pf('喷嘴', NOZZLE_CN[p.nozzle] || p.nozzle);
  if (p.weight > 0) facts += pf('打印重量', r1(p.weight) + ' <u>g</u>');
  facts += '</div>';

  // 提示：AMS 余量监测未开启时消耗不会自动入账
  var note = '';
  var autoOk = state.ams && state.ams.trays && Object.keys(state.ams.trays).some(function (tid) {
    var d = state.ams.trays[tid];
    return d && d.remainingWeightG !== null && d.remainingWeightG !== undefined;
  });
  if (!autoOk) {
    note = '<p class="print-note-line">AMS 余量监测未开启，本次消耗不会自动入库，可手动补记。</p>';
  }

  var btn = '';
  if (targets.length) {
    btn = '<div class="print-actions">' +
      '<span class="print-actions__hint">已用重量按 Spoolman 增量接口写入，不会覆盖历史</span>' +
      '<button type="button" class="btn btn-primary" id="btnLogUse">补记本次消耗</button>' +
      '</div>';
  }

  host.innerHTML = head + bar + facts +
    filamentUseHtml(targets) +
    amsSummaryHtml() +
    note + btn;

  var b = $('#btnLogUse');
  if (b) b.onclick = function () { openLogModal(p); };

  updatePrintPill();
}

export function pf(label, value, wide) {
  return '<div class="pf' + (wide ? ' is-wide' : '') + '">' +
    '<span class="pf-label">' + esc(label) + '</span>' +
    '<span class="pf-value">' + value + '</span></div>';
}

export function refreshPrint() {
  return loadPrintState().then(function (p) {
    state.print = p;
    renderPrintLive();
  }).catch(function () { /* 打印状态读取失败不影响其它模块 */ });
}

export function updatePrintPill() {
  var pill = $('#printPill');
  if (!pill) return;
  var p = state.print;
  if (p && p.running) {
    pill.hidden = false;
    var num = $('#printPillNum');
    if (num) num.textContent = p.progress.toFixed(0) + '%';
  } else {
    pill.hidden = true;
  }
}
