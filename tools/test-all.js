#!/usr/bin/env node
/* ===========================================================
   回归探针聚合运行器
   —— 依次执行 tests/probes/ 下所有 *_probe.js，汇总结果
   —— 用法：node tools/test-all.js [baseUrl]
      环境变量：
        BASE     目标地址（默认 http://192.168.31.5:8088）
        PROBES   只跑指定探针，逗号分隔（如 PROBES=ov_probe,theme_probe）
        KEEP     =1 时保留每个探针的 JSON 输出到 /tmp
   =========================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PROBE_DIR = path.join(ROOT, 'tests', 'probes');
const BASE = process.argv[2] || process.env.BASE || 'http://192.168.31.5:8088';

// 探针输出为 JSON 快照，统一存到 /tmp 便于事后回看
const OUT_DIR = process.env.PROBE_OUT || '/tmp';

// 只跑核心回归时排除的辅助脚本（非独立探针）
const SKIP = new Set(['shot_section.js']);

function run(file) {
  return new Promise((resolve) => {
    const out = path.join(OUT_DIR, path.basename(file, '.js') + '.json');
    const child = spawn('node', [file, BASE], { cwd: ROOT });
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; });
    child.stderr.on('data', (d) => { buf += d; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 180000);
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.writeFileSync(out, buf);
      resolve({ file: path.basename(file), code, out, tail: buf });
    });
  });
}

(async () => {
  if (!fs.existsSync(PROBE_DIR)) {
    console.error('探针目录不存在：' + PROBE_DIR);
    process.exit(1);
  }
  let files = fs.readdirSync(PROBE_DIR)
    .filter((f) => f.endsWith('_probe.js') && !SKIP.has(f))
    .sort();

  if (process.env.PROBES) {
    const want = process.env.PROBES.split(',').map((s) => s.trim());
    files = files.filter((f) => want.some((w) => f.startsWith(w)));
  }

  console.log('目标：' + BASE);
  console.log('探针：' + files.length + ' 个\n');

  const results = [];
  for (const f of files) {
    const p = path.join(PROBE_DIR, f);
    process.stdout.write('  … ' + f.padEnd(26));
    const r = await run(p);
    const ok = r.code === 0;
    console.log(ok ? '✅ 通过' : '❌ 失败 (exit ' + r.code + ')');
    results.push(r);
  }

  const failed = results.filter((r) => r.code !== 0);
  console.log('\n' + '─'.repeat(46));
  console.log('通过 ' + (results.length - failed.length) + ' / ' + results.length);
  if (failed.length) {
    console.log('\n失败详情：');
    for (const r of failed) {
      console.log('\n── ' + r.file + ' ──');
      console.log(r.tail.slice(-1200));
    }
    process.exit(1);
  }
  console.log('全部通过');
})();
