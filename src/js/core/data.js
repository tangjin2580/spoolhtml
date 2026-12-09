/* ===========================================================
   数据加载
   —— 用回调订阅「数据已就绪」事件，而不是直接依赖渲染层，
      这样 core 层不会反向依赖视图层，避免模块间形成环。
   =========================================================== */
import { API, fetchJSON } from './api.js';
import { state } from './state.js';
import { computeSnapshot } from '../modules/stats.js';

var loadedListeners = [];

/** 订阅数据加载完成（silent=true 表示后台刷新，不重播动画） */
export function onLoaded(fn) {
  loadedListeners.push(fn);
}

function notifyLoaded(silent) {
  loadedListeners.forEach(function (fn) {
    fn(silent);
  });
}

/** 拉取耗材与托盘清单，写入全局 state */
export function load() {
  return Promise.all([fetchJSON(API.spools), fetchJSON(API.trays)])
    .then(function (res) {
      state.spools = (res[0] && res[0].spools) || [];
      state.trays = res[1] || {};
      state.loading = false;
      state.error = null;
      computeSnapshot();
      notifyLoaded(true);
    })
    .catch(function (e) {
      state.loading = false;
      state.error = e.message || String(e);
      notifyLoaded(true);
    });
}
