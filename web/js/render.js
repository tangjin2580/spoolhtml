/* ===========================================================
   渲染入口：统一调度各模块，单模块失败不影响整体
   =========================================================== */
import { state } from './core/state.js';
import { $, $$ } from './core/dom.js';
import { emptyBlock } from './core/ui.js';
import { renderStats } from './modules/stats.js';
import { chartDefaults, renderMaterialChart, renderBrandChart } from './modules/charts.js';
import { renderColors, renderStock } from './modules/inventory.js';
import { renderUsage } from './modules/consumption.js';
import { renderAmsPanel, refreshAms } from './modules/trays.js';
import { renderAlerts } from './modules/alerts.js';
import { renderActivity, loadRecentPrints } from './modules/activity.js';
import { renderOverviewViz } from './modules/overview-viz.js';
import { renderPrintLive, refreshPrint } from './modules/print.js';
import { loadHistory } from './modules/history.js';
import { parseHash } from './router.js';

function safeRender(name, fn, hostId) {
  try {
    fn();
  } catch (e) {
    if (window.console && console.warn) console.warn('[纺车工] 模块渲染失败：' + name, e);
    var host = hostId ? $(hostId) : null;
    if (host) host.innerHTML = emptyBlock('数据不可用', (e && e.message) || String(e));
  }
}

/** 标题区的连接状态与同步时间 */
function renderHero() {
  var txt = $('#ovConnText');
  var chip = $('#ovConn');
  var sync = $('#ovSync');
  var now = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  if (txt) {
    txt.textContent = state.error
      ? 'Spoolman 连接失败'
      : 'Spoolman 已连接 · ' + (state.spools.length ? state.spools.length + ' 卷在库' : '空库');
  }
  if (chip) chip.classList.toggle('is-off', !!state.error);
  if (sync) sync.textContent = '最近同步 ' + now;
}

export function renderAll(silent) {
  chartDefaults();

  if (state.error) {
    $('#sysStatus').textContent = '连接失败';
    $('#sysStatus').classList.add('is-off');
    $('#footStatus').textContent = '数据获取失败：' + state.error;
    $('#statGrid').innerHTML = '';
    $('#amsPanel').innerHTML = emptyBlock('无法获取数据', state.error);
    renderHero();
    return;
  }

  $('#sysStatus').textContent = '已连接';
  $('#sysStatus').classList.remove('is-off');
  $('#footStatus').textContent = '最近同步 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) +
    ' · Spoolman ' + (state.spools.length ? state.spools.length + ' 卷在库' : '空库');

  renderHero();
  safeRender('库存概览', renderStats, '#statGrid');
  safeRender('库存分布', renderOverviewViz, '#ovDonut');
  safeRender('材料分布', renderMaterialChart, '#materialBars');
  safeRender('品牌分布', renderBrandChart, '#brandBars');
  safeRender('颜色分布', renderColors, '#colorGrid');
  safeRender('库存清单', renderStock, '#stockGrid');
  safeRender('消耗统计', function () { renderUsage(silent); }, '#usageList');
  safeRender('设备托盘', function () { renderAmsPanel(state.ams); }, '#amsPanel');
  safeRender('库存预警', renderAlerts, '#alertList');
  safeRender('最近活动', renderActivity, '#activityList');
  safeRender('当前打印', renderPrintLive, '#printCard');

  // 打印历史是独立数据源（spoolman-history 服务），
  // 只在当前就停留在历史页时才跟随自动刷新拉取。
  // 注意：自动刷新保留当前页码，不能把用户翻到的页重置回第 1 页。
  if (parseHash().view === 'history' && parseHash().sub === 'list' && state.hist) {
    loadHistory();
  }

  // 活动流里的「打印任务」条目来自历史服务，5 分钟节流一次
  loadRecentPrints();

  // AMS 内部状态与打印状态异步加载（不影响其它模块）
  // 打印状态需要 AMS 阶段算出的打印机实体前缀，首次必须串行；之后 print 走
  // trayList() 自带的推导逻辑，可独立刷新。
  if (!state.ams) {
    refreshAms().then(function () { return refreshPrint(); });
  } else {
    refreshPrint();
  }
}
