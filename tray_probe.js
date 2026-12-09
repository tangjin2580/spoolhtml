// 托盘卡探针：验证 Uiverse「Angry Rattlesnake」风格槽位卡
//   —— 材料色圆片取色正确、悬停放大铺满、墨色随亮度切换
//   —— 「更多信息」展开/收起、详情内容、轮询重渲染后保持展开
//
// 用法: node tray_probe.js [url]
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9415;
const baseUrl = process.argv[2] || 'http://127.0.0.1:8097/';
const targetUrl = baseUrl.replace(/\/$/, '') + '/#/trays';
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpt-'));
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
  await sleep(3500);

  const out = {};

  // 1) 卡片结构与取色
  out.struct = await evalJs(`(() => {
    const cards = Array.from(document.querySelectorAll('#amsPanel .tray'));
    return {
      count: cards.length,
      gridAlign: getComputedStyle(document.querySelector('#amsPanel .tray-grid')).alignItems,
      cards: cards.map(c => {
        const blob = c.querySelector('.tray-blob');
        const hexChip = c.querySelector('.tray-chip.is-hex');
        const cs = getComputedStyle(c);
        const bs = blob ? getComputedStyle(blob) : null;
        return {
          tray: c.getAttribute('data-tray'),
          bound: c.classList.contains('is-bound'),
          hasBlob: !!blob,
          blobBg: bs ? bs.backgroundColor : null,
          blobSize: bs ? bs.width + 'x' + bs.height : null,
          fill: cs.getPropertyValue('--fill-color').trim(),
          ink: cs.getPropertyValue('--blob-ink').trim(),
          hexChip: hexChip ? hexChip.textContent.trim() : null,
          name: (c.querySelector('.tray-name') || {}).textContent,
          hasMore: !!c.querySelector('.tray-more'),
          moreLabel: (c.querySelector('.tray-more-text') || {}).textContent,
          hasDetail: !!c.querySelector('.tray-detail'),
          detailHidden: c.querySelector('.tray-detail') ? c.querySelector('.tray-detail').hidden : null,
          detailRows: c.querySelectorAll('.td-item').length,
          hasSelect: !!c.querySelector('select[data-bind]')
        };
      })
    };
  })()`);

  await shot('40-托盘-卡片.png');

  // 2) 悬停浅色耗材卡：圆片放大铺满，文字换成深墨
  const pt = await evalJs(`(() => {
    const c = document.querySelector('#amsPanel .tray.is-bound');
    const b = c.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await sleep(1000);
  out.hoverLight = await evalJs(`(() => {
    const c = document.querySelector('#amsPanel .tray.is-bound');
    const blob = c.querySelector('.tray-blob');
    const bs = getComputedStyle(blob);
    const name = getComputedStyle(c.querySelector('.tray-name')).color;
    const more = getComputedStyle(c.querySelector('.tray-more')).color;
    return {
      transform: bs.transform,
      scale: bs.transform.startsWith('matrix') ? parseFloat(bs.transform.slice(7)) : null,
      nameColor: name,
      moreColor: more,
      ink: getComputedStyle(c).getPropertyValue('--blob-ink').trim(),
      fill: getComputedStyle(c).getPropertyValue('--fill-color').trim()
    };
  })()`);
  await shot('41-托盘-悬停.png');

  // 3) 悬停深色耗材卡：墨色应为白
  await evalJs(`(() => {
    const cards = Array.from(document.querySelectorAll('#amsPanel .tray.is-bound'));
    const dark = cards.find(c => {
      const f = getComputedStyle(c).getPropertyValue('--fill-color').trim().toUpperCase();
      if (!/^#[0-9A-F]{6}$/.test(f)) return false;
      const r = parseInt(f.slice(1,3),16), g = parseInt(f.slice(3,5),16), b = parseInt(f.slice(5,7),16);
      return (0.2126*r + 0.7152*g + 0.0722*b) / 255 < 0.36;
    });
    window.__darkCard = dark;
    return !!dark;
  })()`);
  const ptDark = await evalJs(`(() => {
    const c = window.__darkCard;
    if (!c) return null;
    const b = c.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  })()`);
  if (ptDark) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ptDark.x, y: ptDark.y });
    await sleep(1000);
  }
  out.hoverDark = await evalJs(`(() => {
    const c = window.__darkCard;
    if (!c) return null;
    return {
      fill: getComputedStyle(c).getPropertyValue('--fill-color').trim(),
      ink: getComputedStyle(c).getPropertyValue('--blob-ink').trim(),
      nameColor: getComputedStyle(c.querySelector('.tray-name')).color,
      scale: (() => { const t = getComputedStyle(c.querySelector('.tray-blob')).transform; return t.startsWith('matrix') ? parseFloat(t.slice(7)) : null; })()
    };
  })()`);

  // 4) 「更多信息」展开/收起
  out.more = await evalJs(`(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const card = document.querySelector('#amsPanel .tray.is-bound');
    const btn = card.querySelector('.tray-more');
    const panel = card.querySelector('.tray-detail');
    const before = { open: card.classList.contains('is-open'), hidden: panel.hidden, label: btn.querySelector('.tray-more-text').textContent, aria: btn.getAttribute('aria-expanded') };
    btn.click();
    await sleep(400);
    const after = {
      open: card.classList.contains('is-open'),
      hidden: panel.hidden,
      display: getComputedStyle(panel).display,
      label: btn.querySelector('.tray-more-text').textContent,
      aria: btn.getAttribute('aria-expanded'),
      rows: Array.from(panel.querySelectorAll('.td-item')).map(i => i.textContent.trim()),
      height: Math.round(panel.getBoundingClientRect().height)
    };
    // 同行其它卡片不应被拉长
    const hs = Array.from(document.querySelectorAll('#amsPanel .tray')).map(c => Math.round(c.getBoundingClientRect().height));
    btn.click();
    await sleep(300);
    const closed = { open: card.classList.contains('is-open'), hidden: panel.hidden, label: btn.querySelector('.tray-more-text').textContent };
    return { before, after, heights: hs, closed };
  })()`);
  await shot('42-托盘-详情展开.png');

  // 5) 控制台错误
  out.console = await evalJs(`(window.__consoleErrors || [])`);

  console.log(JSON.stringify(out, null, 2));
  try { process.kill(-chrome.pid); } catch (e) { /* 忽略 */ }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
