/* 最近活动分页探针：翻页 / 每页条数 / 轮询保持 / DOM 体积 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const BASE = process.argv[2] || 'http://127.0.0.1:8097';

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(JSON.parse(d))); })
      .on('error', reject);
  });
}
async function waitPort(port, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { await getJSON(`http://127.0.0.1:${port}/json/version`); return true; }
    catch (e) { await sleep(500); }
  }
  return false;
}
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; }
  static async connect(port) {
    const list = await getJSON(`http://127.0.0.1:${port}/json/list`);
    const page = list.find(t => t.type === 'page');
    const WebSocket = require('ws');
    const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    const c = new CDP(ws);
    ws.on('message', raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.id && c.pending.has(msg.id)) {
        const { resolve, reject } = c.pending.get(msg.id); c.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) c.events.push(msg);
    });
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 20000);
    });
  }
  async evaluate(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

(async () => {
  const port = 9351;
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'act-pager-'));
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new', `--remote-debugging-port=${port}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    `--user-data-dir=${userDir}`
  ], { stdio: 'ignore', detached: true });

  if (!await waitPort(port)) { console.error('chrome 启动失败'); process.exit(1); }

  const out = {};
  try {
    const cdp = await CDP.connect(port);
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: BASE + '/#/overview' });
    await sleep(3000);

    const snap = () => cdp.evaluate(`(() => {
      const list = document.getElementById('activityList');
      const pager = document.getElementById('activityPager');
      return {
        items: list.querySelectorAll('.activity-item').length,
        domNodes: list.querySelectorAll('*').length,
        pagerBtns: pager.querySelectorAll('.hp-btn').length,
        info: (pager.querySelector('.hp-info') || {}).textContent,
        active: (pager.querySelector('.hp-btn.active') || {}).textContent,
        sizeSel: (document.getElementById('activityPageSize') || {}).value,
        pagerHidden: pager.hidden,
        listMore: !!list.querySelector('.list-more'),
        firstTitle: (list.querySelector('.activity-title') || {}).textContent,
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
      };
    })()`);

    out.initial = await snap();

    // 1. 翻到第 2 页
    await cdp.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('#activityPager .hp-btn')).find(x => x.textContent.trim() === '2');
      if (b) b.click();
    })()`);
    await sleep(600);
    out.page2 = await snap();

    // 2. 翻到最后一页
    await cdp.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('#activityPager .hp-btn'));
      const last = btns[btns.length - 2];
      if (last) last.click();
    })()`);
    await sleep(600);
    out.lastPage = await snap();

    // 3. 每页条数 → 5
    await cdp.evaluate(`(() => { const s = document.getElementById('activityPageSize');
      s.value = '5'; s.dispatchEvent(new Event('change')); })()`);
    await sleep(600);
    out.size5 = await snap();

    // 4. 每页条数 → 30（应回到第 1 页且条目增多）
    await cdp.evaluate(`(() => { const s = document.getElementById('activityPageSize');
      s.value = '30'; s.dispatchEvent(new Event('change')); })()`);
    await sleep(600);
    out.size30 = await snap();

    // 5. 翻页后等 33 秒，验证 30 秒轮询重渲染后仍停在当前页
    await cdp.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('#activityPager .hp-btn')).find(x => x.textContent.trim() === '2');
      if (b) b.click();
    })()`);
    await sleep(600);
    out.beforePoll = await snap();
    await sleep(33000);
    out.afterPoll = await snap();

    // 6. 移动端
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Page.navigate', { url: BASE + '/#/overview' });
    await sleep(3000);
    out.mobile = await snap();
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('/tmp/act-pager-mobile.png', Buffer.from(shot.data, 'base64'));

    const consoleMsgs = [];
    for (const e of cdp.events) {
      if (e.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(e.params.type))
        consoleMsgs.push(e.params.type + ': ' + (e.params.args || []).map(a => a.value || a.description || '').join(' '));
      if (e.method === 'Runtime.exceptionThrown')
        consoleMsgs.push('exception: ' + (e.exceptionDetails ? e.exceptionDetails.text : ''));
    }
    out.console = consoleMsgs;
    cdp.close();
    console.log(JSON.stringify(out, null, 1));
  } finally {
    try { process.kill(-chrome.pid); } catch (e) {}
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {}
  }
})().catch(e => { console.error('探针失败:', e.message); process.exit(1); });
