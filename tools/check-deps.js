#!/usr/bin/env node
/* ===========================================================
   模块依赖检查（反向检测「漏 import」）
   —— 建立全局导出符号表，扫描各模块中出现的标识符：
      若某标识符是其它模块导出的符号，而当前模块没有 import 它，则报错。
      这正是 ES Module 化最容易出的错。
   用法：node tools/check-deps.js
   =========================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const JS_DIR = path.join(ROOT, 'src', 'js');

function listJs(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) out.push(...listJs(p));
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

const files = listJs(JS_DIR);
const info = new Map();          // file -> { imports:Set, exports:Set, local:Set, src }
const exportOwners = new Map();  // name -> [file]

for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  const clean = src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""');

  const imports = new Set();
  const importRe = /import\s*\{([^}]*)\}\s*from\s*['"][^'"]*['"]/g;
  let m;
  while ((m = importRe.exec(clean))) {
    m[1].split(',').forEach((n) => {
      const t = n.trim().split(/\s+as\s+/).pop().trim();
      if (t) imports.add(t);
    });
  }

  const exports = new Set();
  const exportRe = /export\s+(?:var|let|const|function|class)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = exportRe.exec(clean))) exports.add(m[1]);

  // 本模块内声明的标识符（含嵌套与函数参数），避免把本地变量误判为漏 import
  const local = new Set();
  const localRe = /(?:^|[^.\w$])(?:var|let|const|function)\s+([A-Za-z_$][\w$]*)/gm;
  while ((m = localRe.exec(clean))) local.add(m[1]);
  const paramRe = /function\s*[A-Za-z_$]*\s*\(([^)]*)\)/g;
  while ((m = paramRe.exec(clean))) {
    m[1].split(',').forEach((p) => {
      const t = p.trim().split(/\s*=\s*/)[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(t)) local.add(t);
    });
  }
  const arrowParamRe = /\(([^)]*)\)\s*=>/g;
  while ((m = arrowParamRe.exec(clean))) {
    m[1].split(',').forEach((p) => {
      const t = p.trim().split(/\s*=\s*/)[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(t)) local.add(t);
    });
  }
  const singleArrowRe = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*=>/g;
  while ((m = singleArrowRe.exec(clean))) local.add(m[1]);
  const catchRe = /catch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g;
  while ((m = catchRe.exec(clean))) local.add(m[1]);
  const objKeyRe = /[{,]\s*([A-Za-z_$][\w$]*)\s*:/g;
  while ((m = objKeyRe.exec(clean))) local.add(m[1]);
  const propShorthandRe = /[{,]\s*([A-Za-z_$][\w$]*)\s*[,}]/g;
  while ((m = propShorthandRe.exec(clean))) local.add(m[1]);

  info.set(file, { imports, exports, local, src: clean });
  exports.forEach((name) => {
    if (!exportOwners.has(name)) exportOwners.set(name, []);
    exportOwners.get(name).push(file);
  });
}

let problems = 0;

for (const [file, d] of info) {
  const missing = new Map();
  const useRe = /(?<![./\w$])([A-Za-z_$][\w$]*)\s*(?=[({.;,[\]=])/g;
  let u;
  while ((u = useRe.exec(d.src))) {
    const name = u[1];
    if (d.imports.has(name) || d.local.has(name)) continue;
    const owners = exportOwners.get(name);
    if (!owners) continue;                 // 不是任何模块的导出 → 可能是全局
    if (owners.includes(file)) continue;   // 本模块自己导出的
    if (!missing.has(name)) {
      missing.set(name, d.src.slice(0, u.index).split('\n').length);
    }
  }
  if (missing.size) {
    problems += missing.size;
    console.log('\n✗ ' + path.relative(ROOT, file));
    for (const [name, line] of missing) {
      console.log('    第 ' + line + ' 行缺少 import：' + name +
        '  ← 定义于 ' + exportOwners.get(name).map((f) => path.basename(f)).join(', '));
    }
  }
}

console.log(problems
  ? '\n发现 ' + problems + ' 处漏 import'
  : '\n✓ 依赖检查通过：无漏 import，无未定义引用');
process.exit(problems ? 1 : 0);
