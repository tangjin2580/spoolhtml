/* ===========================================================
   应用入口
   —— 负责装配：绑定事件、启动数据轮询、注册渲染订阅
   =========================================================== */
import { $, $$ } from './core/dom.js';
import { state } from './core/state.js';
import { load, onLoaded } from './core/data.js';
import { renderAll } from './render.js';
import { initNav } from './router.js';
import { initHistory } from './modules/history.js';
import { initPalette } from './modules/palette.js';
import { initTheme, onThemeChange } from './modules/theme.js';
import { applyChartTheme } from './modules/charts.js';
import { openScan, closeScan, startScan } from './modules/scan.js';
import { closeLogModal, syncLogFields, submitLogUse } from './modules/log-usage.js';
import { renderUsage } from './modules/consumption.js';
import { applyTrayColumns } from './modules/trays.js';

/** 数据就绪后统一渲染 */
onLoaded(renderAll);

function init() {
  // 顶栏：扫码入口
  $('#camBtn').onclick = openScan;

  // 原生页地址：跟随当前访问的主机名，固定 7912 端口。
  // Spoolman 只提供 HTTP，不支持 HTTPS，因此这里写死 http:// 而不是协议相对 URL；
  // 顶层跳转（新标签页）不受浏览器混合内容拦截影响。
  var spLink = $('#spoolmanLink');
  if (spLink) spLink.href = 'http://' + window.location.hostname + ':7912/';

  // 扫码弹窗
  $$('#scanModal [data-close]').forEach(function (el) { el.onclick = closeScan; });
  $('#scanStart').onclick = startScan;

  // 补记弹窗
  $$('#logModal [data-close]').forEach(function (el) { el.onclick = closeLogModal; });
  $('#logSubmit').onclick = submitLogUse;
  $('#logSpoolSel').onchange = syncLogFields;

  // 消耗页时间范围切换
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
  initTheme();

  // 换肤后图表要跟着重画（坐标轴与提示框颜色都来自主题变量）
  onThemeChange(function () { applyChartTheme(); });

  // 首次加载 + 30 秒轮询（页面不可见时跳过）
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
