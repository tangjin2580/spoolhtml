/* ===========================================================
   AMS 设备托盘：占用状态、供料判定与槽位绑定
   =========================================================== */
import { state } from '../core/state.js';
import { API } from '../core/api.js';
import { $, $$, esc } from '../core/dom.js';
import { num, normHex, r1, pct, fmtWeight, blobInk } from '../core/format.js';
import { NOZZLE_CN } from '../core/constants.js';
import { trayList, boundTrayOf, filamentOf, boundOf, amsPrefixOf, printerPrefixOf, statusOf } from '../core/spools.js';
import { emptyBlock } from '../core/ui.js';
import { bindSpool } from './binding.js';

export function spoolOptionsHtml(selectedId) {
  var opts = state.spools.map(function (s) {
    var f = filamentOf(s);
    var label = f.vendor + ' · ' + f.name + ' · ' + fmtWeight(s.remaining_weight);
    var bound = boundTrayOf(s);
    var tag = bound ? ' ·已占用' : '';
    return '<option value="' + s.id + '"' + (String(s.id) === String(selectedId) ? ' selected' : '') + '>' +
      esc(label + tag) + '</option>';
  }).join('');
  return '<option value="">选择料卷…</option>' + opts;
}

export var TRAY_FLAG = {
  SPOOL: 0x01,     // 槽内有卷
  METADATA: 0x02,  // 已读取耗材元信息
  MOTION: 0x04,    // 正在运动（送料/退料）
  STEADY: 0x08,    // 静止稳定
  RFID: 0x10       // RFID 标签已识别
};

export var AMS_STATUS_CN = {
  idle: '闲置',
  changing_filament: '换料中',
  heating_nozzle: '加热喷嘴',
  cutting_filament: '切料中',
  pulling_back_filament: '退料中',
  pushing_new_filament: '送料中',
  purging_old_filament: '清料中',
  checking_position: '检查位置',
  rfid_identifying: 'RFID 识别中',
  filament_loaded: '已上料',
  calibration: '校准中',
  cold_pull: '冷拔',
  self_check: '自检中',
  debug: '调试',
  unknown: '未知'
};

export function fetchHAState(entityId) {
  return fetch(API.haState + entityId, { headers: { Accept: 'application/json' } })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .catch(function () { return null; });
}

export function parseAmsTray(entity) {
  if (!entity) return null;
  var a = entity.attributes || {};
  var st = num(a.state);
  return {
    entityId: entity.entity_id,
    name: a.name || entity.state || '未知耗材',
    type: a.type || '',
    color: normHex(a.color),
    empty: a.empty === true,
    unknown: a.unknown === true,
    active: a.active === true,
    // 位掩码拆解
    hasSpool: !!(st & TRAY_FLAG.SPOOL),
    hasMetadata: !!(st & TRAY_FLAG.METADATA),
    inMotion: !!(st & TRAY_FLAG.MOTION),
    steady: !!(st & TRAY_FLAG.STEADY),
    rfid: !!(st & TRAY_FLAG.RFID),
    rawState: st,
    // 余量：remain 为百分比，-1 表示未知
    remain: num(a.remain),
    remainEnabled: a.remain_enabled === true,
    remainingWeightG: a.remaining_weight_g === null || a.remaining_weight_g === undefined ? null : num(a.remaining_weight_g),
    // 烘干设定
    dryTemp: num(a.dry_temp),
    dryTime: num(a.dry_time),
    nozzleMin: num(a.nozzle_temp_min),
    nozzleMax: num(a.nozzle_temp_max),
    tagUid: a.tag_uid || '',
    trayUuid: a.tray_uuid || '',
    filamentId: a.filament_id || '',
    slot: num(a.slot)
  };
}

export function loadAmsState() {
  var trays = trayList();
  var amsPrefixes = {};
  var printerPrefix = '';
  trays.forEach(function (t) {
    var ap = amsPrefixOf(t.id);
    if (ap) amsPrefixes[ap] = true;
    if (!printerPrefix) printerPrefix = printerPrefixOf(t.id);
  });

  var tasks = [];
  var amsIds = Object.keys(amsPrefixes);

  // 1) 每个托盘槽位的占用状态
  trays.forEach(function (t) {
    tasks.push(fetchHAState('sensor.' + t.id).then(function (e) {
      return { kind: 'tray', id: t.id, entity: e };
    }));
  });

  // 2) AMS 本体状态（湿度/温度/状态机/烘干剩余/连接喷嘴）
  amsIds.forEach(function (p) {
    ['status', 'humidity', 'humidity_index', 'temperature', 'remaining_drying_time', 'connected_nozzle'].forEach(function (k) {
      tasks.push(fetchHAState('sensor.' + p + '_' + k).then(function (e) {
        return { kind: 'ams', prefix: p, key: k, entity: e };
      }));
    });
    // AMS 本体活跃 / 干燥中
    ['active', 'drying'].forEach(function (k) {
      tasks.push(fetchHAState('binary_sensor.' + p + '_' + k).then(function (e) {
        return { kind: 'amsbin', prefix: p, key: k, entity: e };
      }));
    });
  });

  // 3) 当前正在供料的托盘
  if (printerPrefix) {
    tasks.push(fetchHAState('sensor.' + printerPrefix + '_active_tray').then(function (e) {
      return { kind: 'activeTray', entity: e };
    }));
  }

  return Promise.all(tasks).then(function (results) {
    var out = {
      trays: {},         // trayId -> 解析后的占用信息
      ams: {},           // prefix -> { status, humidity, ... }
      activeTray: null,
      printerPrefix: printerPrefix,
      okCount: 0,
      total: results.length
    };

    results.forEach(function (r) {
      if (!r.entity) return;
      out.okCount++;
      if (r.kind === 'tray') {
        out.trays[r.id] = parseAmsTray(r.entity);
      } else if (r.kind === 'ams') {
        out.ams[r.prefix] = out.ams[r.prefix] || {};
        out.ams[r.prefix][r.key] = r.entity.state;
      } else if (r.kind === 'amsbin') {
        out.ams[r.prefix] = out.ams[r.prefix] || {};
        out.ams[r.prefix][r.key] = r.entity.state === 'on';
      } else if (r.kind === 'activeTray') {
        var at = r.entity.attributes || {};
        var atName = r.entity.state;
        var atIdx = at.tray_index === undefined || at.tray_index === null ? -1 : num(at.tray_index);
        out.activeTray = {
          name: atName,
          // 无供料时 HA 返回 state='none' 且不带 tray_index，必须显式标记为无效
          valid: atName !== 'none' && atName !== 'unknown' && atIdx >= 0,
          trayIndex: atIdx,
          amsIndex: num(at.ams_index),
          color: normHex(at.color),
          type: at.type || '',
          tagUid: at.tag_uid || ''
        };
      }
    });
    return out;
  });
}

export function renderAmsPanel(ams) {
  var host = $('#amsPanel');
  var desc = $('#trayDesc');
  if (!host) return;

  var trays = trayList();
  if (!trays.length) {
    if (desc) desc.textContent = '未读取到托盘数据';
    host.innerHTML = emptyBlock('未检测到托盘', '请在 updater 配置中设置 TRAYENTITIES / EXTERNALSPOOLENTITY');
    return;
  }

  var at = ams && ams.activeTray;
  var activeTrayName = at && at.valid ? at.name : '';
  var activeTrayIdx = at && at.valid ? at.trayIndex : -1;
  var activeTrayColor = at && at.valid ? at.color : '';
  // active_ams_index：254/255 表示当前由外轴供料，此时 tray_index 恒为 0，
  // 不能拿去匹配 AMS 内槽（否则会把槽位 1 误判成供料中）
  var activeAmsIdx = at ? num(at.amsIndex) : -1;
  var extFeeding = activeAmsIdx === 254 || activeAmsIdx === 255;
  var hasAms = !!(ams && ams.okCount);

  // 供料上下文供 groupHtml / trayCardHtml 使用
  state.ams = ams;
  state.activeTrayName = activeTrayName;
  state.activeTrayIdx = activeTrayIdx;
  state.activeTrayColor = activeTrayColor;
  state.extFeeding = extFeeding;

  var boundCount = trays.filter(function (t) { return boundOf(t.id); }).length;
  if (desc) {
    desc.textContent = hasAms
      ? trays.length + ' 个槽位 · ' + boundCount + ' 个已绑定 · ' +
        (activeTrayName ? '当前供料 ' + activeTrayName : '当前无供料')
      : trays.length + ' 个槽位 · ' + boundCount + ' 个已绑定';
  }

  // ---- 按设备分组：AMS 组用 HA 前缀，外轴独立成组 ----
  // AMS 组占主列，外轴组占侧列，两者横向并排，充分利用宽度
  var groups = [];
  var gmap = {};
  var amsGroups = [];
  var extGroup = null;
  trays.forEach(function (t) {
    if (t.meta.kind === 'ams') {
      var key = 'ams:' + t.meta.group;
      if (!gmap[key]) {
        gmap[key] = { key: key, title: t.meta.group, trays: [], meta: null };
        amsGroups.push(gmap[key]);
      }
      gmap[key].trays.push(t);
    } else {
      if (!extGroup) {
        extGroup = { key: 'ext', title: '外部料架', trays: [], meta: null };
        groups.push(extGroup);
      }
      extGroup.trays.push(t);
    }
  });
  groups = amsGroups.concat(groups);

  // AMS 主列 + 外轴侧列，横向并排
  var amsHtml = groups.filter(function (g) { return g.key !== 'ext'; }).map(groupHtml).join('');
  var extHtml = groups.filter(function (g) { return g.key === 'ext'; }).map(groupHtml).join('');
  if (amsHtml && extHtml) {
    host.innerHTML = '<div class="tray-layout"><div class="tray-main">' + amsHtml +
      '</div><aside class="tray-side">' + extHtml + '</aside></div>';
  } else {
    host.innerHTML = amsHtml || extHtml;
  }

  // 绑定选择器
  $$('#amsPanel select[data-bind]').forEach(function (sel) {
    sel.onchange = function () { bindSpool(sel.getAttribute('data-bind'), sel.value, sel); };
  });

  // 「更多信息」展开/收起（展开状态记入全局，轮询重渲染后仍然保持）
  $$('#amsPanel .tray-more').forEach(function (btn) {
    btn.onclick = function () {
      var card = btn.closest('.tray');
      if (!card) return;
      var isOpen = !card.classList.contains('is-open');
      card.classList.toggle('is-open', isOpen);
      var panel = card.querySelector('.tray-detail');
      if (panel) panel.hidden = !isOpen;
      btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      var label = btn.querySelector('.tray-more-text');
      if (label) label.textContent = isOpen ? '收起' : '更多信息';
      var id = card.getAttribute('data-tray');
      if (id) {
        if (isOpen) state.openTrays[id] = 1;
        else delete state.openTrays[id];
      }
    };
  });

  // 按槽位数量与实际宽度计算列数
  applyTrayColumns();
}

/* ---------------- 托盘网格列数 ---------------- */
// 依据「槽位数量」与「可用宽度」动态决定列数，并优先选择能整除槽位数的列数，
// 避免出现 3+1 这种孤行布局（托盘数量是动态的，写死列数必然失衡）
var TRAY_CARD_MIN = 232, TRAY_GAP = 12;
export function applyTrayColumns() {
  $$('#amsPanel .tray-grid').forEach(function (g) {
    var n = g.children.length;
    if (!n) return;
    var w = g.clientWidth || 0;
    if (!w) return;
    var max = Math.max(1, Math.floor((w + TRAY_GAP) / (TRAY_CARD_MIN + TRAY_GAP)));
    var best = 1, bestRem = n;
    for (var c = Math.min(max, n); c >= 1; c--) {
      var rem = n % c;
      if (rem === 0) { best = c; bestRem = 0; break; }
      if (rem < bestRem) { best = c; bestRem = rem; }
    }
    g.style.setProperty('--tray-cols', best);
  });
}

export function groupHtml(g) {
  var head = '';
  if (g.key.indexOf('ams:') === 0) {
    var prefix = '';
    g.trays.forEach(function (t) { if (!prefix) prefix = amsPrefixOf(t.id); });
    var a = (state.ams && state.ams.ams && state.ams.ams[prefix]) || {};
    var statusKey = String(a.status || 'unknown');
    var busy = statusKey !== 'idle' && statusKey !== 'unknown';
    var stCn = AMS_STATUS_CN[statusKey] || statusKey;
    var hum = a.humidity === undefined ? null : num(a.humidity);
    var humIdx = a.humidity_index === undefined ? null : num(a.humidity_index);
    var temp = a.temperature === undefined ? null : num(a.temperature);
    var dry = a.remaining_drying_time === undefined ? null : num(a.remaining_drying_time);
    var nozzle = a.connected_nozzle ? String(a.connected_nozzle) : '';
    var nozzleCn = NOZZLE_CN[nozzle] || nozzle;
    var amsDrying = a.drying === true;

    head = '<div class="ams-group-head">' +
      '<span class="ams-group-title">' + esc(g.title) + '</span>' +
      '<span class="ams-state' + (busy ? ' is-busy' : '') + '"><i></i>' + esc(stCn) + '</span>' +
      '<span class="ams-group-meta">' +
      (hum !== null ? '<span>湿度 <b>' + hum.toFixed(0) + '%</b></span>' : '') +
      (humIdx !== null ? '<span>干湿指数 <b>' + humIdx.toFixed(0) + '/6</b></span>' : '') +
      (temp !== null ? '<span>温度 <b>' + temp.toFixed(1) + '°C</b></span>' : '') +
      (dry !== null && dry > 0 ? '<span>烘干剩余 <b>' + (dry >= 60 ? (dry / 60).toFixed(1) + ' h' : dry.toFixed(0) + ' min') + '</b></span>' : '') +
      (nozzleCn ? '<span>喷嘴 <b>' + esc(nozzleCn) + '</b></span>' : '') +
      (amsDrying ? '<span>烘干中</span>' : '') +
      '</span></div>';
  } else {
    head = '<div class="ams-group-head">' +
      '<span class="ams-group-title">' + esc(g.title) + '</span>' +
      '<span class="ams-group-meta"><span>机身两侧外挂料盘</span></span>' +
      '</div>';
  }
  return '<div class="ams-group' + (g.key === 'ext' ? ' is-ext' : '') + '">' + head +
    '<div class="tray-grid">' + g.trays.map(function (t) {
      return trayCardHtml(t, state.ams, state.activeTrayName, state.activeTrayIdx, state.extFeeding, state.activeTrayColor);
    }).join('') + '</div>' +
    '</div>';
}

/* From Uiverse.io by Uncannypotato69 - https://uiverse.io/Uncannypotato69/angry-rattlesnake-53
   MIT License, Copyright (c) Uncannypotato69 */

/** 详情面板的一行「键 — 值」 */
function detailRow(k, v) {
  if (v === null || v === undefined || v === '') return '';
  return '<div class="td-item"><span class="td-k">' + esc(k) + '</span><span class="td-v">' + esc(v) + '</span></div>';
}

/** 右箭头（内联 SVG，跟随文字颜色） */
var ARROW_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" ' +
  'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 12h14M13 6l6 6-6 6"/></svg>';

/** 槽位详情面板：HA 槽位状态 + 耗材参数 */
function trayDetailHtml(t, d, sp, f, detailId) {
  var rows = '';
  if (sp) {
    var total = num(sp.initial_weight) || num(f.weight);
    rows += detailRow('初始重量', r1(total) + ' g');
    rows += detailRow('剩余重量', r1(sp.remaining_weight) + ' g');
    rows += detailRow('耗材 ID', '#' + sp.id);
  } else {
    rows += detailRow('槽位类型', t.type && t.type !== 'Empty' ? t.type : '空槽');
  }
  if (d) {
    if (d.tagUid && !/^0+$/.test(d.tagUid)) rows += detailRow('RFID UID', d.tagUid);
    if (d.dryTemp) rows += detailRow('烘干温度', d.dryTemp + ' ℃');
    if (d.dryTime) rows += detailRow('烘干时长', d.dryTime + ' h');
    if (d.nozzleMin || d.nozzleMax) rows += detailRow('喷嘴范围', d.nozzleMin + '–' + d.nozzleMax + ' ℃');
    if (d.remainEnabled && d.remain >= 0) rows += detailRow('剩余比例', d.remain + '%');
    var st = [];
    if (d.active) st.push('供料中');
    if (d.inMotion) st.push('运动中');
    if (d.steady) st.push('静止');
    if (d.rfid) st.push('RFID 已识别');
    if (d.hasMetadata) st.push('元信息已读');
    if (st.length) rows += detailRow('槽位状态', st.join(' · '));
  }
  if (!rows) rows = detailRow('状态', '无更多信息');
  var open = !!state.openTrays[t.id];
  return '<div class="tray-detail" id="' + esc(detailId) + '"' + (open ? '' : ' hidden') + '>' + rows + '</div>';
}

/** 「更多信息」下划线链接（沿用 Uiverse 原设计的按钮样式） */
function trayMoreHtml(detailId, open) {
  return '<button type="button" class="tray-more" aria-expanded="' + (open ? 'true' : 'false') + '"' +
    ' aria-controls="' + esc(detailId) + '">' +
    '<span class="tray-more-text">' + (open ? '收起' : '更多信息') + '</span>' + ARROW_SVG + '</button>';
}

export function trayCardHtml(t, ams, activeTrayName, activeTrayIdx, extFeeding, activeTrayColor) {
  var sp = boundOf(t.id);
  var d = (ams && ams.trays && ams.trays[t.id]) || null;

  // 供料中判定
  // 注意：名称匹配必须同时匹配颜色——不同槽位可能装同品牌同类型的耗材
  // （例如两槽都是 Generic PETG），只看名称会把未供料的槽位也标成「供料中」。
  var isActive = !!(d && d.active) ||
    (!extFeeding && activeTrayIdx >= 0 && d && d.slot > 0 && d.slot === activeTrayIdx + 1) ||
    (activeTrayName && d && d.name === activeTrayName &&
      (!activeTrayColor || !d.color || d.color === activeTrayColor));

  // HA 槽位状态标记
  var flags = '';
  if (isActive) flags += '<span class="tray-flag is-feeding">供料中</span>';
  if (d && d.rfid) flags += '<span class="tray-flag is-rfid">RFID</span>';
  if (d && d.inMotion) flags += '<span class="tray-flag is-motion">运动中</span>';

  // 卡面圆片取耗材真实颜色；未绑定且无颜色信息时退回中性灰
  var hex = '';
  if (sp) hex = filamentOf(sp).color || '';
  else if (t.color && t.color !== '#00000000' && t.color !== '#000000') hex = t.color;
  var blob = hex || '#5B6675';
  var ink = blobInk(blob);
  var styleVars = ' style="--fill-color:' + esc(blob) + ';--blob-ink:' + ink.ink +
    ';--blob-soft:' + ink.soft + '"';
  var detailId = 'trayd-' + String(t.id).replace(/[^a-zA-Z0-9_-]/g, '_');
  var open = !!state.openTrays[t.id];

  var head = '<div class="tray-head">' +
    '<span class="tray-no">' + esc(t.meta.label) + '</span>' +
    '<span class="tray-state' + (sp ? ' is-bound' : '') + '">' + (sp ? '已绑定' : '未绑定') + '</span>' +
    '</div>';
  var blobEl = '<span class="tray-blob" aria-hidden="true"></span>';

  if (!sp) {
    // 未绑定：与绑定态保持完全相同的结构骨架（名称/标签/重量/进度），
    // 数值位置留空，保证卡片尺寸一致，不使用虚线框或插画
    var voidType = t.type && t.type !== 'Empty' ? t.type : '空槽';
    var voidMeta = '<div class="tray-meta">' +
      '<span class="tray-chip">' + esc(voidType) + '</span>' +
      (hex ? '<span class="tray-chip is-hex">' + esc(hex.toUpperCase()) + '</span>' : '') +
      '</div>';
    return '<div class="tray is-void' + (hex ? ' has-color' : '') + (open ? ' is-open' : '') + '"' + styleVars +
      ' data-tray="' + esc(t.id) + '">' + blobEl + head +
      '<div class="tray-name is-void">未装料</div>' +
      voidMeta +
      '<div class="tray-weight"><b class="num">—</b><span>等待绑定</span></div>' +
      '<div class="tray-bar"><span style="width:0"></span></div>' +
      '<div class="tray-flags">' + (flags || '') + '</div>' +
      '<div class="tray-foot"><select class="sel" data-bind="' + esc(t.id) + '">' + spoolOptionsHtml('') + '</select></div>' +
      trayMoreHtml(detailId, open) +
      trayDetailHtml(t, d, null, { weight: 0 }, detailId) +
      '</div>';
  }

  // 已绑定
  var f = filamentOf(sp);
  var total = num(sp.initial_weight) || num(f.weight);
  var p = pct(sp.remaining_weight, total);
  var st = statusOf(sp);
  var barCls = st.key === 'out' ? ' is-out' : st.key === 'low' ? ' is-warn' : '';

  var meta = '<div class="tray-meta">' +
    '<span class="tray-chip"><span class="cdot" style="background:' + esc(hex || '#666') + '"></span>' + esc(f.material || '未知材料') + '</span>' +
    '<span class="tray-chip">' + esc(f.vendor) + '</span>' +
    (hex ? '<span class="tray-chip is-hex">' + esc(hex.toUpperCase()) + '</span>' : '') +
    '</div>';

  var weight = '<div class="tray-weight">' +
    '<b class="num">' + r1(sp.remaining_weight) + '</b><span>g / ' + r1(total) + ' g</span>' +
    '<em class="num">' + p.toFixed(0) + '%</em>' +
    '</div>';

  // 进度条只用语义色：正常=中性、偏低=警告橙、耗尽=危险红。
  // 耗材真实色由卡面圆片承担，否则红色料卷（如 R3D）会被误读为告警。
  var bar = '<div class="tray-bar' + barCls + '"><span style="width:' + p.toFixed(1) + '%"></span></div>';

  return '<div class="tray is-bound' + (hex ? ' has-color' : '') + (open ? ' is-open' : '') + '"' + styleVars +
    ' data-tray="' + esc(t.id) + '">' + blobEl + head +
    '<div class="tray-name">' + esc(f.name) + '</div>' +
    meta + weight + bar +
    '<div class="tray-flags">' + (flags || '') + '</div>' +
    '<div class="tray-foot"><select class="sel" data-bind="' + esc(t.id) + '">' + spoolOptionsHtml(sp.id) + '</select></div>' +
    trayMoreHtml(detailId, open) +
    trayDetailHtml(t, d, sp, f, detailId) +
    '</div>';
}

// 异步加载 AMS 状态并渲染
export function refreshAms() {
  var desc = $('#trayDesc');
  return loadAmsState().then(function (ams) {
    state.ams = ams;
    renderAmsPanel(ams);
  }).catch(function (e) {
    if (desc) desc.textContent = 'AMS 状态读取失败：' + (e.message || e);
    var host = $('#amsPanel');
    if (host) host.innerHTML = emptyBlock('AMS 状态读取失败', e.message || String(e));
  });
}
