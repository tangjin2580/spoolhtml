/* ===========================================================
   全局共享状态
   =========================================================== */
export var state = {
  spools: [],
  trays: [],
  range: 7,
  brand: null,
  snap: null,      // 上一次快照（用于真实环比）
  loading: true,
  error: null,
  ams: null,       // AMS 内部状态（托盘占用）
  print: null,     // 当前打印状态（Home Assistant）
  hist: null,      // 打印历史数据
  charts: {},
  openTrays: {}   // 已展开「更多信息」的槽位 id（30 秒轮询重渲染后保持展开）
};
