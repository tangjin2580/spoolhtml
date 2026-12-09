#!/usr/bin/env node
/* ===========================================================
   构建：src/ → web/
   —— web/ 是部署产物目录，结构与 NAS 上的 /vol1/1000/Dockers/spoolman-updater/web/ 一致
   用法：node tools/build.js
   =========================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'web');

function rmrf(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

function copyDir(from, to) {
  if (!fs.existsSync(from)) return 0;
  fs.mkdirSync(to, { recursive: true });
  let n = 0;
  for (const name of fs.readdirSync(from)) {
    const a = path.join(from, name);
    const b = path.join(to, name);
    if (fs.statSync(a).isDirectory()) n += copyDir(a, b);
    else { fs.copyFileSync(a, b); n++; }
  }
  return n;
}

fs.mkdirSync(OUT, { recursive: true });

// 清掉上一次的产物目录（只清这两个，web/ 下的 app/ vendor/ 等原生资源不动）
rmrf(path.join(OUT, 'css'));
rmrf(path.join(OUT, 'js'));

// 入口页
fs.copyFileSync(path.join(SRC, 'index.html'), path.join(OUT, 'index.html'));

// 样式与脚本
const nCss = copyDir(path.join(SRC, 'css'), path.join(OUT, 'css'));
const nJs = copyDir(path.join(SRC, 'js'), path.join(OUT, 'js'));

// 字体等静态资源（放在 assets/ 整体挂载目录，避免改 compose）
const nAssets = copyDir(path.join(ROOT, 'assets'), path.join(OUT, 'assets'));

console.log('构建完成 → web/');
console.log('  index.html');
console.log('  css/  ' + nCss + ' 个文件');
console.log('  js/   ' + nJs + ' 个文件');
console.log('  assets/ ' + nAssets + ' 个文件');
