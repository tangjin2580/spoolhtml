/* ===========================================================
   数值与时间格式化
   =========================================================== */

/** 安全转数字：null / undefined / NaN 一律归零 */
export function num(v) {
  var n = Number(v);
  return isFinite(n) ? n : 0;
}

/** 保留 1 位小数 */
export function r1(v) { return Math.round(num(v) * 10) / 10; }

/** 重量格式化：≥1kg 用 kg，否则用 g */
export function fmtWeight(v) {
  var n = num(v);
  if (n >= 1000) return (n / 1000).toFixed(2).replace(/\.?0+$/, '') + ' kg';
  return (Math.round(n * 10) / 10) + ' g';
}

/** 环比差值：带正负号，无效值返回 null */
export function fmtDelta(d, unit) {
  if (d === null || d === undefined || !isFinite(d)) return null;
  var sign = d > 0 ? '+' : d < 0 ? '−' : '±';
  var abs = Math.abs(d);
  var txt = abs >= 1000 ? (abs / 1000).toFixed(2) + ' kg' : (Math.round(abs * 10) / 10) + ' g';
  if (unit === 'count') txt = String(Math.round(abs));
  return sign + txt;
}

/** 剩余百分比，钳制在 0~100 */
export function pct(rem, init) {
  var i = num(init);
  if (i <= 0) return 0;
  return Math.max(0, Math.min(100, (num(rem) / i) * 100));
}

/** HEX 规范化：补 #、裁掉 8 位透明通道、统一大写；非法值返回空串 */
export function normHex(h) {
  if (!h) return '';
  var s = String(h).trim();
  if (s.charAt(0) !== '#') s = '#' + s;
  if (/^#[0-9a-fA-F]{8}$/.test(s)) s = s.slice(0, 7);
  if (!hex2rgb(s)) return '';
  return s.toUpperCase();
}

/** HEX → RGB 分量；非法值返回 null */
export function hex2rgb(h) {
  if (!h) return null;
  var s = String(h).replace('#', '').trim();
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
}

/** 相对亮度（WCAG 2.1）：用于判断色块上该用深墨还是白墨 */
export function relLum(hex) {
  var c = hex2rgb(hex);
  if (!c) return 0;
  var f = function (v) {
    v = v / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

/**
 * 色块上的墨色方案
 * —— 亮色耗材（白/浅灰）铺满卡片时用深墨，暗色耗材用白墨，
 *    保证卡片上的文字始终读得清。
 */
export function blobInk(hex) {
  var dark = relLum(hex) > 0.36;
  return {
    ink: dark ? '#0F1418' : '#FFFFFF',
    soft: dark ? 'rgba(15, 20, 24, 0.16)' : 'rgba(255, 255, 255, 0.18)'
  };
}

/** 绝对时间：YYYY-MM-DD HH:mm */
export function fmtTime(iso) {
  if (!iso) return '';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/** 距今天数；无法解析返回 null */
export function daysAgo(iso) {
  if (!iso) return null;
  var d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return (Date.now() - d.getTime()) / 86400000;
}

/** 相对时间：几分钟前 / 几小时前 / 几天前 / 几个月前 */
export function relTime(iso) {
  var dd = daysAgo(iso);
  if (dd === null) return '—';
  if (dd < 1 / 24) return Math.max(0, Math.round(dd * 24 * 60)) + ' 分钟前';
  if (dd < 1) return Math.round(dd * 24) + ' 小时前';
  if (dd < 30) return Math.round(dd) + ' 天前';
  return Math.round(dd / 30) + ' 个月前';
}
