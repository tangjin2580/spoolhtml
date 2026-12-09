/* 打印历史页渲染探针 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const BASE = 'http://192.168.31.5:8088';
const OUT = '/tmp';

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => resolve(JSON.parse(d)));
    }).on('error', reject);
  });
}

async function waitPort(port, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      await getJSON(`http://127.0.0.1:${port}/json/version`);
      return true;
    } catch (e) { await sleep(500); }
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
        const { resolve, reject } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        c.events.push(msg);
      }
    });
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); }
      }, 30000);
    });
  }
  async evaluate(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' +
      (r.exceptionDetails.exception ? r.exceptionDetails.exception.description : ''));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

(async () => {
  const port = 9333;
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new', `--remote-debugging-port=${port}`,
    '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--hide-scrollbars', '--user-data-dir=/tmp/hist-chrome'
  ], { stdio: 'ignore', detached: true });

  const ok = await waitPort(port);
  if (!ok) { console.error('chrome 启动失败'); process.exit(1); }

  const results = [];
  const consoleMsgs = [];

  try {
    const cdp = await CDP.connect(port);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    const sizes = [[1440, 900], [1920, 1080], [768, 1024], [375, 812]];
    const routes = ['#/history/list', '#/history/stats', '#/history'];

    for (const [w, h] of sizes) {
      for (const route of routes) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: w, height: h, deviceScaleFactor: 1, mobile: w < 500
        });
        await cdp.send('Page.navigate', { url: BASE + '/' + route });
        await sleep(2600);

        const r = await cdp.evaluate(`(() => {
          const v = document.getElementById('view-history');
          const rows = document.querySelectorAll('#histTable .ht-row');
          const head = document.querySelectorAll('#histTable .ht-head').length;
          const sum = document.querySelectorAll('#histSummary .hs-item').length;
          const cards = document.querySelectorAll('#histStats .hstat-card').length;
          const badges = Array.from(document.querySelectorAll('.ht-badge')).map(b => b.textContent.trim());
          const navA = document.querySelector('#topnav a.active');
          const subA = document.querySelector('#histSubnav button.active');
          return {
            hidden: v ? v.hidden : null,
            rows: rows.length, head: head, sumItems: sum, statCards: cards,
            badges: badges.slice(0, 3),
            nav: navA ? navA.textContent.trim() : null,
            sub: subA ? subA.textContent.trim() : null,
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
            docW: document.documentElement.scrollWidth,
            winW: window.innerWidth,
            empty: !!document.querySelector('#histTable .ht-empty'),
            desc: (document.getElementById('histDesc') || {}).textContent
          };
        })()`);

        const file = path.join(OUT, `hist-${w}-${route.replace(/[#\/]/g, '_')}.png`);
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));

        results.push({ size: `${w}x${h}`, route, ...r, file });
      }
    }

    // 控制台错误
    for (const e of cdp.events) {
      if (e.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(e.params.type)) {
        consoleMsgs.push(e.params.type + ': ' +
          (e.params.args || []).map(a => a.value || a.description || '').join(' '));
      }
      if (e.method === 'Runtime.exceptionThrown') {
        consoleMsgs.push('exception: ' + (e.params.exceptionDetails.text || ''));
      }
    }

    cdp.close();
    console.log(JSON.stringify({ results, console: consoleMsgs }, null, 1));
  } finally {
    try { process.kill(-chrome.pid); } catch (e) {}
    await sleep(500);
  }
})();
