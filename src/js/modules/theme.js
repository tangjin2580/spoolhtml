/* ===========================================================
   主题切换：参考 CodePen「Variable Themes」ryanparag/qBJOQWZ
   —— 四套主题：深夜 / 日落 / 晨曦 / 昼白
   —— 顶栏按钮：三条横杠 + 圆点交错（Uiverse nasty-moose 改造版）
   —— 弹出面板顶部有「当前主题」指示条，切换时图标列滑动到位
   —— 主题写进 <html data-theme>，CSS 令牌层负责换肤，JS 只管状态
   =========================================================== */
import { $, $$ } from '../core/dom.js';

var KEY = 'spoolman_dash_theme';
var ROW = 27;   // 图标列每行高度（与 13-theme.css 保持一致）

/* Material 图标（24×24），沿用 Pen 的四个主题图形 */
var ICON = {
  dark: '<path d="M10 2c-1.82 0-3.53.5-5 1.35C7.99 5.08 10 8.3 10 12s-2.01 6.92-5 8.65C6.47 21.5 8.18 22 10 22c5.52 0 10-4.48 10-10S15.52 2 10 2z"/>',
  sunset: '<path d="M20 8.69V4h-4.69L12 .69 8.69 4H4v4.69L.69 12 4 15.31V20h4.69L12 23.31 15.31 20H20v-4.69L23.31 12 20 8.69zM12 18c-.89 0-1.74-.2-2.5-.55C11.56 16.5 13 14.42 13 12s-1.44-4.5-3.5-5.45C10.26 6.2 11.11 6 12 6c3.31 0 6 2.69 6 6s-2.69 6-6 6z"/>',
  sunrise: '<path d="M20 15.31 23.31 12 20 8.69V4h-4.69L12 .69 8.69 4H4v4.69L.69 12 4 15.31V20h4.69L12 23.31 15.31 20H20v-4.69zM12 18V6c3.31 0 6 2.69 6 6s-2.69 6-6 6z"/>',
  light: '<path d="M20 8.69V4h-4.69L12 .69 8.69 4H4v4.69L.69 12 4 15.31V20h4.69L12 23.31 15.31 20H20v-4.69L23.31 12 20 8.69zM12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6 6 2.69 6 6-2.69 6-6 6zm0-10c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4z"/>'
};

/* 四套主题：默认「昼白」现代浅色，深色三套按需切换。
   色板预览同步换成新的品牌暖橙。 */
export var THEMES = [
  { id: 'light', name: '昼白', desc: '现代浅色 · 默认', sw: ['#F1F3F7', '#FFFFFF', '#C2551B'] },
  { id: 'dark', name: '深夜', desc: '深色专注', sw: ['#0E1116', '#161B23', '#F08A4B'] },
  { id: 'sunset', name: '日落', desc: '暖调深色', sw: ['#161A17', '#212723', '#E08B52'] },
  { id: 'sunrise', name: '晨曦', desc: '浅暖色', sw: ['#F2E7E0', '#FBF4EF', '#B4511C'] }
];

var subs = [];
var committed = 'light';   // 已确认生效的主题；预览态不覆盖它

function indexOf(id) {
  for (var i = 0; i < THEMES.length; i++) if (THEMES[i].id === id) return i;
  return -1;
}

/** 当前主题（data-theme 为准，非法值回落到默认的昼白） */
export function currentTheme() {
  var t = document.documentElement.getAttribute('data-theme');
  return indexOf(t) >= 0 ? t : 'light';
}

function stored() {
  try { return localStorage.getItem(KEY); } catch (e) { return null; }
}

/** 图标列滑动到指定主题 */
function moveIcon(id) {
  var col = $('#themeCol');
  if (col) col.style.transform = 'translateY(' + (-indexOf(id) * ROW) + 'px)';
}

/** 面板顶部「当前主题」指示条：图标滑动 + 名称文案 */
function syncNow(id) {
  var th = THEMES[indexOf(id)];
  if (!th) return;
  var name = $('#themeNowName');
  var desc = $('#themeNowDesc');
  if (name) name.textContent = th.name;
  if (desc) desc.textContent = th.desc;
}

/** 面板当前项标记 */
function syncMenu(id) {
  $$('#themeMenu .theme-item').forEach(function (el) {
    var on = el.getAttribute('data-theme') === id;
    el.classList.toggle('is-on', on);
    el.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  var btn = $('#themeBtn');
  if (btn) {
    var th = THEMES[indexOf(id)];
    btn.setAttribute('title', '主题：' + th.name);
    btn.setAttribute('aria-label', '切换主题，当前 ' + th.name);
  }
  syncNow(id);
}

/** 订阅主题变化（图表等需要重绘的场景用） */
export function onThemeChange(fn) { subs.push(fn); }

/** 应用主题：改属性 + 落盘 + 通知订阅者 */
export function applyTheme(id) {
  if (indexOf(id) < 0) return;
  document.documentElement.setAttribute('data-theme', id);
  committed = id;
  try { localStorage.setItem(KEY, id); } catch (e) { /* 隐私模式忽略 */ }
  moveIcon(id);
  syncMenu(id);
  subs.forEach(function (fn) {
    try { fn(id); } catch (e) { /* 单个订阅者出错不影响换肤 */ }
  });
}

/** 悬停预览：不落盘、不通知，移开即还原 */
function preview(id) {
  document.documentElement.setAttribute('data-theme', id);
  moveIcon(id);
  syncNow(id);
}

function closeMenu() {
  var menu = $('#themeMenu');
  var btn = $('#themeBtn');
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

export function initTheme() {
  var menu = $('#themeMenu');
  var btn = $('#themeBtn');
  if (!menu || !btn) return;

  // 面板：顶部「当前主题」指示条 + 下方主题列表
  menu.innerHTML =
    '<div class="theme-now">' +
      '<span class="theme-now__win"><span class="theme-now__col" id="themeCol"></span></span>' +
      '<span class="theme-now__txt"><b id="themeNowName"></b><small id="themeNowDesc"></small></span>' +
    '</div>' +
    THEMES.map(function (t) {
      return '<button type="button" class="theme-item" role="menuitemradio" data-theme="' + t.id + '" aria-checked="false">' +
        '<span class="theme-item__icon"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' + ICON[t.id] + '</svg></span>' +
        '<span class="theme-item__text"><b>' + t.name + '</b><small>' + t.desc + '</small></span>' +
        '<span class="theme-item__sw">' +
          t.sw.map(function (c) { return '<i style="background:' + c + '"></i>'; }).join('') +
        '</span>' +
        '<span class="theme-item__check" aria-hidden="true">✓</span>' +
        '</button>';
    }).join('');

  // 图标列：四枚图标纵向排开（切到哪套主题就滑到哪个）
  var col = $('#themeCol');
  if (col) {
    col.innerHTML = THEMES.map(function (t) {
      return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' + ICON[t.id] + '</svg>';
    }).join('');
  }

  // 按钮：展开 / 收起面板
  btn.onclick = function (e) {
    e.stopPropagation();
    var open = menu.hidden;
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  // 面板项：悬停即时预览，点击生效并收起
  $$('#themeMenu .theme-item').forEach(function (el) {
    var id = el.getAttribute('data-theme');
    el.onmouseenter = function () { preview(id); };
    el.onmouseleave = function () { preview(committed); };
    el.onclick = function () {
      applyTheme(id);
      closeMenu();
    };
  });

  // 点击别处 / Esc 收起
  document.addEventListener('click', function () { closeMenu(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeMenu();
  });

  // 初始主题：head 内联脚本已先行应用，这里只同步界面状态
  var init = currentTheme();
  committed = init;
  moveIcon(init);
  syncMenu(init);
}
