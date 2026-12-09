/* 全页截图：把整页内容一次性截下来，便于整体审视布局 */
const { spawn } = require('child_process');
const http = require('http'); const fs = require('fs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function getJSON(u) { return new Promise((res, rej) => { http.get(u, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(JSON.parse(d))); }).on('error', rej); }); }
async function waitPort(p) { for (let i = 0; i < 40; i++) { try { await getJSON(`http://127.0.0.1:${p}/json/version`); return true; } catch (e) { await sleep(500); } } return false; }
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(port) {
    const list = await getJSON(`http://127.0.0.1:${port}/json/list`);
    const page = list.find(t => t.type === 'page');
    const WebSocket = require('ws');
    const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    const c = new CDP(ws);
    ws.on('message', raw => { const m = JSON.parse(raw.toString()); if (m.id && c.pending.has(m.id)) { const { resolve, reject } = c.pending.get(m.id); c.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } });
    return c;
  }
  send(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout')); } }, 30000); }); }
  async evaluate(e) { const r = await this.send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value; }
  close() { try { this.ws.close(); } catch (e) { } }
}
(async () => {
  const BASE = process.env.BASE || 'http://127.0.0.1:8097';
  const TAG = process.env.TAG || 'full';
  const port = 9395;
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${port}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', `--user-data-dir=/tmp/full-${TAG}`], { stdio: 'ignore', detached: true });
  if (!await waitPort(port)) { console.error('fail'); process.exit(1); }
  const cdp = await CDP.connect(port);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
  const jobs = JSON.parse(process.env.JOBS || '[{"name":"overview","hash":"#/overview","w":1440,"h":900}]');
  for (const s of jobs) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: s.w, height: s.h, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: BASE + '/index.html' });
    await sleep(3200);
    if (s.hash) { await cdp.evaluate(`window.location.hash='${s.hash}'`); await sleep(2600); }
    if (s.theme) { await cdp.evaluate(`(function(){document.documentElement.setAttribute('data-theme','${s.theme}');try{localStorage.setItem('spoolman_dash_theme','${s.theme}')}catch(e){};return 1})()`); await sleep(700); }
    if (s.scroll) { await cdp.evaluate(`window.scrollTo(0, ${s.scroll})`); await sleep(700); }
    const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const out = `/tmp/${TAG}-${s.name}.png`;
    fs.writeFileSync(out, Buffer.from(r.data, 'base64'));
    console.log('已截图 ' + out);
  }
  cdp.close(); try { process.kill(-chrome.pid); } catch (e) { }
  process.exit(0);
})();
