/* ===========================================================
   hash 查询参数
   —— 形如 #/inventory/list?focus=4，用于从总览页定位到具体耗材
   =========================================================== */

/** 解析 hash 上的查询参数，返回普通对象；没有参数时返回空对象 */
export function hashQuery() {
  var h = String(window.location.hash || '');
  var i = h.indexOf('?');
  if (i < 0) return {};
  var out = {};
  h.slice(i + 1).split('&').forEach(function (kv) {
    if (!kv) return;
    var p = kv.split('=');
    out[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || '');
  });
  return out;
}
