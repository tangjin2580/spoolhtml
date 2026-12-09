/* 打印历史页筛选功能实测 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');

const BASE = 'http://192.168.31.5:8088';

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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout')); } }, 20000);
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
  const port = 9335;
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new', `--remote-debugging-port=${port}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--user-data-dir=/tmp/hist-chrome2'
  ], { stdio: 'ignore', detached: true });

  if (!await waitPort(port)) { console.error('chrome 启动失败'); process.exit(1); }

  const out = {};
  try {
    const cdp = await CDP.connect(port);
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: BASE + '/#/history/list' });
    await sleep(2800);

    const snap = () => cdp.evaluate(`(() => ({
      rows: document.querySelectorAll('#histTable .ht-row').length,
      sum: (document.querySelector('#histSummary .hs-value') || {}).textContent,
      sumAll: Array.from(document.querySelectorAll('#histSummary .hs-value')).map(e => e.textContent.trim()),
      names: Array.from(document.querySelectorAll('#histTable .ht-name')).slice(0,3).map(e => e.textContent.trim().slice(0,20)),
      badges: Array.from(document.querySelectorAll('.ht-badge')).slice(0,3).map(e => e.textContent.trim()),
      empty: !!document.querySelector('#histTable .ht-empty'),
      more: (document.getElementById('histPager') || {}).textContent
    }))()`);

    out.initial = await snap();

    // 1. 搜索「洛琪希」
    await cdp.evaluate(`(() => { const q = document.getElementById('histQ');
      q.value = '洛琪希'; q.dispatchEvent(new Event('input')); })()`);
    await sleep(1200);
    out.search = await snap();

    // 2. 清空搜索
    await cdp.evaluate(`(() => { const q = document.getElementById('histQ');
      q.value = ''; q.dispatchEvent(new Event('input')); })()`);
    await sleep(1200);
    out.cleared = await snap();

    // 3. 时间范围 7 天
    await cdp.evaluate(`document.querySelector('#histRanges button[data-days="7"]').click()`);
    await sleep(1200);
    out.days7 = await snap();

    // 4. 时间范围 全部
    await cdp.evaluate(`document.querySelector('#histRanges button[data-days="0"]').click()`);
    await sleep(1200);
    out.daysAll = await snap();

    // 5. 状态筛选 failed
    await cdp.evaluate(`(() => { const s = document.getElementById('histStatus');
      s.value = 'failed'; s.dispatchEvent(new Event('change')); })()`);
    await sleep(1200);
    out.failed = await snap();

    // 6. 状态筛选 running
    await cdp.evaluate(`(() => { const s = document.getElementById('histStatus');
      s.value = 'running'; s.dispatchEvent(new Event('change')); })()`);
    await sleep(1200);
    out.running = await snap();

    // 7. 恢复
    await cdp.evaluate(`(() => { const s = document.getElementById('histStatus');
      s.value = ''; s.dispatchEvent(new Event('change')); })()`);
    await sleep(1200);
    out.restored = await snap();

    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('/tmp/hist-filter.png', Buffer.from(shot.data, 'base64'));

    const consoleMsgs = [];
    for (const e of cdp.events) {
      if (e.method === 'Runtime.consoleAPICalled' && ['error','warning'].includes(e.params.type))
        consoleMsgs.push(e.params.type + ': ' + (e.params.args||[]).map(a=>a.value||a.description||'').join(' '));
      if (e.method === 'Runtime.exceptionThrown')
        consoleMsgs.push('exception: ' + (e.params.exceptionDetails.text||''));
    }
    out.console = consoleMsgs;
    cdp.close();
    console.log(JSON.stringify(out, null, 1));
  } finally {
    try { process.kill(-chrome.pid); } catch (e) {}
  }
})();
