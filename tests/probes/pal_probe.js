/**
 * 页脚色板（Uiverse 卡片）探针
 * 验证：渲染、悬停浮层、点击复制、响应式、无溢出、控制台无错误
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');

const BASE = process.env.BASE || 'http://127.0.0.1:8097';
const sleep = ms => new Promise(r => setTimeout(r, ms));

function getJSON(u) {
  return new Promise((res, rej) => {
    http.get(u, r => {
      let d = '';
      r.on('data', c => d += c);
      r.on('end', () => res(JSON.parse(d)));
    }).on('error', rej);
  });
}

async function waitPort(p) {
  for (let i = 0; i < 40; i++) {
    try { await getJSON(`http://127.0.0.1:${p}/json/version`); return true; }
    catch (e) { await sleep(500); }
  }
  return false;
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    this.events = []; this.consoleErrors = [];
  }
  static async connect(port) {
    const list = await getJSON(`http://127.0.0.1:${port}/json/list`);
    const page = list.find(t => t.type === 'page');
    const WebSocket = require('ws');
    const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    const c = new CDP(ws);
    ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.id && c.pending.has(m.id)) {
        const { resolve, reject } = c.pending.get(m.id);
        c.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method) {
        c.events.push(m);
        if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
          c.consoleErrors.push((m.params.args || []).map(a => a.value || a.description || '').join(' '));
        }
        if (m.method === 'Runtime.exceptionThrown') {
          const d = m.params.exceptionDetails || {};
          const desc = (d.exception && d.exception.description) || d.text || '';
          c.consoleErrors.push('EXCEPTION: ' + desc);
        }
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
      }, 20000);
    });
  }
  async evaluate(e) {
    const r = await this.send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) { } }
}

(async () => {
  const port = 9351;
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless=new', `--remote-debugging-port=${port}`, '--no-first-run', '--no-default-browser-check',
     '--disable-gpu', '--hide-scrollbars', '--user-data-dir=/tmp/pal-probe'],
    { stdio: 'ignore', detached: true });

  if (!await waitPort(port)) { console.error('Chrome 启动失败'); process.exit(1); }
  const cdp = await CDP.connect(port);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const results = {};

  // ── 桌面视口 ──
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: BASE + '/index.html' });
  await sleep(2600);

  // 1. 基本结构
  results.structure = await cdp.evaluate(`(() => {
    const pal = document.getElementById('palette');
    const items = document.querySelectorAll('.pal-item');
    return {
      paletteExists: !!pal,
      itemCount: items.length,
      panelExists: !!document.querySelector('.pal-panel'),
      itemsContainer: !!document.querySelector('.pal-items'),
      // 每个色块都必须有 data-color（浮层文案来源）
      allHaveColor: Array.from(items).every(b => /^#[0-9a-f]{6}$/i.test(b.getAttribute('data-color')||'')),
      allHaveAriaLabel: Array.from(items).every(b => (b.getAttribute('aria-label')||'').length > 0),
      // 确认没有污染全局类名
      leakedGeneric: !!document.querySelector('.comic-panel, .container-items, .item-color, .body')
    };
  })()`);

  // 2. 色值与内联 --color 变量一致性
  results.colorConsistency = await cdp.evaluate(`(() => {
    const items = Array.from(document.querySelectorAll('.pal-item'));
    const mismatched = items.filter(b => {
      const inline = (b.getAttribute('style')||'').match(/--color:\\s*([^;]+)/);
      return !inline || inline[1].trim().toLowerCase() !== b.getAttribute('data-color').toLowerCase();
    }).map(b => b.getAttribute('data-color'));
    return { count: items.length, mismatched };
  })()`);

  // 3. 尺寸与可见性
  results.geometry = await cdp.evaluate(`(() => {
    const pal = document.getElementById('palette');
    const panel = document.querySelector('.pal-panel');
    const item = document.querySelector('.pal-item');
    const r = pal.getBoundingClientRect();
    const pr = panel.getBoundingClientRect();
    const ir = item.getBoundingClientRect();
    const cs = getComputedStyle(panel);
    return {
      palVisible: r.width > 0 && r.height > 0,
      panelBg: cs.backgroundColor,
      panelBorder: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor,
      panelShadow: cs.boxShadow.slice(0, 60),
      itemW: Math.round(ir.width), itemH: Math.round(ir.height),
      inViewport: r.bottom <= window.innerHeight + 2 && r.top >= 0,
      // 浮层默认必须隐藏
      tooltipOpacity: getComputedStyle(item, '::before').opacity,
      tooltipVisibility: getComputedStyle(item, '::before').visibility,
      tooltipContent: getComputedStyle(item, '::before').content
    };
  })()`);

  // 4. 悬停 → 浮层显示 + 相邻联动
  // 生产页面内容更长，页脚在首屏之下，必须先滚动到可视区再发真实鼠标事件
  await cdp.evaluate(`(() => {
    document.getElementById('palette').scrollIntoView({ block: 'center' });
    return true;
  })()`);
  await sleep(700);

  results.hover = await cdp.evaluate(`(() => {
    const items = Array.from(document.querySelectorAll('.pal-item'));
    const b = items[3];
    const r = b.getBoundingClientRect();
    const cx = r.left + r.width/2, cy = r.top + r.height/2;
    b.dispatchEvent(new MouseEvent('mouseover', {bubbles:true}));
    return { x: cx, y: cy, inView: r.top >= 0 && r.bottom <= window.innerHeight };
  })()`);
  // 用 CDP 真实鼠标（:hover 是伪类，必须真实指针）
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: results.hover.x, y: results.hover.y });
  await sleep(700);

  results.hoverState = await cdp.evaluate(`(() => {
    const items = Array.from(document.querySelectorAll('.pal-item'));
    const b = items[3];
    const s = getComputedStyle(b, '::before');
    const bs = getComputedStyle(b);
    const n1 = getComputedStyle(items[4]);
    const n2 = getComputedStyle(items[5]);
    return {
      tooltipOpacity: s.opacity,
      tooltipVisibility: s.visibility,
      tooltipContent: s.content,
      tooltipBg: s.backgroundColor,
      selfTransform: bs.transform,
      next1Transform: n1.transform,
      next2Transform: n2.transform
    };
  })()`);

  // 截图：悬停态
  let shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('/tmp/pal-hover.png', Buffer.from(shot.data, 'base64'));

  // 5. 点击复制（HTTP 非安全上下文 → execCommand 兜底路径）
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: results.hover.x, y: results.hover.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: results.hover.x, y: results.hover.y, button: 'left', clickCount: 1 });
  await sleep(600);

  results.click = await cdp.evaluate(`(() => {
    const t = document.getElementById('copyToast');
    return {
      toastExists: !!t,
      toastText: t ? t.textContent : null,
      toastVisible: t ? t.classList.contains('show') : false,
      // 焦点态：原组件聚焦时提示 COPIED!
      focusedTag: document.activeElement ? document.activeElement.className : null,
      focusedTooltip: document.activeElement ? getComputedStyle(document.activeElement, '::before').content : null
    };
  })()`);

  shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('/tmp/pal-clicked.png', Buffer.from(shot.data, 'base64'));

  // 6. 无横向溢出
  results.overflow1440 = await cdp.evaluate(`(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
  }))()`);

  // 6b. 页脚居中校验
  results.centering = await cdp.evaluate(`(() => {
    const vw = document.documentElement.clientWidth;
    const center = el => {
      const r = el.getBoundingClientRect();
      return Math.round((r.left + r.right) / 2);
    };
    const pal = document.getElementById('palette');
    const meta = document.querySelector('.footer-meta');
    const panel = document.querySelector('.pal-panel');
    const cs = getComputedStyle(document.querySelector('.footer'));
    return {
      vw,
      footerAlignItems: cs.alignItems,
      footerFlexDirection: cs.flexDirection,
      palCenter: center(pal), metaCenter: center(meta), panelCenter: center(panel),
      viewportCenter: Math.round(vw / 2),
      palOffset: Math.abs(center(pal) - vw / 2),
      metaOffset: Math.abs(center(meta) - vw / 2),
      panelOffset: Math.abs(center(panel) - vw / 2)
    };
  })()`);

  // 7. 移动端 375px
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await sleep(900);
  results.mobile = await cdp.evaluate(`(() => {
    const items = Array.from(document.querySelectorAll('.pal-item'));
    const ir = items[0].getBoundingClientRect();
    const pal = document.getElementById('palette').getBoundingClientRect();
    return {
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      itemW: Math.round(ir.width),
      labelHidden: getComputedStyle(document.querySelector('.pal-label')).display === 'none',
      palRight: Math.round(pal.right),
      fitsInViewport: pal.right <= window.innerWidth + 1
    };
  })()`);
  shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync('/tmp/pal-mobile.png', Buffer.from(shot.data, 'base64'));

  // 8. 中间宽度 900px（触发 --pal-size:32px 断点）
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(700);
  results.tablet = await cdp.evaluate(`(() => {
    const ir = document.querySelector('.pal-item').getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const pr = document.querySelector('.pal-panel').getBoundingClientRect();
    return {
      itemW: Math.round(ir.width),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      panelOffsetFromCenter: Math.abs(Math.round((pr.left + pr.right) / 2) - Math.round(vw / 2))
    };
  })()`);

  // 9. 移动端居中校验
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await sleep(700);
  results.mobileCentering = await cdp.evaluate(`(() => {
    const vw = document.documentElement.clientWidth;
    const pr = document.querySelector('.pal-panel').getBoundingClientRect();
    const mr = document.querySelector('.footer-meta').getBoundingClientRect();
    return {
      panelOffsetFromCenter: Math.abs(Math.round((pr.left + pr.right) / 2) - Math.round(vw / 2)),
      metaOffsetFromCenter: Math.abs(Math.round((mr.left + mr.right) / 2) - Math.round(vw / 2))
    };
  })()`);

  results.consoleErrors = cdp.consoleErrors;

  console.log(JSON.stringify(results, null, 1));
  cdp.close();
  try { process.kill(-chrome.pid); } catch (e) { }
  process.exit(0);
})();
