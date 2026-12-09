/* ===========================================================
   页脚色板：点击复制色值
   =========================================================== */
import { $, $$ } from '../core/dom.js';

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

// 页脚色板：10 个色块由 <template> 克隆生成。
// 色值属于数据而非结构，不在 HTML 里重复 10 段相同标签。
var PALETTE_COLORS = [
  '#e11d48', '#f472b6', '#fb923c', '#facc15', '#84cc16',
  '#10b981', '#0ea5e9', '#3b82f6', '#8b5cf6', '#a78bfa'
];

export function initPalette() {
  var host = $('#palItems');
  var tpl = $('#tplPaletteItem');
  if (!host || !tpl) return;

  host.textContent = '';
  PALETTE_COLORS.forEach(function (color) {
    var btn = tpl.content.firstElementChild.cloneNode(true);
    btn.setAttribute('data-color', color);
    btn.setAttribute('aria-label', '复制颜色 ' + color);
    btn.style.setProperty('--color', color);
    host.appendChild(btn);
  });

  $$('.pal-item', host).forEach(function (b) {
    b.onclick = function () {
      var c = b.getAttribute('data-color');
      if (c) copyText(c);
    };
  });
}
