/* ===========================================================
   总览页探针：指标卡 / 库存可视化 / 打印任务 / 活动流 / 跳转 / 主题
   用法: node ov_probe.js [url]
   =========================================================== */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const BASE = (process.argv[2] || 'http://127.0.0.1:8097').replace(/\/$/, '');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9411;

const sleep = ms => new Promise(r => setTimeout(r, ms));
function getJSON(u) {
  return new Promise((res, rej) => {
    http.get(u, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(JSON.parse(d))); })
      .on('error', rej);
  });
}
async function waitPort(p, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { await getJSON(`http://127.0.0.1:${p}/json/version`); return true; }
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
        const { resolve, reject } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 25000);
    });
  }
  async evaluate(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception && r.exceptionDetails.exception.description;
      throw new Error(d || r.exceptionDetails.text);
    }
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) { } }
}

const out = {};
(async () => {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-probe-'));
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    `--user-data-dir=${userDir}`
  ], { stdio: 'ignore', detached: true });
  if (!await waitPort(PORT)) { console.error('chrome 启动失败'); process.exit(1); }

  try {
    const cdp = await CDP.connect(PORT);
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: BASE + '/#/overview' });
    await sleep(3600);

    /* ── 1. 指标卡 ── */
    out.cards = await cdp.evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll('#statGrid .ov-card'));
      return cards.map(c => ({
        label: (c.querySelector('.ov-card__label') || {}).textContent,
        value: (c.querySelector('.ov-card__value') || {}).textContent.trim(),
        sub: (c.querySelector('.ov-card__sub') || {}).textContent.trim(),
        href: c.getAttribute('href'),
        extras: Array.from(c.querySelectorAll('.ov-chip b, .ov-seg-legend b, .ov-split-legend b'))
          .map(x => x.textContent.trim())
      }));
    })()`);

    /* ── 2. 库存可视化（环形 / 材料 / 颜色 / 低库存） ── */
    out.viz = await cdp.evaluate(`(() => {
      const segs = Array.from(document.querySelectorAll('#ovDonut .ov-ring__seg'));
      const C = 2 * Math.PI * 60;
      const sum = segs.reduce((a, s) => a + parseFloat((s.getAttribute('stroke-dasharray')||'0 0').split(' ')[0]), 0);
      const mats = Array.from(document.querySelectorAll('#ovMatList .ov-mat')).map(m => ({
        name: (m.querySelector('.ov-mat__name')||{}).textContent.trim(),
        val: (m.querySelector('.ov-mat__val')||{}).textContent.trim(),
        pct: (m.querySelector('.ov-mat__pct')||{}).textContent.trim(),
        width: ((m.querySelector('.ov-mat__track span')||{style:{}}).style.width)||''
      }));
      const sw = Array.from(document.querySelectorAll('#ovColorList .ov-swatch')).map(s => ({
        hex: (s.querySelector('span')||{}).textContent.trim(),
        bg: (s.querySelector('i')||{style:{}}).style.backgroundColor || ''
      }));
      const low = Array.from(document.querySelectorAll('#ovLowList .ov-low')).map(l => ({
        name: (l.querySelector('.ov-low__name')||{}).textContent.trim(),
        pct: (l.querySelector('.ov-low__pct')||{}).textContent.trim(),
        href: l.getAttribute('href')
      }));
      return {
        segCount: segs.length,
        segSumPct: +(sum / C * 100).toFixed(1),
        ringTotal: (document.querySelector('#ovDonut .ov-ring__val')||{textContent:''}).textContent,
        mats, swatchCount: sw.length, swatches: sw.slice(0, 6), low
      };
    })()`);

    /* ── 3. 槽位用料 ── */
    out.slots = await cdp.evaluate(`(() => Array.from(document.querySelectorAll('#ovSlotList .ov-slotrow')).map(r => ({
      name: (r.querySelector('.ov-slotrow__name')||{}).textContent.trim(),
      meta: (r.querySelector('.ov-slotrow__meta')||{}).textContent.trim(),
      pct: (r.querySelector('.ov-slotrow__pct')||{}).textContent.trim(),
      href: r.getAttribute('href')
    })))()`);

    /* ── 4. 当前打印任务 ── */
    out.print = await cdp.evaluate(`(() => {
      const card = document.getElementById('printCard');
      if (!card) return null;
      return {
        visible: !document.getElementById('printLive').hidden,
        badge: (card.querySelector('.print-badge')||{}).textContent,
        task: (card.querySelector('.print-task')||{}).textContent.trim(),
        pct: (card.querySelector('.print-pct')||{}).textContent.trim(),
        flightVal: ((card.querySelector('.print-flight__range')||{style:{getPropertyValue:()=>''}}).style.getPropertyValue('--val')||'').trim(),
        facts: Array.from(card.querySelectorAll('.print-facts .pf')).map(p => ({
          label: (p.querySelector('.pf-label')||{}).textContent.trim(),
          value: (p.querySelector('.pf-value')||{}).textContent.trim()
        })),
        filaments: Array.from(card.querySelectorAll('.fil-item')).map(f => ({
          name: (f.querySelector('.fil-name')||{}).textContent.trim(),
          slot: (f.querySelector('.fil-slot')||{}).textContent.trim(),
          weight: (f.querySelector('.fil-w')||{}).textContent.trim(),
          href: f.getAttribute('href')
        })),
        amsTags: Array.from(card.querySelectorAll('.ams-tag')).map(t => t.textContent.trim()),
        hasLogBtn: !!card.querySelector('#btnLogUse'),
        note: (card.querySelector('.print-note-line')||{textContent:''}).textContent.trim()
      };
    })()`);

    /* ── 5. 活动流 ── */
    out.activity = await cdp.evaluate(`(() => ({
      items: document.querySelectorAll('#activityList .activity-item').length,
      kinds: Array.from(document.querySelectorAll('#activityList .activity-dot')).map(d => d.className.replace('activity-dot ','')),
      hasPrintKind: document.querySelectorAll('#activityList .kind-print').length,
      icons: document.querySelectorAll('#activityList .activity-dot svg').length,
      pagerInfo: (document.querySelector('#activityPager .hp-info')||{}).textContent,
      pagerBtns: document.querySelectorAll('#activityPager .hp-btn').length
    }))()`);

    /* ── 6. 预警 ── */
    out.alerts = await cdp.evaluate(`(() => ({
      count: (document.getElementById('alertCount')||{}).textContent,
      rows: document.querySelectorAll('#alertList .alert-item').length,
      empty: !!document.querySelector('#alertList .empty-state')
    }))()`);

    /* ── 7. 跳转：点击指标卡应切换路由 ── */
    out.nav = await cdp.evaluate(`(async () => {
      const a = document.querySelector('#statGrid .ov-card--low');
      a.click();
      await new Promise(r => setTimeout(r, 900));
      const hash = location.hash;
      const view = document.querySelector('.view:not([hidden])');
      return { hash, view: view ? view.id : null };
    })()`);

    /* ── 8. 耗材定位跳转：低库存条目 → 库存页并高亮 ── */
    out.focus = await cdp.evaluate(`(async () => {
      window.location.hash = '#/overview';
      await new Promise(r => setTimeout(r, 1200));
      const low = document.querySelector('#ovLowList .ov-low');
      if (!low) return { skipped: true };
      const href = low.getAttribute('href');
      low.click();
      await new Promise(r => setTimeout(r, 1400));
      const focused = document.querySelector('#stockGrid .stock-cell.is-focus');
      return { href, hash: location.hash, focused: !!focused, focusName: focused ? (focused.querySelector('.stock-name')||{}).textContent : null };
    })()`);

    /* ── 9. 主题切换：四套主题都应正常渲染 ── */
    await cdp.evaluate(`window.location.hash = '#/overview'`);
    await sleep(1200);
    out.themes = [];
    for (const t of ['dark', 'sunset', 'sunrise', 'light']) {
      const r = await cdp.evaluate(`(async () => {
        document.documentElement.setAttribute('data-theme', '${t}');
        await new Promise(r => setTimeout(r, 420));
        const card = document.querySelector('#statGrid .ov-card');
        const cs = getComputedStyle(card);
        return {
          theme: '${t}',
          bg: getComputedStyle(document.body).backgroundColor,
          cardBg: cs.backgroundColor,
          cardBorder: cs.borderColor,
          accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
        };
      })()`);
      out.themes.push(r);
    }
    await cdp.evaluate(`(function(){document.documentElement.setAttribute('data-theme','light');try{localStorage.setItem('spoolman_dash_theme','light')}catch(e){};})()`);

    /* ── 10. 响应式 ── */
    out.responsive = [];
    for (const w of [1920, 1440, 1180, 900, 768, 390]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 700 });
      await cdp.send('Page.navigate', { url: BASE + '/#/overview' });
      await sleep(2200);
      const r = await cdp.evaluate(`(() => ({
        w: window.innerWidth,
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        cards: document.querySelectorAll('#statGrid .ov-card').length,
        cardCols: getComputedStyle(document.getElementById('statGrid')).gridTemplateColumns.split(' ').length,
        donutW: Math.round((document.querySelector('#ovDonut .ov-ring')||{getBoundingClientRect:()=>({width:0})}).getBoundingClientRect().width),
        printOverflow: (function(){var c=document.getElementById('printCard');return c ? c.scrollWidth > c.clientWidth + 1 : false;})()
      }))()`);
      out.responsive.push(r);
    }

    /* ── 11. 控制台 ── */
    const consoleMsgs = [];
    for (const e of cdp.events) {
      if (e.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(e.params.type))
        consoleMsgs.push(e.params.type + ': ' + (e.params.args || []).map(a => a.value || a.description || '').join(' '));
      if (e.method === 'Runtime.exceptionThrown')
        consoleMsgs.push('exception: ' + ((e.exceptionDetails && e.exceptionDetails.exception && e.exceptionDetails.exception.description) || ''));
    }
    out.console = consoleMsgs;

    cdp.close();
    console.log(JSON.stringify(out, null, 1));
  } finally {
    try { process.kill(-chrome.pid); } catch (e) { }
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) { }
  }
})().catch(e => { console.error('探针失败:', e.message); process.exit(1); });
