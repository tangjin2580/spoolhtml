/* ===========================================================
   最近活动：时间线 + 翻页
   —— 耗材事件由 Spoolman 耗材档案派生（浏览器内存数据）；
      打印任务事件来自 spoolman-history 服务（最近若干条）。
   —— 两种来源合并后统一按时间排序，只渲染当前页。
   =========================================================== */
import { state } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { num, fmtWeight, relTime } from '../core/format.js';
import { API, fetchJSON } from '../core/api.js';
import { ICON } from '../core/icons.js';
import { filamentOf, boundTrayOf, classifyTray } from '../core/spools.js';
import { emptyBlock } from '../core/ui.js';
import { renderPager } from '../core/pager.js';

// 分页状态：page 从 1 起，pageSize 每页条数。
// 模块级保存，30 秒轮询重渲染后仍停在当前页。
var actQuery = { page: 1, pageSize: 8 };

// 最近打印任务（来自历史服务），刷新节流到 5 分钟一次
var recentPrints = [];
var printsLoadedAt = 0;
var PRINTS_TTL = 300000;

var KIND_ICON = {
  'kind-add': ICON.add,
  'kind-use': ICON.use,
  'kind-bind': ICON.bind,
  'kind-print': ICON.print
};

/** 打印时长文案 */
function durText(min) {
  var m = num(min);
  if (!m) return '';
  if (m < 60) return Math.round(m) + ' 分';
  var h = Math.floor(m / 60);
  var r = Math.round(m % 60);
  if (h < 24) return h + ' 时' + (r ? ' ' + r + ' 分' : '');
  return Math.floor(h / 24) + ' 天';
}

/** 打印状态文案 */
var PRINT_ST = {
  completed: '已完成', running: '进行中', failed: '失败',
  cancelled: '已取消', interrupted: '中断'
};

/** 从耗材档案派生活动条目（有时间戳的在前，无时间戳的「当前状态」在后） */
function buildEvents() {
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

  // 打印任务：来自历史服务
  recentPrints.forEach(function (p) {
    var w = num(p.total_weight);
    var d = durText(p.duration_min);
    var desc = [];
    desc.push(PRINT_ST[p.status] || p.status || '未知');
    if (w) desc.push('用量 ' + fmtWeight(w));
    if (d) desc.push('耗时 ' + d);
    if (p.total_layer) desc.push('共 ' + num(p.total_layer) + ' 层');
    events.push({
      kind: 'kind-print',
      ts: p.start_time || null,
      title: '打印任务 · ' + (p.task_name || '未命名任务'),
      desc: desc.join(' · ')
    });
  });

  var timed = events.filter(function (e) { return e.ts; });
  var untimed = events.filter(function (e) { return !e.ts; });
  timed.sort(function (a, b) { return new Date(b.ts) - new Date(a.ts); });
  return timed.concat(untimed);
}

/**
 * 拉取最近打印任务并合入活动流
 * —— 5 分钟内只请求一次，避免 30 秒轮询把历史服务打爆
 */
export function loadRecentPrints(force) {
  var now = Date.now();
  if (!force && now - printsLoadedAt < PRINTS_TTL) return Promise.resolve();
  printsLoadedAt = now;
  return fetchJSON(API.histPrints + '?page=1&page_size=8')
    .then(function (d) {
      recentPrints = (d && d.prints) || [];
      renderActivity();
    })
    .catch(function () {
      // 历史服务不可用时活动流只显示耗材事件，不影响其它内容
    });
}

export function renderActivity() {
  var box = $('#activityList');
  if (!box) return;

  var all = buildEvents();
  var total = all.length;
  var pages = Math.max(1, Math.ceil(total / actQuery.pageSize));
  // 数据变少导致页码越界时回退到最后一页
  if (actQuery.page > pages) actQuery.page = pages;

  if (!total) {
    box.innerHTML = emptyBlock('暂无活动记录', 'Spoolman 暂未记录任何耗材操作');
    renderPager('#activityPager', { total: 0 });
    return;
  }

  var from = (actQuery.page - 1) * actQuery.pageSize;
  var list = all.slice(from, from + actQuery.pageSize);

  box.innerHTML = list.map(function (e) {
    var ico = KIND_ICON[e.kind] || ICON.spool;
    return '<div class="activity-item ' + e.kind + '">' +
      '<span class="activity-dot ' + e.kind + '">' + ico + '</span>' +
      '<span class="tl-main">' +
        '<span class="tl-head">' +
          '<span class="activity-title">' + esc(e.title) + '</span>' +
          '<span class="activity-time">' + (e.ts ? esc(relTime(e.ts)) : '当前状态') + '</span>' +
        '</span>' +
        '<span class="usage-meta">' + esc(e.desc) + '</span>' +
      '</span>' +
      '</div>';
  }).join('');

  renderPager('#activityPager', {
    total: total,
    page: actQuery.page,
    pages: pages,
    pageSize: actQuery.pageSize,
    sizes: [5, 8, 15, 30],
    sizeId: 'activityPageSize',
    unit: '条',
    onPage: function (pg) {
      actQuery.page = pg;
      renderActivity();
    },
    onSize: function (n) {
      actQuery.pageSize = n;
      actQuery.page = 1;
      renderActivity();
    }
  });
}
