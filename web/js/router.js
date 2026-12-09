/* ===========================================================
   多级页面路由：hash 驱动，支持深链接与前进后退
   =========================================================== */
import { state } from './core/state.js';
import { $, $$ } from './core/dom.js';
import { renderUsage } from './modules/consumption.js';
import { applyTrayColumns } from './modules/trays.js';
import { renderStock } from './modules/inventory.js';
import { loadHistory, renderHistory, renderHistStats } from './modules/history.js';

export var ROUTES = {
  overview: { title: '总览' },
  trays: { title: '托盘' },
  consumption: { title: '消耗' },
  inventory: { title: '库存', subs: ['list', 'material', 'brand', 'color'] },
  history: { title: '历史', subs: ['list', 'stats'] }
};

export function parseHash() {
  var h = String(window.location.hash || '').replace(/^#\/?/, '');
  h = h.split('?')[0];   // 去掉 ?focus=4 之类的查询参数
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

/** hash 上的查询参数，例如 #/inventory/list?focus=4 → { focus: '4' } */
export { hashQuery } from './core/hash.js';

export function applyRoute() {
  var r = parseHash();
  var def = ROUTES[r.view];

  $$('.view').forEach(function (v) {
    v.hidden = v.getAttribute('data-view') !== r.view;
  });

  $$('#topnav a[data-view]').forEach(function (a) {
    var on = a.getAttribute('data-view') === r.view;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });

  if (def.subs) {
    $$('#stockSubnav button[data-sub]').forEach(function (b) {
      var on = b.getAttribute('data-sub') === r.sub;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('#view-inventory .subpanel').forEach(function (p) {
      p.hidden = p.getAttribute('data-sub') !== r.sub;
    });
  }

  if (r.view === 'history') {
    $$('#histSubnav button[data-sub]').forEach(function (b) {
      var on = b.getAttribute('data-sub') === r.sub;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('#view-history .subpanel').forEach(function (p) {
      p.hidden = p.getAttribute('data-sub') !== r.sub;
    });
  }

  syncViewLayout(r.view);
  window.scrollTo(0, 0);
}

export function syncViewLayout(view) {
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
  if (view === 'inventory') {
    // 重新渲染清单：总览页跳转过来时带有 ?focus= 参数，需要重新计算高亮
    var invSub = parseHash().sub;
    if (invSub === 'list') renderStock();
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

export function initNav() {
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
