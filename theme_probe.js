// 主题探针：验证四套主题切换、面板交互、持久化与各页面渲染
//
// 用法: node theme_probe.js [url]
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9421;
const targetUrl = process.argv[2] || 'http://127.0.0.1:8097/';
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpth-'));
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
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
  };
  const consoleErrors = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push((m.params.args || []).map(a => a.value || a.description || '').join(' '));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      consoleErrors.push('EXCEPTION ' + (m.params.exceptionDetails.text || ''));
    }
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await send('Page.navigate', { url: targetUrl });
  await sleep(3000);

  const out = {};

  // 0) 主题按钮是否就位
  out.init = await evalJs(`(() => {
    const btn = document.getElementById('themeBtn');
    const col = document.getElementById('themeCol');
    const menu = document.getElementById('themeMenu');
    return {
      theme: document.documentElement.getAttribute('data-theme'),
      hasBtn: !!btn, hasCol: !!col, hasMenu: !!menu,
      icons: col ? col.children.length : 0,
      items: menu ? menu.querySelectorAll('.theme-item').length : 0,
      colTransform: col ? col.style.transform : null
    };
  })()`);

  // 1) 展开面板
  await evalJs(`document.getElementById('themeBtn').click()`);
  await sleep(500);
  out.menuOpen = await evalJs(`(() => {
    const m = document.getElementById('themeMenu');
    const b = m.getBoundingClientRect();
    return { hidden: m.hidden, w: Math.round(b.width), h: Math.round(b.height), inViewport: b.right <= window.innerWidth && b.left >= 0 };
  })()`);
  await shot('30-主题-面板.png');

  // 2) 逐个主题切换并截图
  out.themes = [];
  for (const t of ['dark', 'sunset', 'sunrise', 'light']) {
    const r = await evalJs(`(() => {
      const el = document.querySelector('#themeMenu .theme-item[data-theme="${t}"]');
      if (!el) return { error: '缺少主题项 ${t}' };
      el.click();
      const root = document.documentElement;
      const cs = getComputedStyle(root);
      return {
        attr: root.getAttribute('data-theme'),
        stored: localStorage.getItem('spoolman_dash_theme'),
        bg: cs.getPropertyValue('--bg').trim(),
        accent: cs.getPropertyValue('--accent').trim(),
        txt: cs.getPropertyValue('--txt').trim(),
        iconTransform: document.getElementById('themeCol').style.transform,
        menuHidden: document.getElementById('themeMenu').hidden,
        activeItem: (document.querySelector('#themeMenu .theme-item.is-on') || {}).dataset ?
          document.querySelector('#themeMenu .theme-item.is-on').dataset.theme : null
      };
    })()`);
    // body 上有 background-color 过渡(280ms)，必须等过渡结束后再读，
    // 否则同帧读到的是过渡起始值（即上一个主题的颜色）
    await sleep(500);
    const post = await evalJs(`(() => ({
      bodyBg: getComputedStyle(document.body).backgroundColor,
      bodyColor: getComputedStyle(document.body).color
    }))()`);
    await shot('31-主题-' + t + '.png');
    out.themes.push({ id: t, ...r, ...post });
  }

  // 3) 悬停预览：不应落盘
  out.preview = await evalJs(`(() => {
    const btn = document.getElementById('themeBtn');
    btn.click();
    const el = document.querySelector('#themeMenu .theme-item[data-theme="sunrise"]');
    el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    const previewAttr = document.documentElement.getAttribute('data-theme');
    const storedDuring = localStorage.getItem('spoolman_dash_theme');
    el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    return { previewAttr, storedDuring, restored: document.documentElement.getAttribute('data-theme') };
  })()`);

  // 4) 刷新后主题应保持
  await send('Page.navigate', { url: targetUrl });
  await sleep(2500);
  out.persist = await evalJs(`(() => ({
    attr: document.documentElement.getAttribute('data-theme'),
    stored: localStorage.getItem('spoolman_dash_theme'),
    bodyBg: getComputedStyle(document.body).backgroundColor
  }))()`);

  // 5) 浅色主题下的历史表格（表格最容易暴露对比度问题）
  await evalJs(`document.documentElement.setAttribute('data-theme','light'); location.hash = '#/history';`);
  await sleep(2500);
  await shot('32-主题-浅色-历史.png');

  // 6) 移动端浅色
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await evalJs(`document.documentElement.setAttribute('data-theme','sunrise'); location.hash = '#/overview';`);
  await sleep(1500);
  await shot('33-主题-晨曦-移动端.png');

  out.consoleErrors = consoleErrors;
  console.log(JSON.stringify(out, null, 2));
  try { process.kill(-chrome.pid); } catch (e) { /* 忽略 */ }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
