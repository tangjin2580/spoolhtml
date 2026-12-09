#!/usr/bin/env node
/* ===========================================================
   导出名校验（用 Node 的 ESM 链接器，最准确）
   —— ESM 在 link 阶段就会校验「导入的符号是否真的被导出」，
      因此即使模块顶层需要 DOM（document 未定义），
      导出名不匹配的错误也会先于任何执行抛出。
   用法：node tools/check-exports.js
   =========================================================== */
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const ENTRY = path.join(ROOT, 'src', 'js', 'main.js');

(async () => {
  try {
    await import(pathToFileURL(ENTRY).href);
    console.log('\n✓ 导出名校验通过：所有 import 符号均存在');
    process.exit(0);
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    if (/does not provide an export named/.test(msg)) {
      console.error('\n✗ 导出名不匹配：\n  ' + msg);
      process.exit(1);
    }
    // DOM 相关错误说明链接阶段已通过（导出名都正确），只是执行需要浏览器
    if (/is not defined|document|window|navigator/.test(msg)) {
      console.log('\n✓ 导出名校验通过：链接阶段无错误');
      console.log('  （执行阶段因缺少 DOM 中断，属预期：' + msg.split('\n')[0] + '）');
      process.exit(0);
    }
    console.error('\n✗ 校验异常：\n  ' + msg);
    process.exit(1);
  }
})();
