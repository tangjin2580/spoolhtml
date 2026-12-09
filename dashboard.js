/* ===========================================================
   Spoolman 耗材管理 Dashboard
   数据来源：同源 /spools、/trays（updater 代理 Spoolman API）
   所有指标均由真实数据计算，无任何模拟数值
   =========================================================== */
(function () {
  'use strict';

  var API = {
    spools: '/spools',
    trays: '/trays',
    bind: '/spools/tray',
    barcode: '/spools/barcode?barcode=',
    // Home Assistant 实体状态（经网关代理，token 保留在服务端）
    haState: '/ha-api/state/',
    // 耗材已用重量增量写入（经网关窄路径反代到 Spoolman 的 use 接口）
    use: '/spool-use/',
    // 打印历史（spoolman-history 服务，经网关反代）
    histPrints: '/history/api/prints',
    histStats: '/history/api/stats'
  };

  var state = {
    spools: [],
    trays: [],
    range: 7,
    brand: null,
    snap: null,      // 上一次快照（用于真实环比）
    loading: true,
    error: null,
    ams: null,       // AMS 内部状态（托盘占用）
    print: null,     // 当前打印状态（Home Assistant）
    hist: null,      // 打印历史数据
    charts: {}
  };

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  /* ---------------- 图标 ---------------- */
  var ICON = {
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8v8a2 2 0 0 1-1 1.73l-7 4a2 2 0 0 1-2 0l-7-4A2 2 0 0 1 3 16V8a2 2 0 0 1 1-1.73l7-4a2 2 0 0 1 2 0l7 4A2 2 0 0 1 21 8Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/></svg>',
    weight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 7h11l2 13a1 1 0 0 1-1 1.1H5.5A1 1 0 0 1 4.5 20Z"/><circle cx="12" cy="4" r="1.6"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3A5 5 0 0 0 13.5 3.5l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3A5 5 0 0 0 10.5 20.5l1.7-1.7"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h18v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M3 7l2-4h14l2 4M10 12h4"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>'
  };

  /* ---------------- 通用工具 ---------------- */
  function num(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }
  function r1(v) { return Math.round(num(v) * 10) / 10; }
  function r2(v) { return Math.round(num(v) * 100) / 100; }
  function fmtWeight(v) {
    var n = num(v);
    if (n >= 1000) return (n / 1000).toFixed(2).replace(/\.?0+$/, '') + ' kg';
    return (Math.round(n * 10) / 10) + ' g';
  }
  function fmtDelta(d, unit) {
    if (d === null || d === undefined || !isFinite(d)) return null;
    var sign = d > 0 ? '+' : d < 0 ? '−' : '±';
    var abs = Math.abs(d);
    var txt = abs >= 1000 ? (abs / 1000).toFixed(2) + ' kg' : (Math.round(abs * 10) / 10) + ' g';
    if (unit === 'count') txt = String(Math.round(abs));
    return sign + txt;
  }
  function pct(rem, init) {
    var i = num(init);
    if (i <= 0) return 0;
    return Math.max(0, Math.min(100, (num(rem) / i) * 100));
  }
  function normHex(h) {
    if (!h) return '';
    var s = String(h).trim();
    if (s.charAt(0) !== '#') s = '#' + s;
    if (/^#[0-9a-fA-F]{8}$/.test(s)) s = s.slice(0, 7);
    if (!hex2rgb(s)) return '';
    return s.toUpperCase();
  }

  function hex2rgb(h) {
    if (!h) return null;
    var s = String(h).replace('#', '').trim();
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
    return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
  }
  function luminance(hex) {
    var c = hex2rgb(hex);
    if (!c) return 0.5;
    return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
  }
  function readableOn(hex) { return luminance(hex) > 0.62 ? '#10161f' : '#f2f6fb'; }

  function fmtTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function daysAgo(iso) {
    if (!iso) return null;
    var d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    return (Date.now() - d.getTime()) / 86400000;
  }
  function relTime(iso) {
    var dd = daysAgo(iso);
    if (dd === null) return '—';
    if (dd < 1 / 24) return Math.max(0, Math.round(dd * 24 * 60)) + ' 分钟前';
    if (dd < 1) return Math.round(dd * 24) + ' 小时前';
    if (dd < 30) return Math.round(dd) + ' 天前';
    return Math.round(dd / 30) + ' 个月前';
  }

  // 材料配色：低饱和度区分，不使用荧光色
  var MAT_COLORS = {
    PLA: '#6E9BD4', PETG: '#54CFA5', ABS: '#D9A441',
    ASA: '#D97066', TPU: '#9A8FD4', OTHER: '#858E9D'
  };
  var STATUS_META = [
    { key: 'full', name: '库存充足', color: '#7fe3c0', desc: '剩余 ≥ 60%' },
    { key: 'ok', name: '库存正常', color: '#7cb0ff', desc: '剩余 30% ~ 60%' },
    { key: 'low', name: '库存偏低', color: '#f5c877', desc: '剩余 0% ~ 30%' },
    { key: 'out', name: '库存耗尽', color: '#f08c8c', desc: '剩余 0 g' }
  ];

  /* ---------------- 数据加载 ---------------- */
  function fetchJSON(url) {
    return fetch(url, { headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' @ ' + url);
      return r.json();
    });
  }

  function load() {
    return Promise.all([fetchJSON(API.spools), fetchJSON(API.trays)])
      .then(function (res) {
        state.spools = (res[0] && res[0].spools) || [];
        state.trays = res[1] || {};
        state.loading = false;
        state.error = null;
        computeSnapshot();
        renderAll(true);
      })
      .catch(function (e) {
        state.loading = false;
        state.error = e.message || String(e);
        renderAll(true);
      });
  }

  /* ---------------- 托盘归类 ---------------- */
  function classifyTray(id) {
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

  function trayList() {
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

  function boundTrayOf(spool) {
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

  function filamentOf(spool) {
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

  function matKey(m) {
    var s = String(m || '').toUpperCase();
    return MAT_COLORS[s] ? s : 'OTHER';
  }

  function statusOf(sp) {
    var p = pct(sp.remaining_weight, sp.initial_weight || (sp.filament && sp.filament.weight));
    if (num(sp.remaining_weight) <= 0) return { key: 'out', pct: p };
    if (p >= 60) return { key: 'full', pct: p };
    if (p >= 30) return { key: 'ok', pct: p };
    return { key: 'low', pct: p };
  }

  /* ---------------- 快照（真实环比） ---------------- */
  function computeSnapshot() {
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

  /* ---------------- 统计卡 ---------------- */
  function deltaHtml(cur, prevKey, unit) {
    if (!state.snap) return '<span class="ov-sub">首次记录</span>';
    var d = num(state.cur[prevKey]) - num(state.snap[prevKey]);
    var txt = fmtDelta(d, unit);
    if (txt === null) return '<span class="ov-sub">—</span>';
    var cls = d > 0 ? 'delta-up' : d < 0 ? 'delta-down' : '';
    return '<span class="ov-sub">较上次 <span class="' + cls + '">' + esc(txt) + '</span></span>';
  }

  function renderStats() {
    var cur = state.cur || { count: 0, weight: 0, bound: 0, usable: 0, low: 0 };
    var items = [
      { label: '耗材总数', value: cur.count, unit: '卷', sub: deltaHtml(cur, 'count', 'count') },
      { label: '库存总重', value: (cur.weight / 1000).toFixed(2), unit: 'kg', sub: deltaHtml(cur, 'weight') },
      { label: '已绑定托盘', value: cur.bound, unit: '个', sub: '当前占用槽位' },
      { label: '可用耗材', value: cur.usable, unit: '卷', sub: '剩余大于 0 g' },
      { label: '低库存', value: cur.low, unit: '卷', sub: '剩余低于 30%' }
    ];
    $('#statGrid').innerHTML = items.map(function (c) {
      return '<div class="ov-item">' +
        '<span class="ov-label">' + esc(c.label) + '</span>' +
        '<span class="ov-value num">' + esc(c.value) + '<u>' + esc(c.unit) + '</u></span>' +
        c.sub +
        '</div>';
    }).join('');
  }

  /* ---------------- 图表 ---------------- */
  function chartDefaults() {
    if (!window.Chart) return;
    Chart.defaults.color = '#858E9D';
    Chart.defaults.font.family = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", Inter, sans-serif';
    Chart.defaults.font.size = 11;
    Chart.defaults.plugins.legend.labels.boxWidth = 8;
    Chart.defaults.plugins.legend.labels.boxHeight = 8;
    Chart.defaults.plugins.legend.labels.usePointStyle = true;
    Chart.defaults.plugins.tooltip.backgroundColor = 'rgba(25, 31, 41, 0.96)';
    Chart.defaults.plugins.tooltip.borderColor = 'rgba(255,255,255,0.10)';
    Chart.defaults.plugins.tooltip.borderWidth = 1;
    Chart.defaults.plugins.tooltip.padding = 9;
    Chart.defaults.plugins.tooltip.titleColor = '#E4E8EF';
    Chart.defaults.plugins.tooltip.bodyColor = '#858E9D';
    Chart.defaults.plugins.tooltip.cornerRadius = 6;
    Chart.defaults.plugins.tooltip.displayColors = false;
    Chart.defaults.maintainAspectRatio = false;
    Chart.defaults.animation.duration = 320;
  }

  function killChart(name) {
    if (state.charts[name]) { state.charts[name].destroy(); state.charts[name] = null; }
  }

  // 材料类型分布：横向比例条列表（信息密度高于环形图，且与品牌分布风格统一）
  function renderMaterialChart() {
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

  // 品牌分布：原生横向条，单色，避免彩色柱条带来的"AI 图表"观感
  function renderBrandChart() {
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

  function renderBrandDetail() {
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

  function renderColors() {
    var box = $('#colorGrid');
    if (!state.spools.length) {
      box.innerHTML = emptyBlock('暂无耗材数据', '在 Spoolman 中添加耗材后，这里会显示真实色值');
      return;
    }
    box.innerHTML = state.spools.map(function (s) {
      var f = filamentOf(s);
      var hex = f.color || '#888888';
      return '<div class="color-cell">' +
        '<span class="color-chip" style="background:' + esc(hex) + '"></span>' +
        '<span class="color-meta">' +
        '<span class="color-name">' + esc(f.vendor + ' · ' + f.name) + '</span>' +
        '<span class="color-hex">' + esc(hex.toUpperCase()) + ' · ' + fmtWeight(s.remaining_weight) + '</span>' +
        '</span></div>';
    }).join('');
  }

  // 库存管理：全部在库料卷的清单表
  function renderStock() {
    var box = $('#stockGrid');
    var desc = $('#stockDesc');
    if (!state.spools.length) {
      if (desc) desc.textContent = 'Spoolman 全部在库耗材';
      box.innerHTML = emptyBlock('暂无库存耗材', '在 Spoolman 中添加耗材后，这里会显示完整清单');
      return;
    }

    // 按剩余重量倒序，最紧张的排前面
    var list = state.spools.slice().sort(function (a, b) {
      return num(a.remaining_weight) - num(b.remaining_weight);
    });

    if (desc) {
      desc.textContent = list.length + ' 卷 · 合计剩余 ' + fmtWeight(
        list.reduce(function (a, s) { return a + num(s.remaining_weight); }, 0)
      );
    }

    box.innerHTML = list.map(function (s) {
      var f = filamentOf(s);
      var hex = f.color || '#666';
      var total = num(s.initial_weight) || num(f.weight);
      var p = pct(s.remaining_weight, total);
      var st = statusOf(s);
      var bt = boundTrayOf(s);
      var where = bt ? classifyTray(bt).label : '未上架';
      return '<div class="stock-cell">' +
        '<span class="color-chip" style="background:' + esc(hex) + '"></span>' +
        '<span class="stock-main">' +
        '<span class="stock-name">' + esc(f.vendor + ' · ' + f.name) + '</span>' +
        '<span class="stock-meta">' + esc(f.material || '未知材料') +
        (hex ? ' · ' + esc(hex.toUpperCase()) : '') + '</span>' +
        '</span>' +
        '<span class="stock-right">' +
        '<span class="stock-weight num">' + r1(s.remaining_weight) + ' g</span>' +
        '<span class="stock-sub">' + esc(where) + ' · ' + p.toFixed(0) + '%</span>' +
        '</span>' +
        '</div>';
    }).join('');
  }

  /* ---------------- 消耗 ---------------- */
  function inRange(sp) {
    if (!state.range) return true;
    var d = daysAgo(sp.last_used || sp.first_used || sp.registered);
    return d !== null && d <= state.range;
  }

  function renderUsage(silent) {
    var list = state.spools.filter(inRange).sort(function (a, b) {
      return num(b.used_weight) - num(a.used_weight);
    });

    var el = $('#chartUsage');
    // 注意：此处不再无条件销毁图表，改为原地更新。
    // 否则 30 秒自动刷新会反复重建图表，导致柱子每次都从零重新生长（视觉噪音）。

    var usedTotal = list.reduce(function (a, s) { return a + num(s.used_weight); }, 0);

    if (!list.length || usedTotal <= 0) {
      killChart('usage');
      el.style.display = 'none';
      var ph = $('#usageEmpty');
      if (ph) {
        ph.style.display = 'flex';
        ph.innerHTML = ICON.empty + '<span>该时间范围内暂无消耗数据</span>' +
          '<small>Spoolman 仅在料卷实际被打印使用后才写入消耗量</small>';
      }
      $('#usageFoot').innerHTML = '统计口径：Spoolman 记录的料卷累计已用重量，不含尚未开始使用的料卷。' +
        '<br>时间范围按料卷最后使用时间筛选；Spoolman 不提供逐日消耗流水。';
    } else {
      var ph2 = $('#usageEmpty');
      if (ph2) ph2.style.display = 'none';
      el.style.display = '';
      var labels = list.map(function (s) {
        var f = filamentOf(s);
        return f.vendor + ' ' + f.name;
      });
      var values = list.map(function (s) { return r1(s.used_weight); });
      var colors = list.map(function (s) { return MAT_COLORS[matKey(filamentOf(s).material)]; });

      if (state.charts.usage) {
        // 原地静默更新：自动刷新时不重播增长动画
        var uc = state.charts.usage;
        uc.data.labels = labels;
        uc.data.datasets[0].data = values;
        uc.data.datasets[0].backgroundColor = colors;
        uc.update(silent ? 'none' : undefined);
      } else if (el.offsetParent !== null) {
        // 容器不可见（视图未激活）时不建图：此时 canvas 宽高为 0，
        // 建出来的图是空的。等切到消耗页时由 syncViewLayout 补建。
        state.charts.usage = new Chart(el, {
          type: 'bar',
          data: {
            labels: labels,
            datasets: [{
              label: '已用重量 g',
              data: values,
              backgroundColor: colors,
              borderRadius: 3,
              borderSkipped: false,
              barThickness: 14
            }]
          },
          options: {
            indexAxis: 'y',
            scales: {
              x: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.05)' }, border: { display: false }, ticks: { color: '#858E9D' } },
              y: { ticks: { color: '#858E9D' }, grid: { display: false }, border: { display: false } }
            },
            plugins: { legend: { display: false } }
          }
        });
      }

      var byMat = {};
      var byBrand = {};
      list.forEach(function (s) {
        var f = filamentOf(s);
        byMat[f.material] = (byMat[f.material] || 0) + num(s.used_weight);
        byBrand[f.vendor] = (byBrand[f.vendor] || 0) + num(s.used_weight);
      });
      var matTxt = Object.keys(byMat).sort(function (a, b) { return byMat[b] - byMat[a]; })
        .map(function (m) { return m + ' ' + fmtWeight(byMat[m]); }).join('　');
      var brandTxt = Object.keys(byBrand).sort(function (a, b) { return byBrand[b] - byBrand[a]; })
        .map(function (b) { return b + ' ' + fmtWeight(byBrand[b]); }).join('　');
      var rangeTxt = state.range ? '近 ' + state.range + ' 天' : '全部时间';
      $('#usageFoot').innerHTML = '按材料：' + esc(matTxt) + '<br>按品牌：' + esc(brandTxt) +
        '<br>口径：' + esc(rangeTxt) + '内最后使用过的料卷，累计已用重量；Spoolman 不提供逐日消耗流水。';
    }

    var box = $('#usageList');
    if (!list.length) {
      box.innerHTML = emptyBlock('暂无消耗记录', 'Spoolman 记录每次使用后才会产生消耗数据');
      return;
    }
    var MAXU = 8;
    var shownU = list.slice(0, MAXU);
    var moreU = list.length - shownU;
    box.innerHTML = shownU.map(function (s) {
      var f = filamentOf(s);
      var total = num(s.initial_weight) || num(f.weight);
      var p = total ? (num(s.used_weight) / total * 100) : 0;
      var used = num(s.used_weight);
      var tail = used > 0
        ? '<span class="usage-val num">' + fmtWeight(used) + '<small>' + p.toFixed(1) + '% 已用</small></span>'
        : '<span class="usage-val is-void">未使用<small>无消耗记录</small></span>';
      return '<div class="usage-item">' +
        '<span class="usage-dot" style="background:' + esc(f.color || '#888') + '"></span>' +
        '<span><span class="usage-name">' + esc(f.vendor + ' ' + f.name) + '</span>' +
        '<span class="usage-meta">' + esc(f.material) + ' · ' + (s.last_used ? '最后使用 ' + esc(relTime(s.last_used)) : '尚未使用') + '</span></span>' +
        tail +
        '</div>';
    }).join('') + (moreU > 0 ? '<div class="list-more">另有 ' + moreU + ' 卷未显示</div>' : '');
  }

  /* ---------------- 托盘 ---------------- */
  function spoolOptionsHtml(selectedId) {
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


  function boundOf(trayId) {
    for (var i = 0; i < state.spools.length; i++) {
      if (boundTrayOf(state.spools[i]) === trayId) return state.spools[i];
    }
    return null;
  }

  /* ===========================================================
     AMS 内部状态（托盘占用状态图）
     数据来源：Home Assistant 实体属性，经网关 /ha-api/state/<entity_id> 读取
     —— 浏览器不持有任何凭据，token 由网关服务端注入
     =========================================================== */

  // AMS 托盘 state 位掩码（对应 bambu_lab 集成 AMSTrayStateFlags）
  var TRAY_FLAG = {
    SPOOL: 0x01,     // 槽内有卷
    METADATA: 0x02,  // 已读取耗材元信息
    MOTION: 0x04,    // 正在运动（送料/退料）
    STEADY: 0x08,    // 静止稳定
    RFID: 0x10       // RFID 标签已识别
  };

  // AMS 状态枚举中文（取自 bambu_lab 集成 zh-Hans 翻译）
  var AMS_STATUS_CN = {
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

  var NOZZLE_CN = { left: '左喷嘴', right: '右喷嘴', track_switch: '自动切换', none: '未连接' };

  // 从 tray id 推导 AMS 本体实体前缀
  // x2d_xxx_ams_1_tray_2 -> x2d_xxx_ams_1
  function amsPrefixOf(trayId) {
    var m = String(trayId || '').match(/^(.*_ams_\d+)_tray_\d+$/i);
    return m ? m[1] : '';
  }

  // 从 tray id 推导打印机实体前缀
  // x2d_xxx_ams_1_tray_2 -> x2d_xxx
  function printerPrefixOf(trayId) {
    var m = String(trayId || '').match(/^(.*?)_ams_\d+_tray_\d+$/i);
    return m ? m[1] : '';
  }

  // 拉取单个 HA 实体（失败返回 null，不阻断整体渲染）
  function fetchHAState(entityId) {
    return fetch(API.haState + entityId, { headers: { Accept: 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .catch(function () { return null; });
  }

  // 解析 AMS 托盘实体的占用信息
  function parseAmsTray(entity) {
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

  // 读取 AMS 内部状态：逐个实体精确拉取
  function loadAmsState() {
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

  // 渲染托盘核心区：按 AMS 设备分组，真实耗材色作识别，重量优先
  function renderAmsPanel(ams) {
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

    // 按槽位数量与实际宽度计算列数
    applyTrayColumns();
  }

  // 单个设备分组（AMS 单元 / 外部料架）的 HTML
  /* ---------------- 托盘网格列数 ---------------- */
  // 依据「槽位数量」与「可用宽度」动态决定列数，并优先选择能整除槽位数的列数，
  // 避免出现 3+1 这种孤行布局（托盘数量是动态的，写死列数必然失衡）
  var TRAY_CARD_MIN = 232, TRAY_GAP = 12;
  function applyTrayColumns() {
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

  function groupHtml(g) {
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

  // 单个托盘卡：真实色识别条 + 材料名 + 重量 + 进度 + 绑定选择
  function trayCardHtml(t, ams, activeTrayName, activeTrayIdx, extFeeding, activeTrayColor) {
    var sp = boundOf(t.id);
    var d = (ams && ams.trays && ams.trays[t.id]) || null;

    // 供料中判定
    // 注意：名称匹配必须同时匹配颜色——不同槽位可能装同品牌同类型的耗材
    // （例如两槽都是 Generic PETG），只看名称会把未供料的槽位也标成「供料中」。
    var isActive = !!(d && d.active) ||
      (!extFeeding && activeTrayIdx >= 0 && d && d.slot > 0 && d.slot === activeTrayIdx + 1) ||
      (activeTrayName && d && d.name === activeTrayName &&
        (!activeTrayColor || !d.color || d.color === activeTrayColor));

    var head = '<div class="tray-head">' +
      '<span class="tray-no">' + esc(t.meta.label) + '</span>' +
      '<span class="tray-bind">' + (sp ? '已绑定' : '未绑定') + '</span>' +
      '</div>';

    // HA 槽位状态标记
    var flags = '';
    if (isActive) flags += '<span class="tray-flag is-feeding">供料中</span>';
    if (d && d.rfid) flags += '<span class="tray-flag is-rfid">RFID</span>';
    if (d && d.inMotion) flags += '<span class="tray-flag is-motion">运动中</span>';

    if (!sp) {
      // 未绑定：与绑定态保持完全相同的结构骨架（名称/标签/重量/进度），
      // 数值位置留空，保证卡片尺寸一致，不使用虚线框或插画
      var voidType = t.type && t.type !== 'Empty' ? t.type : '空槽';
      // normHex 已把 #00000000 裁成 #000000，纯黑视为"无色"不显示识别条
      var voidColor = (t.color && t.color !== '#00000000' && t.color !== '#000000') ? t.color : '';
      var voidMeta = '<div class="tray-meta">' +
        '<span class="tray-chip">' + esc(voidType) + '</span>' +
        (voidColor ? '<span class="tray-chip is-hex">' + esc(voidColor.toUpperCase()) + '</span>' : '') +
        '</div>';
      return '<div class="tray is-void' + (voidColor ? ' has-color' : '') + '"' +
        (voidColor ? ' style="--fill-color:' + esc(voidColor) + '"' : '') +
        ' data-tray="' + esc(t.id) + '">' + head +
        '<div class="tray-name is-void">未装料</div>' +
        voidMeta +
        '<div class="tray-weight"><b class="num">—</b><span>等待绑定</span></div>' +
        '<div class="tray-bar"><span style="width:0"></span></div>' +
        '<div class="tray-flags">' + (flags || '') + '</div>' +
        '<div class="tray-foot"><select class="sel" data-bind="' + esc(t.id) + '">' + spoolOptionsHtml('') + '</select></div>' +
        '</div>';
    }

    // 已绑定
    var f = filamentOf(sp);
    var total = num(sp.initial_weight) || num(f.weight);
    var p = pct(sp.remaining_weight, total);
    var st = statusOf(sp);
    var hex = f.color || '';
    var barCls = st.key === 'out' ? ' is-out' : st.key === 'low' ? ' is-warn' : '';
    var fill = hex || '';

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
    // 耗材真实色只承担左侧 3px 识别条，否则红色料卷（如 R3D）会被误读为告警。
    var bar = '<div class="tray-bar' + barCls + '"><span style="width:' + p.toFixed(1) + '%"></span></div>';

    return '<div class="tray is-bound' + (fill ? ' has-color' : '') + '"' +
      (fill ? ' style="--fill-color:' + esc(fill) + '"' : '') +
      ' data-tray="' + esc(t.id) + '">' + head +
      '<div class="tray-name">' + esc(f.name) + '</div>' +
      meta + weight + bar +
      (flags ? '<div class="tray-flags">' + flags + '</div>' : '<div class="tray-flags"></div>') +
      '<div class="tray-foot"><select class="sel" data-bind="' + esc(t.id) + '">' + spoolOptionsHtml(sp.id) + '</select></div>' +
      '</div>';
  }


  // 异步加载 AMS 状态并渲染
  function refreshAms() {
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

  /* ===========================================================
     当前打印（实时状态）+ 耗材用量手动补记
     数据来源：Home Assistant 打印实体，经网关 /ha-api/state/ 读取
     —— 本次任务的用量来自 Bambu Cloud 任务数据 amsDetailMapping，
        集成把它挂成 print_weight 实体的 extra attribute，
        形如 { "AMS 1 Tray 1": 205.93 }，即该槽位在本次任务中消耗的重量。
     =========================================================== */

  var PRINT_KEYS = [
    'print_status', 'print_progress', 'print_weight', 'remaining_time',
    'end_time', 'start_time', 'task_name', 'current_layer',
    'total_layer_count', 'active_nozzle', 'current_stage'
  ];

  var PRINT_STATUS_CN = {
    running: '打印中', paused: '已暂停', prepare: '准备中',
    finished: '已完成', failed: '失败', idle: '空闲', unknown: '未知'
  };

  // 当前打印机实体前缀（x2d_xxx）：优先用 AMS 状态里已算出的，其次从托盘列表推导
  function currentPrinterPrefix() {
    if (state.ams && state.ams.printerPrefix) return state.ams.printerPrefix;
    var trays = trayList();
    for (var i = 0; i < trays.length; i++) {
      var p = printerPrefixOf(trays[i].id);
      if (p) return p;
    }
    return '';
  }

  // 集成给出的槽位名 → 本项目的托盘 id
  // 集成规则（pybambu/models.py ams_slot_name）："AMS {单元} Tray {槽位}"，均从 1 开始
  function slotNameToTrayId(name, prefix) {
    var m = String(name || '').match(/^AMS\s+(\d+)\s+Tray\s+(\d+)$/i);
    if (m) return prefix + '_ams_' + m[1] + '_tray_' + m[2];
    if (/^external spool 2$/i.test(name)) return prefix + '_externalspool2_external_spool';
    if (/^external spool$/i.test(name)) return prefix + '_externalspool_external_spool';
    return '';
  }

  // 拉取当前打印状态
  function loadPrintState() {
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

  // 本次任务用到的槽位 → 对应的已绑定料卷
  function printSpoolTargets(p) {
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

  // 渲染「当前打印」区块
  function renderPrintLive() {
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

    var head = '<div class="print-head">' +
      '<span class="print-badge' + (p.running ? '' : ' is-done') + '">' + esc(p.statusCn) + '</span>' +
      '<div class="print-task" title="' + esc(p.taskName) + '">' + esc(p.taskName || '未命名任务') + '</div>' +
      '</div>';

    var bar = '<div class="print-bar"><span style="width:' + Math.max(0, Math.min(100, p.progress)).toFixed(1) + '%"></span></div>';

    var facts = '<div class="print-facts">';
    facts += pf('进度', p.progress.toFixed(0) + '%');
    if (p.totalLayer > 0) facts += pf('层数', p.layer + ' <u>/ ' + p.totalLayer + '</u>');
    if (p.remainingTime > 0 && p.running) facts += pf('剩余时间', r1(p.remainingTime) + ' <u>h</u>');
    if (p.endTime) facts += pf('预计结束', fmtTime(p.endTime).slice(5));
    if (p.nozzle) facts += pf('喷嘴', NOZZLE_CN[p.nozzle] || p.nozzle);
    if (targets.length) {
      var useText = targets.map(function (t) {
        return esc(t.trayLabel) + ' ' + r1(t.weight) + ' g';
      }).join(' · ');
      facts += pf('本次用料', useText, true);
    }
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
        '<button type="button" class="btn btn-primary" id="btnLogUse">补记本次消耗</button>' +
        '</div>';
    }

    host.innerHTML = head + bar + facts + note + btn;

    var b = $('#btnLogUse');
    if (b) b.onclick = function () { openLogModal(p); };

    updatePrintPill();
  }

  function pf(label, value, wide) {
    return '<div class="pf' + (wide ? ' is-wide' : '') + '">' +
      '<span class="pf-label">' + esc(label) + '</span>' +
      '<span class="pf-value">' + value + '</span></div>';
  }

  /* ---------------- 手动补记 ---------------- */
  // 幂等标记：同一料卷 + 同一任务只允许补记一次（存本地，避免重复累加）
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

  function openLogModal(p) {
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
      opts = state.spools.map(function (s) {
        var f = filamentOf(s);
        return '<option value="spool:' + s.id + '">' + esc(f.vendor + ' ' + f.name) + '（' + r1(s.remaining_weight) + ' g）</option>';
      }).join('');
    }
    sel.innerHTML = opts;

    $('#logTask').textContent = p.taskName || '未命名任务';
    logCtx = { print: p, taskKey: printTaskKey(p) };

    modal.hidden = false;
    syncLogFields();
  }

  // 依据当前选择的槽位刷新弹窗里的数值
  function syncLogFields() {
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
    } else if (p.running) {
      hint.textContent = 'Spoolman 的 use 接口按增量累加。此处填本次实际消耗量并累加到该料卷的已用重量上；' +
        '任务尚未结束，建议打印完成后再补记。';
    } else {
      hint.textContent = 'Spoolman 的 use 接口按增量累加。此处填本次实际消耗量并累加到该料卷的已用重量上。';
    }
  }

  function closeLogModal() {
    var modal = $('#logModal');
    if (modal) modal.hidden = true;
    logCtx = null;
  }

  function submitLogUse() {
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

  // 异步加载打印状态并渲染
  function refreshPrint() {
    return loadPrintState().then(function (p) {
      state.print = p;
      renderPrintLive();
    }).catch(function () { /* 打印状态读取失败不影响其它模块 */ });
  }

  function bindSpool(trayId, spoolId, sel) {
    if (!spoolId) return;
    var prev = sel.value;
    sel.disabled = true;
    fetch(API.bind, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spool_id: Number(spoolId), active_tray_id: trayId })
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(t); });
      return r.json();
    }).then(function () {
      return load();
    }).catch(function (e) {
      sel.disabled = false;
      sel.value = prev;
      alert('绑定失败：' + (e.message || e));
    });
  }

  /* ---------------- 预警 ---------------- */
  function renderAlerts() {
    var box = $('#alertList');
    var items = [];

    state.spools.forEach(function (s) {
      var f = filamentOf(s);
      var st = statusOf(s);
      var name = f.vendor + ' ' + f.name;
      var total = num(s.initial_weight) || num(f.weight);
      if (st.key === 'out') {
        items.push({ lv: 'lv-empty', ico: ICON.warn, title: name, desc: f.material + ' · 已耗尽', tag: '耗尽' });
      } else if (st.pct <= 10) {
        items.push({ lv: 'lv-low', ico: ICON.warn, title: name, desc: f.material + ' · 剩余 ' + r1(s.remaining_weight) + ' g（' + st.pct.toFixed(0) + '%）', tag: '即将耗尽' });
      } else if (st.key === 'low') {
        items.push({ lv: 'lv-low', ico: ICON.warn, title: name, desc: f.material + ' · 剩余 ' + r1(s.remaining_weight) + ' g（' + st.pct.toFixed(0) + '%）', tag: '偏低' });
      }
      var lu = daysAgo(s.last_used);
      var reg = daysAgo(s.registered);
      if (!s.last_used && reg !== null && reg >= 30) {
        items.push({ lv: 'lv-idle', ico: ICON.clock, title: name + ' 长期未使用', desc: '登记于 ' + fmtTime(s.registered) + '，尚未使用过', tag: Math.round(reg) + ' 天' });
      } else if (lu !== null && lu >= 30) {
        items.push({ lv: 'lv-idle', ico: ICON.clock, title: name + ' 长期未使用', desc: '最后使用 ' + fmtTime(s.last_used), tag: Math.round(lu) + ' 天' });
      }
    });

    $('#alertCount').textContent = items.length ? items.length + ' 条提醒' : '';

    if (!items.length) {
      box.innerHTML = emptyBlock('暂无预警', '所有耗材库存充足且使用记录正常');
      return;
    }
    box.innerHTML = items.map(function (it) {
      return '<div class="alert-item ' + it.lv + '">' +
        '<span class="alert-ico">' + it.ico + '</span>' +
        '<span class="alert-main"><span class="alert-title">' + esc(it.title) + '</span>' +
        '<span class="alert-desc">' + esc(it.desc) + '</span></span>' +
        '<span class="alert-tag">' + esc(it.tag) + '</span></div>';
    }).join('');
  }

  /* ---------------- 活动记录 ---------------- */
  function renderActivity() {
    var box = $('#activityList');
    var events = [];

    state.spools.forEach(function (s) {
      var f = filamentOf(s);
      var name = f.vendor + ' ' + f.name;
      if (s.registered) {
        events.push({ kind: 'kind-add', ts: s.registered, title: '新增耗材 · ' + name, desc: f.material + ' · ' + fmtWeight(s.initial_weight || f.weight) });
      }
      if (s.first_used) {
        events.push({ kind: 'kind-use', ts: s.first_used, title: '首次使用 · ' + name, desc: '开始投入打印' });
      }
      if (num(s.used_weight) > 0) {
        events.push({
          kind: 'kind-use', ts: s.last_used || s.first_used,
          title: '耗材消耗 · ' + name,
          desc: '累计已用 ' + fmtWeight(s.used_weight) + '，剩余 ' + fmtWeight(s.remaining_weight)
        });
      }
      var bt = boundTrayOf(s);
      if (bt) {
        var c = classifyTray(bt);
        events.push({ kind: 'kind-bind', ts: null, title: '绑定托盘 · ' + name, desc: '当前位于 ' + c.label });
      }
    });

    var timed = events.filter(function (e) { return e.ts; });
    var untimed = events.filter(function (e) { return !e.ts; });
    timed.sort(function (a, b) { return new Date(b.ts) - new Date(a.ts); });

    // 底部区域保持克制：时间事件最多 8 条，总条目上限 10 条，超出折叠为提示
    var MAX_TIMED = 8, MAX_TOTAL = 10;
    var list = timed.slice(0, MAX_TIMED);
    var rest = timed.length - list.length;
    if (list.length < MAX_TOTAL) {
      var room = MAX_TOTAL - list.length;
      var ut = untimed.slice(0, room);
      list = list.concat(ut);
      rest += untimed.length - ut.length;
    }
    var hidden = rest > 0 ? '<div class="list-more">另有 ' + rest + ' 条记录</div>' : '';

    if (!list.length) {
      box.innerHTML = emptyBlock('暂无活动记录', 'Spoolman 暂未记录任何耗材操作');
      return;
    }
    box.innerHTML = list.map(function (e) {
      return '<div class="activity-item">' +
        '<span class="activity-dot ' + e.kind + '"></span>' +
        '<span><span class="activity-title">' + esc(e.title) + '</span>' +
        '<span class="usage-meta">' + esc(e.desc) + '</span></span>' +
        '<span class="activity-time">' + (e.ts ? esc(relTime(e.ts)) : '当前状态') + '</span></div>';
    }).join('') + hidden;
  }

  function emptyBlock(title, desc) {
    return '<div class="empty-state">' + ICON.empty + '<div><b>' + esc(title) + '</b>' +
      '<div>' + esc(desc) + '</div></div></div>';
  }

  /* ---------------- 扫码 ---------------- */
  var scanTimer = null;
  function openScan() {
    var modal = $('#scanModal');
    modal.hidden = false;
    var sel = $('#scanTarget');
    sel.innerHTML = trayList().map(function (t) {
      return '<option value="' + esc(t.id) + '">' + esc(t.meta.label) + '</option>';
    }).join('');
    $('#scanResult').textContent = '';
  }
  function closeScan() {
    stopScan();
    $('#scanModal').hidden = true;
  }
  function stopScan() {
    if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
    var v = $('#scanVideo');
    if (v && v.srcObject) { v.srcObject.getTracks().forEach(function (t) { t.stop(); }); v.srcObject = null; }
  }
  function startScan() {
    var res = $('#scanResult');
    if (!('BarcodeDetector' in window)) {
      res.className = 'scan-result err';
      res.textContent = '当前浏览器不支持 BarcodeDetector，请使用 Chrome / Edge；也可在经典页使用扫码功能。';
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function (stream) {
      var v = $('#scanVideo');
      v.srcObject = stream;
      v.play();
      var det = new BarcodeDetector({ formats: ['qr_code', 'code_128', 'ean_13', 'data_matrix'] });
      scanTimer = setInterval(function () {
        det.detect(v).then(function (codes) {
          if (!codes.length) return;
          var code = codes[0].rawValue;
          stopScan();
          lookupBarcode(code);
        }).catch(function () {});
      }, 600);
    }).catch(function (e) {
      res.className = 'scan-result err';
      res.textContent = '无法访问摄像头：' + (e.message || e);
    });
  }
  function lookupBarcode(code) {
    var res = $('#scanResult');
    res.className = 'scan-result';
    res.textContent = '正在查询条码 ' + code + ' …';
    fetchJSON(API.barcode + encodeURIComponent(code)).then(function (d) {
      var spools = (d && d.spools) || [];
      if (!spools.length) {
        res.className = 'scan-result err';
        res.textContent = 'Spoolman 中没有找到条码为 ' + code + ' 的料卷。';
        return;
      }
      var sp = spools[0];
      var f = filamentOf(sp);
      var target = $('#scanTarget').value;
      res.className = 'scan-result ok';
      res.textContent = '识别到 ' + f.vendor + ' ' + f.name + '（' + f.material + '），正在绑定…';
      fetch(API.bind, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spool_id: Number(sp.id), active_tray_id: target })
      }).then(function (r) {
        if (!r.ok) throw new Error('绑定失败 HTTP ' + r.status);
        res.textContent = '已绑定到 ' + classifyTray(target).label + '。';
        return load();
      }).catch(function (e) {
        res.className = 'scan-result err';
        res.textContent = '绑定失败：' + (e.message || e);
      });
    }).catch(function (e) {
      res.className = 'scan-result err';
      res.textContent = '查询失败：' + (e.message || e);
    });
  }

  /* ---------------- 渲染入口 ---------------- */
  // 单模块渲染失败时降级为「数据不可用」，不影响其它模块正常渲染
  function safeRender(name, fn, hostId) {
    try {
      fn();
    } catch (e) {
      if (window.console && console.warn) console.warn('[纺车工] 模块渲染失败：' + name, e);
      var host = hostId ? $(hostId) : null;
      if (host) host.innerHTML = emptyBlock('数据不可用', (e && e.message) || String(e));
    }
  }

  function renderAll(silent) {
    chartDefaults();

    if (state.error) {
      $('#sysStatus').textContent = '连接失败';
      $('#sysStatus').classList.add('is-off');
      $('#footStatus').textContent = '数据获取失败：' + state.error;
      $('#statGrid').innerHTML = '';
      $('#amsPanel').innerHTML = emptyBlock('无法获取数据', state.error);
      return;
    }

    $('#sysStatus').textContent = '已连接';
    $('#sysStatus').classList.remove('is-off');
    $('#footStatus').textContent = '最近同步 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) +
      ' · Spoolman ' + (state.spools.length ? state.spools.length + ' 卷在库' : '空库');

    safeRender('库存概览', renderStats, '#statGrid');
    safeRender('材料分布', renderMaterialChart, '#materialBars');
    safeRender('品牌分布', renderBrandChart, '#brandBars');
    safeRender('颜色分布', renderColors, '#colorGrid');
    safeRender('库存清单', renderStock, '#stockGrid');
    safeRender('消耗统计', function () { renderUsage(silent); }, '#usageList');
    safeRender('设备托盘', function () { renderAmsPanel(state.ams); }, '#amsPanel');
    safeRender('库存提醒', renderAlerts, '#alertList');
    safeRender('最近活动', renderActivity, '#activityList');
    safeRender('当前打印', renderPrintLive, '#printCard');

    // 打印历史是独立数据源（spoolman-history 服务），
    // 只在当前就停留在历史页时才跟随自动刷新拉取。
    // 注意：自动刷新保留当前页码，不能把用户翻到的页重置回第 1 页。
    if (parseHash().view === 'history' && parseHash().sub === 'list' && state.hist) {
      loadHistory();
    }

    // AMS 内部状态与打印状态异步加载（不影响其它模块）
    // 打印状态需要 AMS 阶段算出的打印机实体前缀，首次必须串行；之后 print 走
    // trayList() 自带的推导逻辑，可独立刷新。
    if (!state.ams) {
      refreshAms().then(function () { return refreshPrint(); });
    } else {
      refreshPrint();
    }
  }

  /* ===========================================================
     多级页面路由
     一级：#/overview  #/trays  #/consumption  #/inventory
     二级：#/inventory/list | material | brand | color
     hash 驱动 → 可深链接、浏览器前进后退可用；
     数据只加载一次，切换视图不重复请求，只做显示与尺寸修正。
     =========================================================== */

  var ROUTES = {
    overview: { title: '总览' },
    trays: { title: '托盘' },
    consumption: { title: '消耗' },
    inventory: { title: '库存', subs: ['list', 'material', 'brand', 'color'] },
    history: { title: '历史', subs: ['list', 'stats'] }
  };

  // 解析当前 hash → { view, sub }
  function parseHash() {
    var h = String(window.location.hash || '').replace(/^#\/?/, '');
    var parts = h.split('/').filter(function (s) { return s; });
    var view = parts[0] || 'overview';
    if (!ROUTES[view]) view = 'overview';
    var def = ROUTES[view];
    var sub = '';
    if (def.subs) {
      sub = (parts[1] && def.subs.indexOf(parts[1]) >= 0) ? parts[1] : def.subs[0];
    }
    return { view: view, sub: sub };
  }

  // 应用路由：切换视图容器、二级面板、导航高亮
  function applyRoute() {
    var r = parseHash();
    var def = ROUTES[r.view];

    $$('.view').forEach(function (v) {
      v.hidden = v.getAttribute('data-view') !== r.view;
    });

    $$('#topnav a[data-view]').forEach(function (a) {
      a.classList.toggle('active', a.getAttribute('data-view') === r.view);
    });

    if (def.subs) {
      $$('#stockSubnav button[data-sub]').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-sub') === r.sub);
      });
      $$('#view-inventory .subpanel').forEach(function (p) {
        p.hidden = p.getAttribute('data-sub') !== r.sub;
      });
    }

    if (r.view === 'history') {
      $$('#histSubnav button[data-sub]').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-sub') === r.sub);
      });
      $$('#view-history .subpanel').forEach(function (p) {
        p.hidden = p.getAttribute('data-sub') !== r.sub;
      });
    }

    syncViewLayout(r.view);
    window.scrollTo(0, 0);
  }

  // 视图激活后的尺寸修正：图表与托盘列数都依赖容器的实际宽度，
  // 隐藏容器宽高为 0，必须等显示出来再算。
  function syncViewLayout(view) {
    if (view === 'consumption') {
      // 首次进入消耗页时图表还没建（建在不可见容器里尺寸为 0），这里补建并刷新
      renderUsage(true);
      if (state.charts.usage) {
        try { state.charts.usage.resize(); } catch (e) { /* 忽略 */ }
      }
    }
    if (view === 'trays') {
      applyTrayColumns();
    }
    if (view === 'history') {
      var sub = parseHash().sub;
      if (sub === 'stats') {
        // 统计页直接取服务端统计接口，不依赖列表数据
        renderHistStats();
      } else {
        if (!state.hist) {
          loadHistory();
        } else {
          renderHistory();
        }
      }
    }
  }

  // 顶栏打印状态徽标：任何页面都能看到当前是否有任务在跑
  function updatePrintPill() {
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

  /* ===========================================================
     打印历史
     数据来源：spoolman-history 服务（SQLite），经网关 /history/ 反代。
     该服务自己轮询 Home Assistant 采集打印任务，
     历史数据由 HA recorder 回溯补齐，模型 / 时间 / 重量齐全。
     =========================================================== */

  var HIST_STATUS = {
    completed: '已完成',
    running: '进行中',
    failed: '失败',
    cancelled: '已取消',
    interrupted: '中断'
  };

  // 分页状态：page 从 1 起，pageSize 每页条数。
  // 列表只渲染当前页的记录，DOM 里不会随数据量增长而膨胀。
  var histQuery = { q: '', days: 30, status: '', page: 1, pageSize: 20 };
  var histLoading = false;

  // 筛选条件查询串：列表与统计共用，保证两边口径一致。
  // withRange=false 时不带时间范围（统计页的「总体」不受时间筛选影响）。
  function histFilterQS(withRange) {
    var p = [];
    if (histQuery.q) p.push('q=' + encodeURIComponent(histQuery.q));
    if (histQuery.status) p.push('status=' + encodeURIComponent(histQuery.status));
    if (withRange !== false && histQuery.days > 0) {
      p.push('from=' + Math.floor((Date.now() - histQuery.days * 86400000) / 1000));
    }
    return p.join('&');
  }

  // 拉取历史数据（只取当前页）
  function loadHistory() {
    var qs = histFilterQS(true);
    var url = API.histPrints + '?page=' + histQuery.page +
              '&page_size=' + histQuery.pageSize + (qs ? '&' + qs : '');
    histLoading = true;
    var tb = $('#histTable');
    if (tb) tb.classList.add('is-loading');
    return fetchJSON(url).then(function (d) {
      histLoading = false;
      var list = (d && d.prints) || [];
      var total = (d && d.total) || 0;
      var pages = (d && d.pages) || 1;
      // 筛选后总页数可能变少，页码越界则回退到最后一页重取
      if (histQuery.page > pages) {
        histQuery.page = pages;
        return loadHistory();
      }
      state.hist = {
        prints: list,
        total: total,
        page: (d && d.page) || histQuery.page,
        pages: pages,
        pageSize: (d && d.page_size) || histQuery.pageSize
      };
      renderHistory();
      loadHistSummary();
    }).catch(function (e) {
      histLoading = false;
      var t = $('#histTable');
      if (t) {
        t.classList.remove('is-loading');
        t.innerHTML = '<div class="ht-empty">历史数据读取失败：' + esc(e.message || e) + '</div>';
      }
      var d = $('#histDesc');
      if (d) d.textContent = '历史服务不可用';
    });
  }

  // 汇总条：走服务端统计接口，反映筛选后的全量结果（与当前页无关）
  function loadHistSummary() {
    var qs = histFilterQS(true);
    var url = API.histStats + (qs ? '?' + qs : '');
    return fetchJSON(url).then(function (s) {
      if (!s) return;
      var sum = $('#histSummary');
      if (!sum) return;
      sum.innerHTML =
        '<div class="hs-item"><span class="hs-label">打印次数</span>' +
        '<span class="hs-value">' + num(s.count) + '</span></div>' +
        '<div class="hs-item"><span class="hs-label">总用量</span>' +
        '<span class="hs-value">' + fmtWeight(s.total_weight) + '</span></div>' +
        '<div class="hs-item"><span class="hs-label">累计时长</span>' +
        '<span class="hs-value">' + histDur(s.total_duration_min) + '</span></div>' +
        '<div class="hs-item"><span class="hs-label">不同模型</span>' +
        '<span class="hs-value">' + num(s.distinct_models) + '</span></div>' +
        '<div class="hs-item"><span class="hs-label">异常中止</span>' +
        '<span class="hs-value">' + num(s.abnormal) + '</span></div>';
    }).catch(function () { /* 统计失败不阻塞列表 */ });
  }

  // AMS 槽位文字：1-1 -> AMS 1 · 槽位 1
  function histTrayText(usage) {
    var keys = Object.keys(usage || {});
    if (!keys.length) return '';
    return keys.map(function (k) {
      var v = usage[k] || {};
      return 'AMS ' + (v.unit != null ? v.unit : k.split('-')[0]) +
             ' · 槽位 ' + (v.tray != null ? v.tray : k.split('-')[1]);
    }).join('，');
  }

  function histDur(min) {
    var m = num(min);
    if (!m) return '—';
    if (m < 60) return Math.round(m) + ' 分';
    var h = Math.floor(m / 60);
    var r = Math.round(m % 60);
    if (h < 24) return h + ' 时' + (r ? ' ' + r + ' 分' : '');
    return Math.floor(h / 24) + ' 天' + (h % 24 ? ' ' + (h % 24) + ' 时' : '');
  }

  var STATUS_ORDER = ['running', 'completed', 'failed', 'cancelled', 'interrupted'];

  // 生成页码序列：首页 … 当前页±1 … 末页
  function pagerPages(cur, total) {
    if (total <= 7) {
      var all = [];
      for (var i = 1; i <= total; i++) all.push(i);
      return all;
    }
    var set = {};
    set[1] = 1; set[2] = 2; set[total] = total; set[total - 1] = total - 1;
    for (var k = cur - 1; k <= cur + 1; k++) if (k >= 1 && k <= total) set[k] = 1;
    var keys = Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
    var out = [], prev = 0;
    keys.forEach(function (n) {
      if (prev && n - prev > 1) out.push('…');
      out.push(n);
      prev = n;
    });
    return out;
  }

  function renderHistory() {
    var host = $('#histTable');
    var pager = $('#histPager');
    if (!host) return;
    var h = state.hist || { prints: [], total: 0, page: 1, pages: 1, pageSize: histQuery.pageSize };
    var list = h.prints || [];

    // ── 表头 + 行（只渲染当前页）──
    var head = '<div class="ht-head">' +
      '<div>开始时间</div>' +
      '<div>模型</div>' +
      '<div style="text-align:right" class="ht-col-weight">重量</div>' +
      '<div style="text-align:right" class="ht-col-dur">时长</div>' +
      '<div class="ht-col-tray">耗用槽位</div>' +
      '<div>状态</div>' +
      '</div>';

    if (!list.length) {
      host.innerHTML = head + '<div class="ht-empty">没有符合条件的打印记录</div>';
      if (pager) pager.innerHTML = '';
      return;
    }

    var rows = list.map(function (p) {
      var d = new Date(p.start_time);
      var date = isNaN(d.getTime()) ? '—' : d.getFullYear() + '-' +
        ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
      var time = isNaN(d.getTime()) ? '' :
        ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
      var tray = histTrayText(p.ams_usage);
      var w = num(p.total_weight);
      var cls = HIST_STATUS[p.status] ? p.status : 'cancelled';
      var warn = (p.weight_final === 0 || p.weight_final === false)
        ? ' · 预估' : '';
      return '<div class="ht-row' + (p.status === 'running' ? ' is-running' : '') + '">' +
        '<div class="ht-time"><b>' + date + '</b><span>' + time + '</span></div>' +
        '<div class="ht-name">' + esc(p.task_name) +
          (p.total_layer ? '<small>共 ' + num(p.total_layer) + ' 层</small>' : '') + '</div>' +
        '<div class="ht-num ht-col-weight' + (w ? ' is-strong' : '') + '">' +
          (w ? fmtWeight(w) : '—') + '</div>' +
        '<div class="ht-num ht-col-dur">' + histDur(p.duration_min) + '</div>' +
        '<div class="ht-num ht-col-tray">' + (tray ? esc(tray) : '—') + '</div>' +
        '<div><span class="ht-badge ' + cls + '">' +
          (HIST_STATUS[p.status] || p.status) + warn + '</span></div>' +
        '</div>';
    }).join('');

    host.innerHTML = head + rows;
    if (host) host.classList.remove('is-loading');

    // ── 分页器 ──
    if (pager) {
      var total = h.total || 0;
      var pages = h.pages || 1;
      var cur = h.page || 1;
      var size = h.pageSize || histQuery.pageSize;
      var from = total ? (cur - 1) * size + 1 : 0;
      var to = Math.min(cur * size, total);

      var btns = '';
      btns += '<button type="button" class="hp-btn" data-pg="' + (cur - 1) + '"' +
        (cur <= 1 ? ' disabled' : '') + ' title="上一页">‹</button>';
      pagerPages(cur, pages).forEach(function (p) {
        if (p === '…') {
          btns += '<span class="hp-gap">…</span>';
        } else {
          btns += '<button type="button" class="hp-btn' + (p === cur ? ' active' : '') +
            '" data-pg="' + p + '">' + p + '</button>';
        }
      });
      btns += '<button type="button" class="hp-btn" data-pg="' + (cur + 1) + '"' +
        (cur >= pages ? ' disabled' : '') + ' title="下一页">›</button>';

      pager.innerHTML =
        '<div class="hp-info">第 ' + from + '–' + to + ' 条 / 共 ' + total + ' 条</div>' +
        '<div class="hp-pages">' + btns + '</div>' +
        '<div class="hp-size">每页' +
          '<select id="histPageSize" class="hp-select" aria-label="每页条数">' +
          [20, 50, 100].map(function (n) {
            return '<option value="' + n + '"' + (n === size ? ' selected' : '') + '>' + n + '</option>';
          }).join('') +
        '</select>条</div>';

      $$('#histPager .hp-btn').forEach(function (b) {
        b.onclick = function () {
          var pg = parseInt(b.getAttribute('data-pg'), 10);
          if (!pg || pg < 1 || pg > pages || pg === cur) return;
          histQuery.page = pg;
          loadHistory();
          // 翻页后回到列表顶部，避免停在页面底部
          var tbl = $('#histTable');
          if (tbl) tbl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };
      });
      var sel = $('#histPageSize');
      if (sel) {
        sel.onchange = function () {
          histQuery.pageSize = parseInt(sel.value, 10) || 20;
          histQuery.page = 1;
          loadHistory();
        };
      }
    }
  }

  // 汇总统计面板
  function renderHistStats() {
    var host = $('#histStats');
    if (!host) return;
    // 统计口径与列表筛选保持一致（q / status），但不套时间范围，
    // 这样「总体用量」始终是全量，「近 7/30 天」由服务端切片给出。
    var qs = histFilterQS(false);
    fetchJSON(API.histStats + (qs ? '?' + qs : '')).then(function (s) {
      var top = (s && s.top_models) || [];
      var maxW = top.reduce(function (m, t) { return Math.max(m, num(t.w)); }, 0) || 1;
      var recent = (s && s.recent) || {};
      var s7 = recent.d7 || { count: 0, weight: 0, duration_min: 0 };
      var s30 = recent.d30 || { count: 0, weight: 0, duration_min: 0 };
      var avg = num(s.count) ? num(s.total_weight) / num(s.count) : 0;

      var cards = '';
      cards += '<div class="hstat-card"><div class="hstat-card-head">' +
        '<h3>总体用量</h3><span>全部历史记录</span></div><div class="hstat-rows">' +
        '<div class="hstat-row"><span class="hstat-name">打印次数</span>' +
        '<span class="hstat-w">' + num(s.count) + '</span></div>' +
        '<div class="hstat-row"><span class="hstat-name">总用量</span>' +
        '<span class="hstat-w">' + fmtWeight(s.total_weight) + '</span></div>' +
        '<div class="hstat-row"><span class="hstat-name">累计打印时长</span>' +
        '<span class="hstat-w">' + histDur(s.total_duration_min) + '</span></div>' +
        '<div class="hstat-row"><span class="hstat-name">不同模型数</span>' +
        '<span class="hstat-w">' + num(s.distinct_models) + '</span></div>' +
        '<div class="hstat-row"><span class="hstat-name">单次平均用量</span>' +
        '<span class="hstat-w">' + fmtWeight(avg) + '</span></div>' +
        '</div></div>';

      cards += '<div class="hstat-card"><div class="hstat-card-head">' +
        '<h3>近期用量</h3><span>按开始时间切片</span></div><div class="hstat-rows">' +
        '<div class="hstat-row"><span class="hstat-name">近 7 天 · 打印次数</span>' +
        '<span class="hstat-w">' + num(s7.count) + '</span></div>' +
        '<div class="hstat-row"><span class="hstat-name">近 7 天 · 用量</span>' +
        '<span class="hstat-w">' + fmtWeight(s7.weight) + '</span></div>' +
        '<div class="hstat-row"><span class="hstat-name">近 7 天 · 时长</span>' +
        '<span class="hstat-w">' + histDur(s7.duration_min) + '</span></div>' +
        '<div class="hstat-row"><span class="hstat-name">近 30 天 · 打印次数</span>' +
        '<span class="hstat-w">' + num(s30.count) + '</span></div>' +
        '<div class="hstat-row"><span class="hstat-name">近 30 天 · 用量</span>' +
        '<span class="hstat-w">' + fmtWeight(s30.weight) + '</span></div>' +
        '<div class="hstat-row"><span class="hstat-name">近 30 天 · 时长</span>' +
        '<span class="hstat-w">' + histDur(s30.duration_min) + '</span></div>' +
        '</div></div>';

      cards += '<div class="hstat-card"><div class="hstat-card-head">' +
        '<h3>模型排行</h3><span>按打印次数</span></div><div class="hstat-rows">' +
        (top.length ? top.map(function (t) {
          var w = num(t.w);
          return '<div class="hstat-row"><span class="hstat-name" title="' +
            esc(t.task_name) + '">' + esc(t.task_name) + '</span>' +
            '<span class="hstat-cnt">' + num(t.n) + '</span>' +
            '<span class="hstat-bar"><i style="width:' +
            Math.round(w / maxW * 100) + '%"></i></span>' +
            '<span class="hstat-w">' + fmtWeight(w) + '</span></div>';
        }).join('') : '<div class="ht-empty">暂无数据</div>') +
        '</div></div>';

      host.innerHTML = cards;
    }).catch(function (e) {
      host.innerHTML = '<div class="ht-empty">统计读取失败：' + esc(e.message || e) + '</div>';
    });
  }

  // 筛选与事件
  function initHistory() {
    var q = $('#histQ');
    if (q) {
      var timer = null;
      q.oninput = function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          histQuery.q = q.value.trim();
          histQuery.page = 1;
          loadHistory();
        }, 260);
      };
    }
    var ranges = $('#histRanges');
    if (ranges) {
      ranges.onclick = function (e) {
        var b = e.target.closest('button[data-days]');
        if (!b) return;
        $$('#histRanges button').forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active');
        histQuery.days = parseInt(b.getAttribute('data-days'), 10) || 0;
        histQuery.page = 1;
        loadHistory();
      };
    }
    var st = $('#histStatus');
    if (st) {
      st.onchange = function () {
        histQuery.status = st.value;
        histQuery.page = 1;
        loadHistory();
      };
    }
    var sub = $('#histSubnav');
    if (sub) {
      sub.onclick = function (e) {
        var b = e.target.closest('button[data-sub]');
        if (!b) return;
        window.location.hash = '#/history/' + b.getAttribute('data-sub');
      };
    }
  }

  /* ---------------- 页脚色板 ---------------- */
  // From Uiverse.io by chase2k25 - https://uiverse.io/chase2k25/witty-squid-83
  // MIT License, Copyright (c) Cobp (Fabio Cobb), chase2k25 (chandu.exe)

  // 局域网是 HTTP（非安全上下文），navigator.clipboard 不可用，
  // 因此优先用 Clipboard API，失败后回退到 execCommand('copy')。
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () {
        showToast('已复制 ' + text);
      }).catch(function () {
        legacyCopy(text);
      });
    } else {
      legacyCopy(text);
    }
  }

  function legacyCopy(text) {
    // 移除临时 textarea 会把焦点甩到 body，导致按钮的 :focus 态（COPIED! 提示）丢失，
    // 因此先记住原焦点元素，复制后还原
    var prev = document.activeElement;
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    if (prev && prev.focus) {
      try { prev.focus({ preventScroll: true }); } catch (e) { prev.focus(); }
    }
    showToast(ok ? '已复制 ' + text : '复制失败：' + text);
  }

  // 轻量提示：复用现有色彩体系，不引入新组件
  var toastTimer = null;
  function showToast(msg) {
    var t = $('#copyToast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'copyToast';
      t.className = 'copy-toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 1800);
  }

  function initPalette() {
    var pal = $('#palette');
    if (!pal) return;
    $$('.pal-item', pal).forEach(function (b) {
      b.onclick = function () {
        var c = b.getAttribute('data-color');
        if (c) copyText(c);
      };
    });
  }

  /* ---------------- 事件绑定 ---------------- */
  function initNav() {
    window.addEventListener('hashchange', applyRoute);

    // 二级导航（库存页）
    $$('#stockSubnav button[data-sub]').forEach(function (b) {
      b.onclick = function () {
        window.location.hash = '#/inventory/' + b.getAttribute('data-sub');
      };
    });

    // 顶栏打印徽标：点击回到总览看详情
    var pill = $('#printPill');
    if (pill) pill.onclick = function () { window.location.hash = '#/overview'; };

    applyRoute();
  }

  function init() {
    $('#camBtn').onclick = openScan;

    // 原生页地址：跟随当前访问的主机名，固定 7912 端口。
    // Spoolman 只提供 HTTP，不支持 HTTPS，因此这里写死 http:// 而不是协议相对 URL；
    // 顶层跳转（新标签页）不受浏览器混合内容拦截影响。
    var spLink = $('#spoolmanLink');
    if (spLink) spLink.href = 'http://' + window.location.hostname + ':7912/';

    $$('#scanModal [data-close]').forEach(function (el) { el.onclick = closeScan; });
    $('#scanStart').onclick = startScan;

    // 补记弹窗
    $$('#logModal [data-close]').forEach(function (el) { el.onclick = closeLogModal; });
    $('#logSubmit').onclick = submitLogUse;
    $('#logSpoolSel').onchange = syncLogFields;
    $$('#rangeSwitch button').forEach(function (b) {
      b.onclick = function () {
        $$('#rangeSwitch button').forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active');
        state.range = Number(b.getAttribute('data-range'));
        renderUsage();
      };
    });

    initNav();
    initHistory();
    initPalette();
    load();
    setInterval(function () { if (!document.hidden) load(); }, 30000);

    // 视口变化时重算托盘列数（宽度变化会影响可容纳的列数）
    var rzTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(rzTimer);
      rzTimer = setTimeout(applyTrayColumns, 140);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
