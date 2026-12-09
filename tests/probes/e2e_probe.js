// CDP 端到端探针：在真实浏览器里点击「补记本次消耗 → 确认写入」
//
// 用法: node e2e_probe.js [url]
// 说明: 写入目标强制指向未绑定的 spool#10（避免污染生产料卷），
//       测试结束后由外部脚本回滚 -N g。
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9327;
const targetUrl = process.argv[2] || 'http://192.168.31.5:8088/';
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

    // 3) 幂等检查：伪造本地标记，弹窗应变为红色警告
    out.step3_idempotent = await evalJs(`(() => {
      const orig = localStorage.getItem.bind(localStorage);
      localStorage.getItem = (k) => String(k).indexOf('spoolman_dash_log:10:') === 0 ? '{"ts":1}' : orig(k);
      const sel = document.getElementById('logSpoolSel');
      sel.dispatchEvent(new Event('change'));
      const h = document.getElementById('logHint');
      const r = { cls: h.className, text: h.textContent.trim().slice(0, 120) };
      localStorage.getItem = orig;
      sel.dispatchEvent(new Event('change'));
      return r;
    })()`);

    // 4) 真实提交写入 12.5g 到 spool#10
    out.step4_submit = await evalJs(`(() => {
      const sel = document.getElementById('logSpoolSel');
      sel.value = 'spool:10';
      sel.dispatchEvent(new Event('change'));
      document.getElementById('logInput').value = '12.5';
      document.getElementById('logSubmit').click();
      return { clicked: true };
    })()`);
    await sleep(2500);

    out.step4_result = await evalJs(`(() => {
      const h = document.getElementById('logHint');
      const btn = document.getElementById('logSubmit');
      return { cls: h.className, text: h.textContent.trim().slice(0, 200), btnText: btn.textContent.trim(), btnDisabled: btn.disabled };
    })()`);

    // 5) 写入后仪表盘应刷新出该料卷的已用量
    out.step5_refresh = await evalJs(`(() => {
      const rows = Array.from(document.querySelectorAll('#stockGrid > *')).map(e => e.textContent.replace(/\\s+/g,' ').trim());
      const hit = rows.filter(t => t.indexOf('R3D PETG 经济型 黑色') >= 0 || t.indexOf('黑色') >= 0);
      return { hit: hit.slice(0, 2) };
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
