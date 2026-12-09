// CDP 探针：验证「当前打印」区块与「补记」弹窗
//
// 用法: node print_probe.js [url]
// 说明: 单实例串行多尺寸；只读验证，不触发真实写入
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9323;
const targetUrl = process.argv[2] || 'http://192.168.31.5:8088/';
const SIZES = [[1920, 1080], [1440, 900], [768, 1024], [375, 812]];
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpp-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--disable-extensions', '--hide-scrollbars', '--window-size=1920,1080', 'about:blank'
  ], { stdio: 'ignore', detached: true });

  try {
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

    await send('Page.enable');
    await send('Runtime.enable');

    await send('Page.navigate', { url: targetUrl });
    await sleep(5000);

    const results = [];
    for (const [w, h] of SIZES) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: w, height: h, deviceScaleFactor: 1, mobile: w < 768
      });
      await sleep(1200);

      const probe = await evalJs(`(() => {
        const sec = document.getElementById('printLive');
        const card = document.getElementById('printCard');
        const desc = document.getElementById('printDesc');
        const btn = document.getElementById('btnLogUse');
        const out = {
          viewport: window.innerWidth + 'x' + window.innerHeight,
          sectionHidden: sec ? sec.hidden : null,
          desc: desc ? desc.textContent.trim() : null,
          badge: (() => { const b = card && card.querySelector('.print-badge'); return b ? b.textContent.trim() : null; })(),
          task: (() => { const t = card && card.querySelector('.print-task'); return t ? t.textContent.trim() : null; })(),
          flight: (() => {
            const box = card && card.querySelector('.print-flight');
            const inp = card && card.querySelector('.print-flight__range');
            if (!box || !inp) return null;
            const cs = getComputedStyle(inp);
            return {
              val: cs.getPropertyValue('--val').trim(),
              value: inp.value,
              role: box.getAttribute('role'),
              ariaNow: box.getAttribute('aria-valuenow'),
              caps: Array.from(box.querySelectorAll('.print-flight__cap')).map(c => c.textContent.trim()),
              pointerEvents: cs.pointerEvents
            };
          })(),
          facts: (() => {
            const host = card && card.querySelector('.print-facts');
            if (!host) return [];
            return Array.from(host.querySelectorAll('.pf')).map(pf => ({
              label: pf.querySelector('.pf-label').textContent.trim(),
              value: pf.querySelector('.pf-value').textContent.trim()
            }));
          })(),
          note: (() => { const n = card && card.querySelector('.print-note-line'); return n ? n.textContent.trim() : null; })(),
          hasLogBtn: !!btn,
          docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
        };
        // 区块自身是否溢出视口
        if (card) {
          const r = card.getBoundingClientRect();
          out.cardWidth = Math.round(r.width);
          out.cardOverflow = r.right > window.innerWidth + 1;
        }
        return out;
      })()`);

      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const file = `/tmp/print-${w}.png`;
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      results.push({ size: `${w}x${h}`, file, ...probe });
    }

    // 弹窗联动验证（只在最大尺寸下做一次）
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(600);
    const modal = await evalJs(`(() => {
      const btn = document.getElementById('btnLogUse');
      if (!btn) return { error: '没有补记按钮' };
      btn.click();
      const m = document.getElementById('logModal');
      const sel = document.getElementById('logSpoolSel');
      const g = id => { const e = document.getElementById(id); return e ? e.textContent.trim() : null; };
      return {
        modalVisible: m ? !m.hidden : null,
        task: g('logTask'),
        spoolOptions: sel ? Array.from(sel.options).map(o => o.textContent.trim() + (o.disabled ? '(禁用)' : '')) : null,
        selected: sel ? sel.value : null,
        before: g('logBefore'),
        total: g('logTotal'),
        suggest: g('logSuggest'),
        inputValue: (document.getElementById('logInput') || {}).value,
        hint: g('logHint'),
        hintIsErr: (document.getElementById('logHint') || {}).className
      };
    })()`);

    const modalShot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('/tmp/print-modal.png', Buffer.from(modalShot.data, 'base64'));

    console.log(JSON.stringify({ results, modal }, null, 2));
    try { ws.close(); } catch (e) {}
  } finally {
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch (e) { try { chrome.kill('SIGKILL'); } catch (e2) {} }
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {}
  }
})().catch(e => { console.error('探针失败:', e.message); process.exit(1); });
