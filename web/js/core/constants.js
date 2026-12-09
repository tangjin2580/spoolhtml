/* ===========================================================
   枚举与常量表
   =========================================================== */

/** 材料配色：低饱和度区分，不使用荧光色 */
export const MAT_COLORS = {
  PLA: '#6E9BD4', PETG: '#54CFA5', ABS: '#D9A441',
  ASA: '#D97066', TPU: '#9A8FD4', OTHER: '#858E9D'
};

/** 喷嘴标识（Home Assistant bambu_lab 集成字段值 → 中文） */
export const NOZZLE_CN = { left: '左喷嘴', right: '右喷嘴', track_switch: '自动切换', none: '未连接' };
