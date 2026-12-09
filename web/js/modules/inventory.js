/* ===========================================================
   库存管理：耗材清单与颜色墙
   =========================================================== */
import { state } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { num, r1, fmtWeight, pct } from '../core/format.js';
import { filamentOf, statusOf, boundTrayOf, classifyTray } from '../core/spools.js';
import { hashQuery } from '../core/hash.js';
import { emptyBlock } from '../core/ui.js';

export function renderColors() {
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

/* 库存管理：全部在库料卷的清单表 */
export function renderStock() {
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

  // 从总览页跳转过来时高亮定位到指定耗材（#/inventory/list?focus=4）
  var focus = hashQuery().focus;

  box.innerHTML = list.map(function (s) {
    var f = filamentOf(s);
    var hex = f.color || '#666';
    var total = num(s.initial_weight) || num(f.weight);
    var p = pct(s.remaining_weight, total);
    var st = statusOf(s);
    var bt = boundTrayOf(s);
    var where = bt ? classifyTray(bt).label : '未上架';
    var on = focus && String(focus) === String(s.id);
    return '<div class="stock-cell' + (on ? ' is-focus' : '') + '" data-id="' + s.id + '">' +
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

  if (focus) {
    var hit = box.querySelector('.stock-cell.is-focus');
    if (hit) {
      hit.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // 3 秒后撤掉高亮，避免长期残留
      setTimeout(function () { hit.classList.remove('is-focus'); }, 3000);
    }
  }
}
