/* ===========================================================
   料卷与托盘槽位绑定
   =========================================================== */
import { API } from '../core/api.js';
import { load } from '../core/data.js';

export function bindSpool(trayId, spoolId, sel) {
  if (!spoolId) return;
  var prev = sel.value;
  sel.disabled = true;
  fetch(API.bind, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spool_id: Number(spoolId), active_tray_id: trayId })
  }).then(function (r) {
    if (!r.ok) return r.text().then(function (t) { throw new Error(t); });
    return r.json();
  }).then(function () {
    return load();
  }).catch(function (e) {
    sel.disabled = false;
    sel.value = prev;
    alert('绑定失败：' + (e.message || e));
  });
}
