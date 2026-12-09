// CDP 路由探针：验证多级页面切换、二级子标签、图表渲染、打印徽标
//
// 用法: node route_probe.js [url]
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9329;
const targetUrl = process.argv[2] || 'http://192.168.31.5:8088/';
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdprt-'));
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
    const consoleMsgs = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.method === 'Runtime.consoleAPICalled') {
        consoleMsgs.push({ level: m.params.type, text: (m.params.args || []).map(a => a.value ?? a.description ?? '').join(' ').slice(0, 200) });
      }
      if (m.method === 'Runtime.exceptionThrown') {
        consoleMsgs.push({ level: 'exception', text: (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').slice(0, 200) });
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
    await send('Page.navigate', { url: targetUrl });
    await sleep(6000);

    const snap = `(() => {
      const views = {};
      document.querySelectorAll('.view').forEach(v => {
        views[v.getAttribute('data-view')] = v.hidden ? 'hidden' : 'visible';
      });
      const nav = Array.from(document.querySelectorAll('#topnav a[data-view]'))
        .map(a => a.getAttribute('data-view') + (a.classList.contains('active') ? '*' : ''));
      const subs = Array.from(document.querySelectorAll('#stockSubnav button[data-sub]'))
        .map(b => b.getAttribute('data-sub') + (b.classList.contains('active') ? '*' : ''));
      const panels = {};
      document.querySelectorAll('#view-inventory .subpanel').forEach(p => {
        panels[p.getAttribute('data-sub')] = p.hidden ? 'hidden' : 'visible';
      });
      const c = document.getElementById('chartUsage');
      const pill = document.getElementById('printPill');
      return {
        hash: location.hash,
        views, nav, subs, panels,
        navActive: (document.querySelector('#topnav a.active')||{}).textContent,
        pillHidden: pill ? pill.hidden : null,
        pillText: pill ? pill.textContent.trim() : null,
        canvas: c ? { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight, vis: c.offsetParent !== null } : null,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        scrollY: window.scrollY
      };
    })()`;

    const out = {};
    out.initial = await evalJs(snap);

    // 一级：托盘
    await evalJs(`document.querySelector('#topnav a[data-view="trays"]').click(); 1`);
    await sleep(700);
    out.trays = await evalJs(snap);

    // 一级：消耗（图表应在此建出来）
    await evalJs(`document.querySelector('#topnav a[data-view="consumption"]').click(); 1`);
    await sleep(1400);
    out.consumption = await evalJs(snap);

    // 二级：材料分布
    await evalJs(`document.querySelector('#topnav a[data-view="inventory"]').click(); 1`);
    await sleep(600);
    out.inventory = await evalJs(snap);
    await evalJs(`document.querySelector('#stockSubnav button[data-sub="material"]').click(); 1`);
    await sleep(700);
    out.inventory_material = await evalJs(snap);

    // 二级：颜色分布
    await evalJs(`document.querySelector('#stockSubnav button[data-sub="color"]').click(); 1`);
    await sleep(700);
    out.inventory_color = await evalJs(snap);

    // 浏览器后退
    await evalJs(`history.back(); 1`);
    await sleep(900);
    out.after_back = await evalJs(snap);

    // 深链接：直接改 hash 到二级
    await evalJs(`location.hash = '#/inventory/brand'; 1`);
    await sleep(900);
    out.deep_link = await evalJs(snap);

    // 截图
    for (const [name, hash] of [['overview', '#/overview'], ['trays', '#/trays'],
                                ['consumption', '#/consumption'], ['inventory', '#/inventory/brand']]) {
      await evalJs(`location.hash = '${hash}'; 1`);
      await sleep(1200);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(`/tmp/multi-${name}.png`, Buffer.from(shot.data, 'base64'));
    }

    out.console = consoleMsgs;
    console.log(JSON.stringify(out, null, 2));
    try { ws.close(); } catch (e) {}
  } finally {
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch (e) { try { chrome.kill('SIGKILL'); } catch (e2) {} }
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {}
  }
})().catch(e => { console.error('探针失败:', e.message); process.exit(1); });
