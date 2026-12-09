// CDP 回归探针：检查控制台错误 + 仪表盘全模块渲染
//
// 用法: node regress_probe.js [url]
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9325;
const targetUrl = process.argv[2] || 'http://192.168.31.5:8088/';
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpr-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--disable-extensions', '--hide-scrollbars', '--window-size=1920,1080', 'about:blank'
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
    const consoleMsgs = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.method === 'Runtime.consoleAPICalled') {
        consoleMsgs.push({
          level: m.params.type,
          text: (m.params.args || []).map(a => a.value ?? a.description ?? '').join(' ').slice(0, 300)
        });
      }
      if (m.method === 'Runtime.exceptionThrown') {
        consoleMsgs.push({
          level: 'exception',
          text: (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').slice(0, 300)
        });
      }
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
      if (r.exceptionDetails) return { __error: r.exceptionDetails.text };
      return r.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Log.enable').catch(() => {});

    await send('Page.navigate', { url: targetUrl });
    await sleep(7000);

    const report = await evalJs(`(() => {
      const q = s => document.querySelector(s);
      const cards = (s) => Array.from(document.querySelectorAll(s));
      const sec = (id) => {
        const e = document.getElementById(id);
        if (!e) return { missing: true };
        return { chars: e.textContent.trim().length, hidden: e.hidden === true };
      };
      return {
        title: document.title,
        sysStatus: (q('#sysStatus')||{}).textContent,
        footStatus: (q('#footStatus')||{}).textContent,
        statCards: cards('#statGrid .ov-card, #statGrid > div').length,
        trayCards: cards('#amsPanel .tray').length,
        amsGroups: cards('#amsPanel .ams-group').length,
        boundTrays: cards('#amsPanel .tray.is-bound').length,
        feedingFlags: cards('#amsPanel .tray-flag.is-feeding').length,
        materialBars: cards('#materialBars > *').length,
        brandBars: cards('#brandBars > *').length,
        colorChips: cards('#colorGrid > *').length,
        usageRows: cards('#usageList > *').length,
        alertRows: cards('#alertList > *').length,
        activityRows: cards('#activityList > *').length,
        canvases: cards('canvas').length,
        chartEmpty: cards('.chart-empty').length,
        sections: {
          printLive: sec('printLive'),
          trays: sec('amsPanel'),
          alerts: sec('alertList'),
          activity: sec('activityList')
        },
        spoolmanLink: (q('#spoolmanLink')||{}).getAttribute ? q('#spoolmanLink').getAttribute('href') : null,
        legacyLink: q('.nav-legacy') ? q('.nav-legacy').getAttribute('href') : null,
        modalHidden: (q('#logModal')||{}).hidden,
        scanHidden: (q('#scanModal')||{}).hidden
      };
    })()`);

    console.log(JSON.stringify({ report, console: consoleMsgs }, null, 2));
    try { ws.close(); } catch (e) {}
  } finally {
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch (e) { try { chrome.kill('SIGKILL'); } catch (e2) {} }
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {}
  }
})().catch(e => { console.error('探针失败:', e.message); process.exit(1); });
