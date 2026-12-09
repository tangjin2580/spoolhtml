// CDP 多尺寸探针：单实例串行测试纺车工仪表盘「原生页」链接
//
// 用法: node cdp_multi.js [url]
// 说明: 全部尺寸在同一个 Chrome 实例里串行跑，避免多进程串扰
//       headless Chrome 窗口宽度下限 500px，窄视口靠 Emulation 覆盖
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9321;
const targetUrl = process.argv[2] || 'http://192.168.31.5:8088/';
const SIZES = [[1920, 1080], [1440, 900], [1024, 768], [768, 1024], [375, 812]];
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-'));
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
    const evalJs = async (expr) =>
      (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;

    await send('Page.enable');
    await send('Runtime.enable');

    // 首次导航后，后续各尺寸只改视口即可（同一页面，避免重复加载）
    await send('Page.navigate', { url: targetUrl });
    await sleep(4000);

    const results = [];
    for (const [w, h] of SIZES) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: w, height: h, deviceScaleFactor: 1, mobile: w < 768
      });
      await sleep(900);

      const probe = await evalJs(`(() => {
        const a = document.getElementById('spoolmanLink');
        const nav = document.querySelector('.topnav');
        if (!a) return { found: false };
        const r = a.getBoundingClientRect();
        const legacy = document.querySelector('.nav-legacy');
        const lr = legacy ? legacy.getBoundingClientRect() : null;
        const navR = nav.getBoundingClientRect();
        const cs = getComputedStyle(a);
        return {
          viewport: window.innerWidth + 'x' + window.innerHeight,
          href: a.getAttribute('href'),
          text: a.textContent.trim(),
          target: a.target, rel: a.rel,
          rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
          inViewport: r.x >= 0 && r.right <= window.innerWidth + 1,
          // 是否能通过导航横向滚动到达
          reachableByNavScroll: nav.scrollWidth > nav.clientWidth,
          navScrollW: nav.scrollWidth, navClientW: nav.clientWidth,
          legacyX: lr ? Math.round(lr.x) : null,
          legacyInViewport: lr ? (lr.x >= 0 && lr.right <= window.innerWidth + 1) : null,
          gapToLegacy: lr ? Math.round(r.x - lr.right) : null,
          color: cs.color, fontSize: cs.fontSize,
          docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          topbarOverflow: (() => { const t = document.querySelector('.topbar');
                                    return t ? t.scrollWidth > t.clientWidth + 1 : null; })()
        };
      })()`);

      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const file = `/tmp/spoolman-${w}.png`;
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      results.push({ size: `${w}x${h}`, file, ...probe });
    }

    console.log(JSON.stringify(results, null, 2));
    try { ws.close(); } catch (e) {}
  } finally {
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch (e) { try { chrome.kill('SIGKILL'); } catch (e2) {} }
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {}
  }
})().catch(e => { console.error('探针失败:', e.message); process.exit(1); });
