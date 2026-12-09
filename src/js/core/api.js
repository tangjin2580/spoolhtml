/* ===========================================================
   后端接口地址与 JSON 请求
   =========================================================== */
export var API = {
  spools: '/spools',
  trays: '/trays',
  bind: '/spools/tray',
  barcode: '/spools/barcode?barcode=',
  // Home Assistant 实体状态（经网关代理，token 保留在服务端）
  haState: '/ha-api/state/',
  // 耗材已用重量增量写入（经网关窄路径反代到 Spoolman 的 use 接口）
  use: '/spool-use/',
  // 打印历史（spoolman-history 服务，经网关反代）
  histPrints: '/history/api/prints',
  histStats: '/history/api/stats'
};

export function fetchJSON(url) {
  return fetch(url, { headers: { Accept: 'application/json' } }).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status + ' @ ' + url);
    return r.json();
  });
}
