/* ===========================================================
   物资消耗：柱状图与消耗记录
   =========================================================== */
import { state } from '../core/state.js';
import { $, esc } from '../core/dom.js';
import { num, r1, fmtWeight, daysAgo, relTime } from '../core/format.js';
import { MAT_COLORS } from '../core/constants.js';
import { ICON } from '../core/icons.js';
import { filamentOf, matKey } from '../core/spools.js';
import { emptyBlock } from '../core/ui.js';
import { killChart, cssVar } from './charts.js';

export function inRange(sp) {
  if (!state.range) return true;
  var d = daysAgo(sp.last_used || sp.first_used || sp.registered);
  return d !== null && d <= state.range;
}

export function renderUsage(silent) {
  var list = state.spools.filter(inRange).sort(function (a, b) {
    return num(b.used_weight) - num(a.used_weight);
  });

  var el = $('#chartUsage');
  // 注意：此处不再无条件销毁图表，改为原地更新。
  // 否则 30 秒自动刷新会反复重建图表，导致柱子每次都从零重新生长（视觉噪音）。

  var usedTotal = list.reduce(function (a, s) { return a + num(s.used_weight); }, 0);

  if (!list.length || usedTotal <= 0) {
    killChart('usage');
    el.style.display = 'none';
    var ph = $('#usageEmpty');
    if (ph) {
      ph.style.display = 'flex';
      ph.innerHTML = ICON.empty + '<span>该时间范围内暂无消耗数据</span>' +
        '<small>Spoolman 仅在料卷实际被打印使用后才写入消耗量</small>';
    }
    $('#usageFoot').innerHTML = '统计口径：Spoolman 记录的料卷累计已用重量，不含尚未开始使用的料卷。' +
      '<br>时间范围按料卷最后使用时间筛选；Spoolman 不提供逐日消耗流水。';
  } else {
    var ph2 = $('#usageEmpty');
    if (ph2) ph2.style.display = 'none';
    el.style.display = '';
    var labels = list.map(function (s) {
      var f = filamentOf(s);
      return f.vendor + ' ' + f.name;
    });
    var values = list.map(function (s) { return r1(s.used_weight); });
    var colors = list.map(function (s) { return MAT_COLORS[matKey(filamentOf(s).material)]; });

    if (state.charts.usage) {
      // 原地静默更新：自动刷新时不重播增长动画
      var uc = state.charts.usage;
      uc.data.labels = labels;
      uc.data.datasets[0].data = values;
      uc.data.datasets[0].backgroundColor = colors;
      uc.update(silent ? 'none' : undefined);
    } else if (el.offsetParent !== null) {
      // 容器不可见（视图未激活）时不建图：此时 canvas 宽高为 0，
      // 建出来的图是空的。等切到消耗页时由 syncViewLayout 补建。
      state.charts.usage = new Chart(el, {
        type: 'bar',
        data: {
          labels: labels,
          datasets: [{
            label: '已用重量 g',
            data: values,
            backgroundColor: colors,
            borderRadius: 3,
            borderSkipped: false,
            barThickness: 14
          }]
        },
        options: {
          indexAxis: 'y',
          scales: {
            x: { beginAtZero: true, grid: { color: cssVar('--chart-grid') }, border: { display: false }, ticks: { color: cssVar('--chart-tick') } },
            y: { ticks: { color: cssVar('--chart-tick') }, grid: { display: false }, border: { display: false } }
          },
          plugins: { legend: { display: false } }
        }
      });
    }

    var byMat = {};
    var byBrand = {};
    list.forEach(function (s) {
      var f = filamentOf(s);
      byMat[f.material] = (byMat[f.material] || 0) + num(s.used_weight);
      byBrand[f.vendor] = (byBrand[f.vendor] || 0) + num(s.used_weight);
    });
    var matTxt = Object.keys(byMat).sort(function (a, b) { return byMat[b] - byMat[a]; })
      .map(function (m) { return m + ' ' + fmtWeight(byMat[m]); }).join('　');
    var brandTxt = Object.keys(byBrand).sort(function (a, b) { return byBrand[b] - byBrand[a]; })
      .map(function (b) { return b + ' ' + fmtWeight(byBrand[b]); }).join('　');
    var rangeTxt = state.range ? '近 ' + state.range + ' 天' : '全部时间';
    $('#usageFoot').innerHTML = '按材料：' + esc(matTxt) + '<br>按品牌：' + esc(brandTxt) +
      '<br>口径：' + esc(rangeTxt) + '内最后使用过的料卷，累计已用重量；Spoolman 不提供逐日消耗流水。';
  }

  var box = $('#usageList');
  if (!list.length) {
    box.innerHTML = emptyBlock('暂无消耗记录', 'Spoolman 记录每次使用后才会产生消耗数据');
    return;
  }
  var MAXU = 8;
  var shownU = list.slice(0, MAXU);
  var moreU = list.length - shownU;
  box.innerHTML = shownU.map(function (s) {
    var f = filamentOf(s);
    var total = num(s.initial_weight) || num(f.weight);
    var p = total ? (num(s.used_weight) / total * 100) : 0;
    var used = num(s.used_weight);
    var tail = used > 0
      ? '<span class="usage-val num">' + fmtWeight(used) + '<small>' + p.toFixed(1) + '% 已用</small></span>'
      : '<span class="usage-val is-void">未使用<small>无消耗记录</small></span>';
    return '<div class="usage-item">' +
      '<span class="usage-dot" style="background:' + esc(f.color || '#888') + '"></span>' +
      '<span><span class="usage-name">' + esc(f.vendor + ' ' + f.name) + '</span>' +
      '<span class="usage-meta">' + esc(f.material) + ' · ' + (s.last_used ? '最后使用 ' + esc(relTime(s.last_used)) : '尚未使用') + '</span></span>' +
      tail +
      '</div>';
  }).join('') + (moreU > 0 ? '<div class="list-more">另有 ' + moreU + ' 卷未显示</div>' : '');
}
