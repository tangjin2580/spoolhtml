/* ===========================================================
   耗材数据模型：Spoolman 原始数据 → 视图模型
   =========================================================== */
import { state } from './state.js';
import { num, normHex, pct } from './format.js';
import { MAT_COLORS } from './constants.js';

export function classifyTray(id) {
  id = String(id || '');
  var m = id.match(/ams_(\d+)_tray_(\d+)/i);
  if (m) {
    return { group: 'AMS ' + m[1], groupOrder: 1, slot: num(m[2]), label: 'AMS ' + m[1] + ' · 槽位 ' + num(m[2]), kind: 'ams', id: id };
  }
  // 外轴位置以集成源码为准（sensor.py）：
  //   BambuLabVirtualTraySensor(coordinator, sensor, 1, "")  → # Left
  //   BambuLabVirtualTraySensor(coordinator, sensor, 0, "2") → # Right
  // 即 externalspool（无后缀）= 左外轴，externalspool2 = 右外轴
  if (/externalspool2/i.test(id)) {
    return { group: '外轴', groupOrder: 2, slot: 2, label: '右外轴', kind: 'ext', id: id };
  }
  if (/externalspool/i.test(id)) {
    return { group: '外轴', groupOrder: 2, slot: 1, label: '左外轴', kind: 'ext', id: id };
  }
  return { group: '其他', groupOrder: 3, slot: 9, label: id, kind: 'other', id: id };
}

export function trayList() {
  var out = [];
  var t = state.trays || {};
  (t.ams_entities || []).forEach(function (a) {
    (a.trays || []).forEach(function (tr) { out.push(tr); });
  });
  if (t.external_spool_entity) out.push(t.external_spool_entity);
  return out.map(function (tr) {
    var c = classifyTray(tr.id);
    return {
      id: tr.id,
      name: tr.name || '未知耗材',
      type: tr.type || '',
      color: normHex(tr.color),
      tag: tr.tag_uid || '',
      meta: c
    };
  }).sort(function (a, b) {
    if (a.meta.groupOrder !== b.meta.groupOrder) return a.meta.groupOrder - b.meta.groupOrder;
    return a.meta.slot - b.meta.slot;
  });
}

export function boundTrayOf(spool) {
  var ex = spool && spool.extra;
  if (!ex) return null;
  var v = ex.active_tray;
  if (!v) return null;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch (e) { v = v.replace(/^"|"$/g, ''); }
  }
  if (!v) return null;
  return String(v);
}

export function filamentOf(spool) {
  var f = (spool && spool.filament) || {};
  var vendor = f.vendor && f.vendor.name ? f.vendor.name : (f.vendor_name || '未标注品牌');
  return {
    id: f.id,
    name: f.name || '未命名耗材',
    material: (f.material || 'OTHER').toUpperCase(),
    vendor: vendor,
    color: normHex(f.color_hex),
    weight: num(f.weight)
  };
}

export function matKey(m) {
  var s = String(m || '').toUpperCase();
  return MAT_COLORS[s] ? s : 'OTHER';
}

export function statusOf(sp) {
  var p = pct(sp.remaining_weight, sp.initial_weight || (sp.filament && sp.filament.weight));
  if (num(sp.remaining_weight) <= 0) return { key: 'out', pct: p };
  if (p >= 60) return { key: 'full', pct: p };
  if (p >= 30) return { key: 'ok', pct: p };
  return { key: 'low', pct: p };
}

export function boundOf(trayId) {
  for (var i = 0; i < state.spools.length; i++) {
    if (boundTrayOf(state.spools[i]) === trayId) return state.spools[i];
  }
  return null;
}

// 从 tray id 推导 AMS 本体实体前缀
// x2d_xxx_ams_1_tray_2 -> x2d_xxx_ams_1
export function amsPrefixOf(trayId) {
  var m = String(trayId || '').match(/^(.*_ams_\d+)_tray_\d+$/i);
  return m ? m[1] : '';
}

// 从 tray id 推导打印机实体前缀
// x2d_xxx_ams_1_tray_2 -> x2d_xxx
export function printerPrefixOf(trayId) {
  var m = String(trayId || '').match(/^(.*?)_ams_\d+_tray_\d+$/i);
  return m ? m[1] : '';
}

export function printSpoolTargets(p) {
  var out = [];
  (p && p.slotUse || []).forEach(function (s) {
    var sp = boundOf(s.trayId);
    out.push({
      trayId: s.trayId,
      slotName: s.slotName,
      weight: s.weight,
      spool: sp,
      trayLabel: classifyTray(s.trayId).label
    });
  });
  return out;
}

/**
 * 按材料类型聚合库存：剩余重量与卷数
 * —— 总览页的环形图、堆叠条、材料列表共用同一份口径。
 */
export function materialStats(list) {
  var src = list || state.spools || [];
  var g = {};
  src.forEach(function (s) {
    var f = filamentOf(s);
    var k = matKey(f.material);
    g[k] = g[k] || { key: k, weight: 0, count: 0, color: MAT_COLORS[k] };
    g[k].weight += num(s.remaining_weight);
    g[k].count += 1;
  });
  return Object.keys(g)
    .sort(function (a, b) { return g[b].weight - g[a].weight; })
    .map(function (k) { return g[k]; });
}

/** 按颜色聚合库存：真实 HEX 取自耗材档案，不生成装饰色 */
export function colorStats(list) {
  var src = list || state.spools || [];
  var g = {};
  src.forEach(function (s) {
    var f = filamentOf(s);
    var hex = f.color || '#8A93A3';
    g[hex] = g[hex] || { hex: hex, weight: 0, count: 0, name: f.name, vendor: f.vendor };
    g[hex].weight += num(s.remaining_weight);
    g[hex].count += 1;
  });
  return Object.keys(g)
    .sort(function (a, b) { return g[b].weight - g[a].weight || g[b].count - g[a].count; })
    .map(function (k) { return g[k]; });
}

/** 低库存耗材（剩余比例低于阈值，含已耗尽），按剩余比例升序，最紧张的在前 */
export function lowSpools(threshold, list) {
  var src = list || state.spools || [];
  var limit = threshold === undefined ? 30 : threshold;
  return src.map(function (s) {
    var f = filamentOf(s);
    var total = num(s.initial_weight) || num(f.weight);
    return {
      spool: s,
      filament: f,
      total: total,
      remain: num(s.remaining_weight),
      p: pct(s.remaining_weight, total)
    };
  }).filter(function (x) {
    return x.p < limit;
  }).sort(function (a, b) { return a.p - b.p; });
}
