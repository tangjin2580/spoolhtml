// 截取仪表盘「物资消耗」区块
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9411;
const URL = 'http://192.168.31.5:8088/';
const OUT = '/tmp/consumption-section.png';
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpc-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions',
    '--hide-scrollbars', '--window-size=1600,1000', 'about:blank'
  ], { stdio: 'ignore', detached: true });

  try {
    let t = null;
    for (let i = 0; i < 60 && !t; i++) {
      try {
        const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        t = l.find(x => x.type === 'page');
      } catch (e) {}
      if (!t) await sleep(200);
    }
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    let id = 0; const pend = new Map();
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) {
        const { resolve, reject } = pend.get(m.id); pend.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    };
    await new Promise(r => { ws.onopen = r; });
    const send = (method, params = {}) => new Promise((res, rej) => {
      const i = ++id; pend.set(i, { resolve: res, reject: rej });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const ev = async x => (await send('Runtime.evaluate', { expression: x, returnByValue: true })).result?.value;

    await send('Page.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: URL });
    await sleep(5000);

    // 读取消耗区块实际内容
    const info = await ev(`(() => {
      const sec = document.getElementById('consumption');
      if (!sec) return { found: false };
      const list = sec.querySelector('#usageList');
      const chart = sec.querySelector('#chartUsage');
      const foot = sec.querySelector('#usageFoot');
      const rows = list ? list.querySelectorAll('.usage-row, li, tr') : [];
      return {
        found: true,
        listHTML: list ? list.innerHTML.slice(0, 1500) : null,
        rowCount: rows.length,
        chartVisible: chart ? getComputedStyle(chart).display !== 'none' : null,
        chartRect: chart ? (() => { const r = chart.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })() : null,
        footText: foot ? foot.innerText : null,
        secTop: Math.round(sec.getBoundingClientRect().top + window.scrollY)
      };
    })()`);
    console.log(JSON.stringify(info, null, 2));

    // 滚动到消耗区块并截图
    const y = info.secTop - 60;
    await ev(`window.scrollTo(0, ${y})`);
    await sleep(1200);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
    console.log('截图 -> ' + OUT);
    try { ws.close(); } catch (e) {}
  } finally {
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch (e) { try { chrome.kill('SIGKILL'); } catch (e2) {} }
    await sleep(200);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {}
  }
})().catch(e => { console.error('失败:', e.message); process.exit(1); });
