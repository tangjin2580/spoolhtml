// CDP 端到端探针：在真实浏览器里点击「补记本次消耗 → 确认写入」
//
// 用法: node e2e_probe.js [url]
//
// ⚠️ 写保护（重要）
//   本探针会点击「确认写入」，默认会把增量真的写进目标 Spoolman。
//   Spoolman 的 use 接口是「增量累加」，且每次写入都会刷新 last_used，
//   即使把重量回滚，时间戳也回不去 —— 生产料卷会被永久污染。
//   因此默认对 fetch 做了拦截，只验证前端流程，不发真实请求。
//   真正需要打通后端写入时，用环境变量显式开启：
//     REAL_WRITE=1 node tests/probes/e2e_probe.js <url>
//   开启后写入目标固定为 spool#10，且必须由外部脚本回滚
//   （tests/e2e/rollback_e2e.py），并手动 PATCH 还原 first_used/last_used。
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9327;
const targetUrl = process.argv[2] || 'http://192.168.31.5:8088/';
// 只有显式设 REAL_WRITE=1 才允许真的写库；默认拦截
const REAL_WRITE = process.env.REAL_WRITE === '1';
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpe-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--disable-extensions', '--hide-scrollbars', '--window-size=1440,900', 'about:blank'
  ], { stdio: 'ignore', detached: true });

  try {
    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        target = list.find(t => t.type === 'page');
      } catch (e) { /* 等端口 */ }
      if (!target) await sleep(200);
    }
    if (!target) throw new Error('Chrome 调试端口未就绪');

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    };
    await new Promise(r => { ws.onopen = r; });

    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
    const evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) return { __error: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '') };
      return r.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: targetUrl });
    await sleep(7000);

    const out = {};

    // 0) 写保护：默认拦截 /spool-use/ 的请求，不打生产库。
    //    拦截后返回与 Spoolman 一致的 JSON，前端走完整成功分支，
    //    从而在不产生任何真实写入的前提下验证 UI 与写入链路。
    out.writeGuard = await evalJs(`(() => {
      if (${REAL_WRITE ? 'true' : 'false'}) {
        window.__spoolUseCalls = [];
        return { mode: 'REAL_WRITE（会真的写库，请记得回滚）' };
      }
      window.__spoolUseCalls = [];
      const origFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.indexOf('/spool-use/') >= 0) {
          window.__spoolUseCalls.push({ url: url, method: (init && init.method) || 'GET', body: (init && init.body) || null });
          // 伪造一次成功响应，字段与 Spoolman use 接口返回保持一致
          return Promise.resolve(new Response(JSON.stringify({
            id: 10, used_weight: 12.5, remaining_weight: 987.5, remaining_length: 0
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return origFetch(input, init);
      };
      return { mode: '拦截（不产生真实写入）' };
    })()`);

    // 1) 打开补记弹窗
    out.step1_open = await evalJs(`(() => {
      const btn = document.getElementById('btnLogUse');
      if (!btn) return { error: '无补记按钮' };
      btn.click();
      const sel = document.getElementById('logSpoolSel');
      const g = id => (document.getElementById(id)||{}).textContent;
      return {
        visible: !document.getElementById('logModal').hidden,
        options: Array.from(sel.options).map(o => o.value + ' | ' + o.textContent.trim()),
        before: (g('logBefore')||'').trim(),
        total: (g('logTotal')||'').trim(),
        suggest: (g('logSuggest')||'').trim(),
        input: document.getElementById('logInput').value
      };
    })()`);

    // 2) 把目标改为 spool:10（未绑定的测试料卷），并填入 12.5
    out.step2_retarget = await evalJs(`(() => {
      const sel = document.getElementById('logSpoolSel');
      // 手动加入一个测试用 option
      const o = document.createElement('option');
      o.value = 'spool:10'; o.textContent = 'TEST spool#10';
      sel.appendChild(o);
      sel.value = 'spool:10';
      sel.dispatchEvent(new Event('change'));
      const input = document.getElementById('logInput');
      input.value = '12.5';
      const g = id => (document.getElementById(id)||{}).textContent;
      return {
        before: (g('logBefore')||'').trim(),
        total: (g('logTotal')||'').trim(),
        suggest: (g('logSuggest')||'').trim(),
        input: input.value,
        hint: (g('logHint')||'').trim().slice(0, 120)
      };
    })()`);

    // 3) 幂等检查：伪造本地标记，弹窗应变为红色警告且按钮锁死
    out.step3_idempotent = await evalJs(`(() => {
      const orig = localStorage.getItem.bind(localStorage);
      localStorage.getItem = (k) => String(k).indexOf('spoolman_dash_log:10:') === 0
        ? '{"ts":1,"amount":12.5}' : orig(k);
      const sel = document.getElementById('logSpoolSel');
      sel.dispatchEvent(new Event('change'));
      const h = document.getElementById('logHint');
      const b = document.getElementById('logSubmit');
      const r = { cls: h.className, text: h.textContent.trim().slice(0, 160),
                  btnDisabled: b.disabled, btnText: b.textContent.trim() };
      localStorage.getItem = orig;
      sel.dispatchEvent(new Event('change'));
      return r;
    })()`);

    // 4) 连点防线：快速连点 3 次，应只发出 1 次请求
    //    这是针对「8 秒连点 5 次扣光整卷」事故的回归断言
    out.step4_submit = await evalJs(`(() => {
      const sel = document.getElementById('logSpoolSel');
      sel.value = 'spool:10';
      sel.dispatchEvent(new Event('change'));
      document.getElementById('logInput').value = '12.5';
      const btn = document.getElementById('logSubmit');
      btn.click(); btn.click(); btn.click();   // 同一同步块内连点
      return { clicked: 3, disabledAfter: btn.disabled };
    })()`);
    await sleep(2500);

    // 4b) 拦截模式下取出被拦截的请求，校验 URL / method / body
    //     关键断言：连点 3 次只能有 1 条请求
    out.step4_request = await evalJs(`(() => {
      const calls = window.__spoolUseCalls || [];
      const c = calls[calls.length - 1];
      if (!c) return { captured: false, calls: calls.length, dedupOK: calls.length === 1 };
      let body = null;
      try { body = JSON.parse(c.body); } catch (e) { body = c.body; }
      return { captured: true, url: c.url, method: c.method, body: body,
               count: calls.length, dedupOK: calls.length === 1 };
    })()`);

    out.step4_result = await evalJs(`(() => {
      const h = document.getElementById('logHint');
      const btn = document.getElementById('logSubmit');
      return { cls: h.className, text: h.textContent.trim().slice(0, 200),
               btnText: btn.textContent.trim(), btnDisabled: btn.disabled,
               lockedAfterWrite: btn.disabled };
    })()`);

    // 5) 写入后仪表盘应刷新出该料卷的已用量
    //    拦截模式下数据不会变化，只做结构检查，不做数值断言
    out.step5_refresh = await evalJs(`(() => {
      const rows = Array.from(document.querySelectorAll('#stockGrid > *')).map(e => e.textContent.replace(/\\s+/g,' ').trim());
      const hit = rows.filter(t => t.indexOf('R3D PETG 经济型 黑色') >= 0 || t.indexOf('黑色') >= 0);
      return { hit: hit.slice(0, 2), rowCount: rows.length };
    })()`);

    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('/tmp/e2e-after-submit.png', Buffer.from(shot.data, 'base64'));

    console.log(JSON.stringify(out, null, 2));
    try { ws.close(); } catch (e) {}
  } finally {
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch (e) { try { chrome.kill('SIGKILL'); } catch (e2) {} }
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {}
  }
})().catch(e => { console.error('探针失败:', e.message); process.exit(1); });
