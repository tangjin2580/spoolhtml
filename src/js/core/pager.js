/* ===========================================================
   通用分页器：打印历史与最近活动共用
   —— 只负责「渲染分页条 + 绑定点击」，数据获取由各模块自己负责
   =========================================================== */
import { $, $$, esc } from './dom.js';

/**
 * 页码序列：首页、末页、当前页前后各一页，其余折叠为省略号
 * @param {number} cur 当前页（1 起）
 * @param {number} total 总页数
 * @returns {Array<number|string>}
 */
export function pagerPages(cur, total) {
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

/**
 * 渲染分页器
 * @param {string} hostSel 分页器容器选择器
 * @param {Object} cfg
 *   total     总条数
 *   page      当前页（1 起）
 *   pages     总页数
 *   pageSize  每页条数
 *   sizes     可选的每页条数列表（空数组则不渲染选择器）
 *   sizeId    每页条数下拉的 id
 *   unit      计数单位文案，默认「条」
 *   onPage    翻页回调 (page)
 *   onSize    改每页条数回调 (size)
 */
export function renderPager(hostSel, cfg) {
  var host = $(hostSel);
  if (!host) return;

  var total = cfg.total || 0;
  var pages = Math.max(1, cfg.pages || 1);
  var cur = Math.min(Math.max(1, cfg.page || 1), pages);
  var size = cfg.pageSize || 20;
  var unit = cfg.unit || '条';

  if (!total) {
    host.innerHTML = '';
    host.hidden = true;
    return;
  }
  host.hidden = false;

  var from = (cur - 1) * size + 1;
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

  var sizeHtml = '';
  if (cfg.sizes && cfg.sizes.length) {
    sizeHtml = '<div class="hp-size">每页' +
      '<select class="hp-select" id="' + esc(cfg.sizeId || '') + '" aria-label="每页条数">' +
      cfg.sizes.map(function (n) {
        return '<option value="' + n + '"' + (n === size ? ' selected' : '') + '>' + n + '</option>';
      }).join('') +
      '</select>' + unit + '</div>';
  }

  host.innerHTML =
    '<div class="hp-info">第 ' + from + '–' + to + ' ' + unit + ' / 共 ' + total + ' ' + unit + '</div>' +
    '<div class="hp-pages">' + btns + '</div>' +
    sizeHtml;

  $$('.hp-btn', host).forEach(function (b) {
    b.onclick = function () {
      var pg = parseInt(b.getAttribute('data-pg'), 10);
      if (!pg || pg < 1 || pg > pages || pg === cur) return;
      if (cfg.onPage) cfg.onPage(pg);
    };
  });

  var sel = $('.hp-select', host);
  if (sel && cfg.onSize) {
    sel.onchange = function () {
      var n = parseInt(sel.value, 10);
      if (n && cfg.onSize) cfg.onSize(n);
    };
  }
}
