/* ===========================================================
   扫码绑定耗材
   =========================================================== */
import { API, fetchJSON } from '../core/api.js';
import { $, esc } from '../core/dom.js';
import { trayList, filamentOf, classifyTray } from '../core/spools.js';
import { load } from '../core/data.js';

var scanTimer = null;
export function openScan() {
  var modal = $('#scanModal');
  modal.hidden = false;
  var sel = $('#scanTarget');
  sel.innerHTML = trayList().map(function (t) {
    return '<option value="' + esc(t.id) + '">' + esc(t.meta.label) + '</option>';
  }).join('');
  $('#scanResult').textContent = '';
}
export function closeScan() {
  stopScan();
  $('#scanModal').hidden = true;
}
function stopScan() {
  if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
  var v = $('#scanVideo');
  if (v && v.srcObject) { v.srcObject.getTracks().forEach(function (t) { t.stop(); }); v.srcObject = null; }
}
export function startScan() {
  var res = $('#scanResult');
  if (!('BarcodeDetector' in window)) {
    res.className = 'scan-result err';
    res.textContent = '当前浏览器不支持 BarcodeDetector，请使用 Chrome / Edge；也可在经典页使用扫码功能。';
    return;
  }
  navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function (stream) {
    var v = $('#scanVideo');
    v.srcObject = stream;
    v.play();
    var det = new BarcodeDetector({ formats: ['qr_code', 'code_128', 'ean_13', 'data_matrix'] });
    scanTimer = setInterval(function () {
      det.detect(v).then(function (codes) {
        if (!codes.length) return;
        var code = codes[0].rawValue;
        stopScan();
        lookupBarcode(code);
      }).catch(function () {});
    }, 600);
  }).catch(function (e) {
    res.className = 'scan-result err';
    res.textContent = '无法访问摄像头：' + (e.message || e);
  });
}
function lookupBarcode(code) {
  var res = $('#scanResult');
  res.className = 'scan-result';
  res.textContent = '正在查询条码 ' + code + ' …';
  fetchJSON(API.barcode + encodeURIComponent(code)).then(function (d) {
    var spools = (d && d.spools) || [];
    if (!spools.length) {
      res.className = 'scan-result err';
      res.textContent = 'Spoolman 中没有找到条码为 ' + code + ' 的料卷。';
      return;
    }
    var sp = spools[0];
    var f = filamentOf(sp);
    var target = $('#scanTarget').value;
    res.className = 'scan-result ok';
    res.textContent = '识别到 ' + f.vendor + ' ' + f.name + '（' + f.material + '），正在绑定…';
    fetch(API.bind, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spool_id: Number(sp.id), active_tray_id: target })
    }).then(function (r) {
      if (!r.ok) throw new Error('绑定失败 HTTP ' + r.status);
      res.textContent = '已绑定到 ' + classifyTray(target).label + '。';
      return load();
    }).catch(function (e) {
      res.className = 'scan-result err';
      res.textContent = '绑定失败：' + (e.message || e);
    });
  }).catch(function (e) {
    res.className = 'scan-result err';
    res.textContent = '查询失败：' + (e.message || e);
  });
}
