/* ===========================================================
   打印历史：服务端分页列表与汇总统计
   =========================================================== */
import { state } from '../core/state.js';
import { API, fetchJSON } from '../core/api.js';
import { $, $$, esc } from '../core/dom.js';
import { renderPager } from '../core/pager.js';
import { num, fmtWeight } from '../core/format.js';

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

function histFilterQS(withRange) {
  var p = [];
  if (histQuery.q) p.push('q=' + encodeURIComponent(histQuery.q));
  if (histQuery.status) p.push('status=' + encodeURIComponent(histQuery.status));
  if (withRange !== false && histQuery.days > 0) {
    p.push('from=' + Math.floor((Date.now() - histQuery.days * 86400000) / 1000));
  }
  return p.join('&');
}

export function loadHistory() {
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

export function loadHistSummary() {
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

export function renderHistory() {
  var host = $('#histTable');
  var pager = $('#histPager');
  if (!host) return;
  var h = state.hist || { prints: [], total: 0, page: 1, pages: 1, pageSize: histQuery.pageSize };
  var list = h.prints || [];

  // ── 表头 + 行（只渲染当前页）──
  var head = '<div class="ht-head" role="row">' +
    '<div role="columnheader">开始时间</div>' +
    '<div role="columnheader">模型</div>' +
    '<div role="columnheader" style="text-align:right" class="ht-col-weight">重量</div>' +
    '<div role="columnheader" style="text-align:right" class="ht-col-dur">时长</div>' +
    '<div role="columnheader" class="ht-col-tray">耗用槽位</div>' +
    '<div role="columnheader">状态</div>' +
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
    return '<div class="ht-row' + (p.status === 'running' ? ' is-running' : '') + '" role="row">' +
      '<div class="ht-time" role="cell"><b>' + date + '</b><span>' + time + '</span></div>' +
      '<div class="ht-name" role="cell">' + esc(p.task_name) +
        (p.total_layer ? '<small>共 ' + num(p.total_layer) + ' 层</small>' : '') + '</div>' +
      '<div class="ht-num ht-col-weight' + (w ? ' is-strong' : '') + '" role="cell">' +
        (w ? fmtWeight(w) : '—') + '</div>' +
      '<div class="ht-num ht-col-dur" role="cell">' + histDur(p.duration_min) + '</div>' +
      '<div class="ht-num ht-col-tray" role="cell">' + (tray ? esc(tray) : '—') + '</div>' +
      '<div role="cell"><span class="ht-badge ' + cls + '">' +
        (HIST_STATUS[p.status] || p.status) + warn + '</span></div>' +
      '</div>';
  }).join('');

  host.innerHTML = head + rows;
  if (host) host.classList.remove('is-loading');

  // ── 分页器（共享组件）──
  if (pager) {
    renderPager('#histPager', {
      total: h.total || 0,
      page: h.page || 1,
      pages: h.pages || 1,
      pageSize: h.pageSize || histQuery.pageSize,
      sizes: [20, 50, 100],
      sizeId: 'histPageSize',
      unit: '条',
      onPage: function (pg) {
        histQuery.page = pg;
        loadHistory();
        // 翻页后回到列表顶部，避免停在页面底部
        var tbl = $('#histTable');
        if (tbl) tbl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
      onSize: function (n) {
        histQuery.pageSize = n;
        histQuery.page = 1;
        loadHistory();
      }
    });
  }
}

export function renderHistStats() {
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

export function initHistory() {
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
