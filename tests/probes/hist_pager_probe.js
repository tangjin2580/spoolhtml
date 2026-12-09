/* 打印历史分页页探针：翻页 / 每页条数 / 筛选 / DOM 体积 */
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 20000);
    });
  }
  async evaluate(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' +
      (r.exceptionDetails.exception ? r.exceptionDetails.exception.description : ''));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

(async () => {
  const port = 9341;
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new', `--remote-debugging-port=${port}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--user-data-dir=/tmp/hist-pager-chrome'
  ], { stdio: 'ignore', detached: true });

  if (!await waitPort(port)) { console.error('chrome 启动失败'); process.exit(1); }

  const out = {};
  try {
    const cdp = await CDP.connect(port);
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: BASE + '/#/history/list' });
    await sleep(3000);

    const snap = () => cdp.evaluate(`(() => ({
      rows: document.querySelectorAll('#histTable .ht-row').length,
      pagerBtns: document.querySelectorAll('#histPager .hp-btn').length,
      pagerInfo: (document.querySelector('#histPager .hp-info') || {}).textContent,
      activePage: (document.querySelector('#histPager .hp-btn.active') || {}).textContent,
      pageSize: (document.getElementById('histPageSize') || {}).value,
      sum: Array.from(document.querySelectorAll('#histSummary .hs-value')).map(e => e.textContent.trim()),
      firstName: (document.querySelector('#histTable .ht-name') || {}).textContent,
      hasMore: !!document.getElementById('histMore'),
      pagerExists: !!document.getElementById('histPager'),
      domNodes: document.querySelectorAll('#histTable *').length,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
    }))()`);

    out.initial = await snap();

    // 1. 翻到第 2 页
    await cdp.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('#histPager .hp-btn'));
      const p2 = btns.find(b => b.textContent.trim() === '2');
      if (p2) p2.click();
    })()`);
    await sleep(1400);
    out.page2 = await snap();

    // 2. 翻到最后一页
    await cdp.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('#histPager .hp-btn'));
      const last = btns[btns.length - 2]; // 倒数第二个是末页号，最后一个是 ›
      if (last) last.click();
    })()`);
    await sleep(1400);
    out.lastPage = await snap();

    // 3. 每页条数切到 50
    await cdp.evaluate(`(() => {
      const s = document.getElementById('histPageSize');
      s.value = '50'; s.dispatchEvent(new Event('change'));
    })()`);
    await sleep(1400);
    out.size50 = await snap();

    // 4. 切回 20
    await cdp.evaluate(`(() => {
      const s = document.getElementById('histPageSize');
      s.value = '20'; s.dispatchEvent(new Event('change'));
    })()`);
    await sleep(1400);
    out.size20 = await snap();

    // 5. 中文搜索（验证 URL 解码修复）
    await cdp.evaluate(`(() => { const q = document.getElementById('histQ');
      q.value = '收纳'; q.dispatchEvent(new Event('input')); })()`);
    await sleep(1500);
    out.search = await snap();

    // 6. 搜索 + 翻页
    await cdp.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('#histPager .hp-btn'));
      const p2 = btns.find(b => b.textContent.trim() === '2');
      if (p2) p2.click();
    })()`);
    await sleep(1400);
    out.searchPage2 = await snap();

    // 7. 清空搜索
    await cdp.evaluate(`(() => { const q = document.getElementById('histQ');
      q.value = ''; q.dispatchEvent(new Event('input')); })()`);
    await sleep(1500);
    out.cleared = await snap();

    // 8. 时间范围「全部」
    await cdp.evaluate(`document.querySelector('#histRanges button[data-days="0"]').click()`);
    await sleep(1400);
    out.daysAll = await snap();

    // 9. 统计页
    await cdp.send('Page.navigate', { url: BASE + '/#/history/stats' });
    await sleep(2500);
    out.stats = await cdp.evaluate(`(() => ({
      cards: document.querySelectorAll('#histStats .hstat-card').length,
      rows: document.querySelectorAll('#histStats .hstat-row').length,
      vals: Array.from(document.querySelectorAll('#histStats .hstat-w')).slice(0,8).map(e=>e.textContent.trim()),
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
    }))()`);

    // 截图
    await cdp.send('Page.navigate', { url: BASE + '/#/history/list' });
    await sleep(2500);
    let shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('/tmp/hist-pager-list.png', Buffer.from(shot.data, 'base64'));

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await cdp.send('Page.navigate', { url: BASE + '/#/history/list' });
    await sleep(2500);
    out.mobile = await snap();
    shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('/tmp/hist-pager-mobile.png', Buffer.from(shot.data, 'base64'));

    const consoleMsgs = [];
    for (const e of cdp.events) {
      if (e.method === 'Runtime.consoleAPICalled' && ['error','warning'].includes(e.params.type))
        consoleMsgs.push(e.params.type + ': ' + (e.params.args||[]).map(a=>a.value||a.description||'').join(' '));
      if (e.method === 'Runtime.exceptionThrown')
        consoleMsgs.push('exception: ' + (e.exceptionDetails ? e.exceptionDetails.text : ''));
    }
    out.console = consoleMsgs;
    cdp.close();
    console.log(JSON.stringify(out, null, 1));
  } finally {
    try { process.kill(-chrome.pid); } catch (e) {}
  }
})();
