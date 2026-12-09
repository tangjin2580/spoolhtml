// 导航探针：验证 Anchored Tabs 胶囊导航的锚点定位、悬停收拢与路由联动
//
// 用法: node nav_probe.js [url]
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9413;
const targetUrl = process.argv[2] || 'http://127.0.0.1:8097/';
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpn-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 截图输出到系统临时目录，避免弄脏项目根目录；可用 SHOT_DIR 覆盖
const OUT = process.env.SHOT_DIR || '/tmp';

(async () => {
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--disable-extensions', '--hide-scrollbars', '--window-size=1440,900', 'about:blank'
  ], { stdio: 'ignore', detached: true });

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
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const p = path.join(OUT, name);
    fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
    return p;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await send('Page.navigate', { url: targetUrl });
  await sleep(3000);

  const out = {};

  // 1) 结构与样式
  out.struct = await evalJs(`(() => {
    const w = document.getElementById('topnav');
    const track = w && w.querySelector('.topnav-track');
    const links = Array.from(w.querySelectorAll('a[data-view]'));
    const rect = el => { const b = el.getBoundingClientRect(); return {x:Math.round(b.x), y:Math.round(b.y), w:Math.round(b.width), h:Math.round(b.height)}; };
    const before = getComputedStyle(w, '::before');
    const after = getComputedStyle(w, '::after');
    return {
      supportsAnchor: CSS.supports('anchor-name: --x'),
      wrapper: rect(w),
      track: rect(track),
      links: links.map(a => ({ view: a.dataset.view, text: a.textContent.trim(), active: a.classList.contains('active'), rect: rect(a), anchor: getComputedStyle(a).anchorName })),
      beforeBg: before.backgroundColor, beforeAnchor: before.positionAnchor, beforePos: before.position,
      afterBg: after.backgroundColor, afterAnchor: after.positionAnchor, afterPos: after.position,
      trackAnchor: getComputedStyle(track).anchorName,
      wrapperRadius: getComputedStyle(w).borderRadius
    };
  })()`);

  await shot('20-导航-静止.png');

  // 2) 悬停「托盘」：悬停胶囊应收拢到该项
  const pt = await evalJs(`(() => {
    const a = document.querySelector('#topnav a[data-view="trays"]');
    const b = a.getBoundingClientRect();
    return { x: b.x + b.width/2, y: b.y + b.height/2 };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await sleep(1000);
  out.hover = await evalJs(`(() => {
    const a = document.querySelector('#topnav a[data-view="trays"]');
    return { hoveredAnchor: getComputedStyle(a).anchorName, hoverText: getComputedStyle(a).color };
  })()`);
  await shot('21-导航-悬停.png');

  // 3) 点击「历史」：激活胶囊应滑到该项，路由同步
  await evalJs(`document.querySelector('#topnav a[data-view="history"]').click()`);
  await sleep(1200);
  out.afterClick = await evalJs(`(() => {
    const w = document.getElementById('topnav');
    const links = Array.from(w.querySelectorAll('a[data-view]'));
    const act = links.find(a => a.classList.contains('active'));
    return {
      hash: location.hash,
      activeView: act && act.dataset.view,
      activeAnchor: act && getComputedStyle(act).anchorName,
      activeInk: act && getComputedStyle(act).color,
      viewVisible: Array.from(document.querySelectorAll('.view')).filter(v => !v.hidden).map(v => v.id)
    };
  })()`);
  await shot('22-导航-切换历史.png');

  console.log(JSON.stringify(out, null, 2));
  try { process.kill(-chrome.pid); } catch (e) { /* 忽略 */ }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
