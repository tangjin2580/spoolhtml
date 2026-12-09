// CDP 多尺寸 × 多视图探针：验证四个一级页与库存页四个子面板在各分辨率下的表现
//
// 用法: node multi_probe.js [url]
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9331;
const targetUrl = process.argv[2] || 'http://192.168.31.5:8088/';
const SIZES = [[1920, 1080], [1440, 900], [1024, 768], [768, 1024], [375, 812]];
const ROUTES = ['#/overview', '#/trays', '#/consumption', '#/inventory/list',
                '#/inventory/material', '#/inventory/brand', '#/inventory/color'];
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpmv-'));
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
      if (m.method === 'Runtime.exceptionThrown') {
        consoleMsgs.push((m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').slice(0, 200));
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

    const probe = `(() => {
      const visible = [];
      document.querySelectorAll('.view').forEach(v => { if (!v.hidden) visible.push(v.getAttribute('data-view')); });
      const visibleSub = [];
      document.querySelectorAll('#view-inventory .subpanel').forEach(p => { if (!p.hidden) visibleSub.push(p.getAttribute('data-sub')); });
      const nav = document.getElementById('topnav');
      const tools = document.querySelector('.topbar-tools');
      const pill = document.getElementById('printPill');
      const c = document.getElementById('chartUsage');
      const activeNav = document.querySelector('#topnav a.active');
      const activeSub = document.querySelector('#stockSubnav button.active');
      const r = (el) => el ? el.getBoundingClientRect() : null;
      const navR = r(nav);
      const toolR = r(tools);
      return {
        view: visible.join(','),
        sub: visibleSub.join(','),
        navActive: activeNav ? activeNav.textContent.trim() : null,
        subActive: activeSub ? activeSub.textContent.trim() : null,
        navVisible: navR ? navR.width > 0 : false,
        navScrollable: nav ? nav.scrollWidth > nav.clientWidth + 1 : false,
        toolsVisible: toolR ? toolR.width > 0 : false,
        pillVisible: pill ? !pill.hidden : false,
        canvasVisible: c ? c.offsetParent !== null : false,
        canvasW: c ? c.clientWidth : 0,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        docW: document.documentElement.scrollWidth,
        winW: window.innerWidth
      };
    })()`;

    const rows = [];
    for (const [w, h] of SIZES) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 768 });
      await sleep(500);
      for (const route of ROUTES) {
        await evalJs(`location.hash = '${route}'; 1`);
        await sleep(750);
        const p = await evalJs(probe);
        rows.push({ size: `${w}x${h}`, route, ...p });
      }
      // 截 375 与 1920 的总览/库存页
      if (w === 375 || w === 1920) {
        for (const [nm, rt] of [['overview', '#/overview'], ['inventory', '#/inventory/list']]) {
          await evalJs(`location.hash = '${rt}'; 1`);
          await sleep(900);
          const shot = await send('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(`/tmp/mv-${w}-${nm}.png`, Buffer.from(shot.data, 'base64'));
        }
      }
    }

    // 汇总
    const bad = rows.filter(r => r.overflowX || !r.navVisible || !r.toolsVisible ||
      (r.route === '#/consumption' && (!r.canvasVisible || r.canvasW === 0)));
    console.log('=== 异常项 ===');
    console.log(bad.length ? JSON.stringify(bad, null, 2) : '（无）');
    console.log();
    console.log('=== 各尺寸概览 ===');
    for (const [w, h] of SIZES) {
      const sub = rows.filter(r => r.size === `${w}x${h}`);
      const ov = sub.find(r => r.route === '#/overview');
      const cs = sub.find(r => r.route === '#/consumption');
      const inv = sub.find(r => r.route === '#/inventory/brand');
      console.log(`  ${w}x${h}  导航=${ov.navVisible ? '✓' : '✗'} 工具=${ov.toolsVisible ? '✓' : '✗'}` +
        ` 徽标=${ov.pillVisible ? '✓' : '✗'} 图表=${cs.canvasVisible && cs.canvasW > 0 ? '✓(' + cs.canvasW + ')' : '✗'}` +
        ` 子标签=${inv.subActive ? '✓' : '✗'} 溢出=${sub.some(r => r.overflowX) ? '✗有' : '✓无'}`);
    }
    console.log();
    console.log('=== 异常捕获 ===', consoleMsgs.length ? consoleMsgs : '（无）');

    try { ws.close(); } catch (e) {}
  } finally {
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch (e) { try { chrome.kill('SIGKILL'); } catch (e2) {} }
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {}
  }
})().catch(e => { console.error('探针失败:', e.message); process.exit(1); });
