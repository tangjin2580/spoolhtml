#!/usr/bin/env node
/* ===========================================================
   循环依赖检测
   —— 对 src/js 下的 ES Module 依赖图做 DFS，报告环
   用法：node tools/check-cycles.js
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

const graph = new Map();
for (const file of listJs(JS_DIR)) {
  const src = fs.readFileSync(file, 'utf8');
  const deps = [];
  const re = /from\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(src))) {
    const target = path.resolve(path.dirname(file), m[1]);
    if (fs.existsSync(target)) deps.push(target);
  }
  graph.set(path.resolve(file), deps);
}

const stack = [];
const seen = new Set();
const onStack = new Set();
let cycles = 0;

function dfs(node) {
  seen.add(node);
  onStack.add(node);
  stack.push(node);
  for (const dep of graph.get(node) || []) {
    if (onStack.has(dep)) {
      cycles++;
      const chain = stack.slice(stack.indexOf(dep)).concat([dep])
        .map((f) => path.relative(JS_DIR, f));
      console.log('环: ' + chain.join(' → '));
    } else if (!seen.has(dep)) {
      dfs(dep);
    }
  }
  stack.pop();
  onStack.delete(node);
}

for (const node of graph.keys()) {
  if (!seen.has(node)) dfs(node);
}

console.log(cycles
  ? '\n发现 ' + cycles + ' 处循环依赖'
  : '\n✓ 无循环依赖：依赖图是有向无环的');
process.exit(cycles ? 1 : 0);
