/* ===========================================================
   库存提醒
   =========================================================== */
import { state } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { num, r1, daysAgo, fmtTime } from '../core/format.js';
import { ICON } from '../core/icons.js';
import { filamentOf, statusOf } from '../core/spools.js';
import { emptyBlock } from '../core/ui.js';

export function renderAlerts() {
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
