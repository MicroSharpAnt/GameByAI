// 零依赖的无头浏览器驱动：直接用本机 Chrome + DevTools Protocol 真实操作游戏。
// 用法见 docs/SPEC.md 的「试玩工具」一节。
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
// 只作为等待上限的计时器：等到了就取消，不会拖住进程退出。
function within(promise, ms) {
  let t; const limit = new Promise(r => { t = setTimeout(r, ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(t));
}

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900, dpr: 1, touch: false },
  laptop: { width: 1280, height: 720, dpr: 1, touch: false },
  wide: { width: 1920, height: 1080, dpr: 1, touch: false },
  phone: { width: 390, height: 844, dpr: 2, touch: true },
  'phone-landscape': { width: 844, height: 390, dpr: 2, touch: true },
  small: { width: 360, height: 640, dpr: 2, touch: true },
  tablet: { width: 820, height: 1180, dpr: 1.5, touch: true },
};

const NAMED = {
  Space: [' ', 'Space', 32, ' '], ' ': [' ', 'Space', 32, ' '],
  Enter: ['Enter', 'Enter', 13, '\r'], Escape: ['Escape', 'Escape', 27], Esc: ['Escape', 'Escape', 27],
  Tab: ['Tab', 'Tab', 9], Backspace: ['Backspace', 'Backspace', 8], Delete: ['Delete', 'Delete', 46],
  ArrowUp: ['ArrowUp', 'ArrowUp', 38], ArrowDown: ['ArrowDown', 'ArrowDown', 40],
  ArrowLeft: ['ArrowLeft', 'ArrowLeft', 37], ArrowRight: ['ArrowRight', 'ArrowRight', 39],
  Up: ['ArrowUp', 'ArrowUp', 38], Down: ['ArrowDown', 'ArrowDown', 40],
  Left: ['ArrowLeft', 'ArrowLeft', 37], Right: ['ArrowRight', 'ArrowRight', 39],
  Shift: ['Shift', 'ShiftLeft', 16], Control: ['Control', 'ControlLeft', 17], Alt: ['Alt', 'AltLeft', 18],
  ';': [';', 'Semicolon', 186, ';'], "'": ["'", 'Quote', 222, "'"], ',': [',', 'Comma', 188, ','],
  '.': ['.', 'Period', 190, '.'], '/': ['/', 'Slash', 191, '/'], '[': ['[', 'BracketLeft', 219, '['],
  ']': [']', 'BracketRight', 221, ']'], '-': ['-', 'Minus', 189, '-'], '=': ['=', 'Equal', 187, '='],
};
function keyDef(k) {
  if (NAMED[k]) { const [key, code, vk, text] = NAMED[k]; return { key, code, vk, text }; }
  if (/^[a-z]$/i.test(k)) return { key: k, code: 'Key' + k.toUpperCase(), vk: k.toUpperCase().charCodeAt(0), text: k };
  if (/^[0-9]$/.test(k)) return { key: k, code: 'Digit' + k, vk: k.charCodeAt(0), text: k };
  throw new Error('未知按键: ' + k);
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = [];
    ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data);
      if (m.id) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        if (p) m.error ? p.reject(new Error(p.method + ': ' + m.error.message)) : p.resolve(m.result);
      } else for (const h of this.handlers) h(m.method, m.params, m.sessionId);
    });
    ws.addEventListener('close', () => {
      for (const p of this.pending.values()) p.reject(new Error('浏览器连接已断开: ' + p.method));
      this.pending.clear();
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}

// 手动时钟：页面里的 rAF / setTimeout / performance.now / Date 全部由 page.advance(ms) 推进，
// 用来快进长局、稳定复现、逐帧截图。AudioContext 的时间不受影响。
const MANUAL_CLOCK = `(() => {
  let now = 0, id = 1; const raf = new Map(), timers = new Map();
  const RealDate = Date, t0 = RealDate.now(), realSetTimeout = window.setTimeout.bind(window);
  performance.now = () => now;
  const FakeDate = function (...a) { return a.length ? new RealDate(...a) : new RealDate(t0 + now); };
  FakeDate.now = () => Math.floor(t0 + now); FakeDate.parse = RealDate.parse; FakeDate.UTC = RealDate.UTC; FakeDate.prototype = RealDate.prototype;
  window.Date = FakeDate;
  window.requestAnimationFrame = cb => { raf.set(id, cb); return id++; };
  window.cancelAnimationFrame = i => { raf.delete(i); };
  const add = (cb, d, rep, a) => { timers.set(id, { cb, at: now + Math.max(rep ? 1 : 0, +d || 0), rep: rep ? Math.max(1, +d || 0) : 0, a }); return id++; };
  window.setTimeout = (cb, d, ...a) => add(cb, d, false, a);
  window.setInterval = (cb, d, ...a) => add(cb, d, true, a);
  window.clearTimeout = window.clearInterval = i => { timers.delete(i); };
  const run = (f, ...a) => { try { typeof f === 'function' ? f(...a) : (0, eval)(f); } catch (e) { realSetTimeout(() => { throw e; }, 0); } };
  window.__clock = {
    get now() { return now; },
    async advance(ms, step = 1000 / 60) {
      const end = now + ms;
      while (now < end - 1e-6) {
        now = Math.min(end, now + step);
        for (let guard = 0; guard < 1000; guard++) {
          let best = null, bi = 0;
          for (const [i, t] of timers) if (t.at <= now && (!best || t.at < best.at)) { best = t; bi = i; }
          if (!best) break;
          if (best.rep) best.at += best.rep; else timers.delete(bi);
          run(best.cb, ...best.a);
        }
        const cbs = [...raf.values()]; raf.clear();
        for (const cb of cbs) run(cb, now);
        await null; await null;
      }
      return now;
    },
  };
})();`;

// 声音探针：在信号到达扬声器之前采样，用来验证有没有声音、会不会爆音、静音和暂停后是否安静。
const AUDIO_PROBE = `(() => {
  const C = window.AudioContext; if (!C) return;
  const connect = AudioNode.prototype.connect, taps = new Map();
  AudioNode.prototype.connect = function (dest, ...a) {
    if (dest instanceof AudioDestinationNode && dest.context instanceof C) {
      let t = taps.get(dest.context);
      if (!t) { t = dest.context.createAnalyser(); t.fftSize = 2048; connect.call(t, dest); taps.set(dest.context, t); }
      connect.call(this, t, ...a); return dest;
    }
    return connect.call(this, dest, ...a);
  };
  window.__audioProbe = ms => new Promise(res => {
    const acc = new Map(), buf = new Float32Array(2048), t0 = performance.now();
    const tick = () => {
      for (const [ctx, t] of taps) { if (ctx.state === 'running') t.getFloatTimeDomainData(buf); else buf.fill(0); let pk = 0, sq = 0; for (const v of buf) { const x = Math.abs(v); if (x > pk) pk = x; sq += v * v; } const o = acc.get(ctx) || { peak: 0, sq: 0, n: 0 }; o.peak = Math.max(o.peak, pk); o.sq += sq / buf.length; o.n++; acc.set(ctx, o); }
      if (performance.now() - t0 < ms) setTimeout(tick, 20); else res([...taps.keys()].map(c => { const o = acc.get(c) || { peak: 0, sq: 0, n: 1 }; return { state: c.state, peak: +o.peak.toFixed(3), rms: +Math.sqrt(o.sq / o.n).toFixed(4) }; }));
    }; tick();
  });
})();`;

let live = new Set();
function killAll() { for (const b of live) b.killSync(); live.clear(); }
process.on('exit', killAll);
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { killAll(); process.exit(1); });

export async function launch({ headless = true } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ccgame-chrome-'));
  const proc = spawn(CHROME, [
    ...(headless ? ['--headless=new'] : []),
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps',
    '--disable-extensions', '--mute-audio', '--hide-scrollbars', '--force-color-profile=srgb',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--use-mock-keychain', '--password-store=basic', '--use-angle=metal', '--window-size=1440,900', 'about:blank',
  ], { stdio: 'ignore' });
  const browser = {
    proc, profile,
    killSync() { try { proc.kill('SIGKILL'); } catch {} try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} },
  };
  live.add(browser);
  const portFile = path.join(profile, 'DevToolsActivePort');
  let wsUrl = null;
  for (let i = 0; i < 800 && !wsUrl; i++) {
    if (fs.existsSync(portFile)) {
      const [port, p] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
      if (port && p) wsUrl = `ws://127.0.0.1:${port}${p}`;
    }
    if (!wsUrl) await sleep(25);
  }
  if (!wsUrl) { browser.killSync(); throw new Error('Chrome 启动超时'); }
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('无法连接 Chrome')), { once: true }); });
  browser.cdp = new CDP(ws);
  browser.close = async () => {
    try { await within(browser.cdp.send('Browser.close'), 1500); } catch {}
    try { ws.close(); } catch {}
    await sleep(100); browser.killSync(); live.delete(browser);
  };
  return browser;
}

export class Page {
  constructor(browser, sessionId) {
    this.browser = browser; this.cdp = browser.cdp; this.sid = sessionId;
    this.errors = []; this.logs = []; this.requests = []; this.vp = null; this.manual = false;
    this.cdp.handlers.push(this._handler = (method, p, sid) => {
      if (sid !== this.sid) return;
      if (method === 'Runtime.exceptionThrown') {
        const d = p.exceptionDetails;
        this.errors.push('异常: ' + (d.exception?.description || d.text) + (d.url ? ` @${path.basename(d.url)}:${d.lineNumber + 1}` : ''));
      } else if (method === 'Runtime.consoleAPICalled') {
        const text = p.args.map(a => a.value !== undefined ? String(a.value) : a.description || a.type).join(' ');
        this.logs.push(`[${p.type}] ${text}`);
        if (p.type === 'error' || p.type === 'assert') this.errors.push('console.error: ' + text);
      } else if (method === 'Log.entryAdded') {
        if (p.entry.level === 'error') this.errors.push(`日志错误: ${p.entry.text} ${p.entry.url || ''}`);
      } else if (method === 'Network.requestWillBeSent') {
        const u = p.request.url; this.requests.push(u);
        if (/^https?:/.test(u) && !/^https?:\/\/(127\.0\.0\.1|localhost)/.test(u)) this.errors.push('外部请求（禁止）: ' + u);
      } else if (method === 'Page.javascriptDialogOpening') {
        this.errors.push(`弹出原生对话框（禁止用 alert/confirm/prompt）: ${p.message}`);
        this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      } else if (method === 'Page.screencastFrame') this._onFrame?.(p);
    });
  }
  send(m, p) { return this.cdp.send(m, p, this.sid); }

  async setViewport(v) {
    v = typeof v === 'string' ? VIEWPORTS[v] : v; if (!v) throw new Error('未知视口');
    this.vp = v;
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: v.width, height: v.height, deviceScaleFactor: v.dpr || 1, mobile: !!v.touch,
      screenOrientation: v.width > v.height ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
    });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: !!v.touch, maxTouchPoints: v.touch ? 5 : 1 });
  }

  // target 可以是游戏 slug、文件路径或 URL
  async goto(target) {
    let url = target;
    if (!/^(https?|file|about|data):/.test(target)) {
      const direct = path.resolve(target), bySlug = path.join(ROOT, 'games', target, 'index.html');
      const file = fs.existsSync(bySlug) ? bySlug : direct;
      if (!fs.existsSync(file)) throw new Error('找不到: ' + target);
      url = pathToFileURL(file).href;
    }
    const loaded = new Promise(res => {
      const h = (m, _p, sid) => { if (sid === this.sid && m === 'Page.loadEventFired') { this.cdp.handlers.splice(this.cdp.handlers.indexOf(h), 1); res(); } };
      this.cdp.handlers.push(h);
    });
    const r = await this.send('Page.navigate', { url });
    if (r.errorText) throw new Error('打开失败: ' + r.errorText);
    await within(loaded, 15000);
    if (this.manual) await this.advance(50);
  }
  async reload() {
    const loaded = new Promise(res => {
      const h = (m, _p, sid) => { if (sid === this.sid && m === 'Page.loadEventFired') { this.cdp.handlers.splice(this.cdp.handlers.indexOf(h), 1); res(); } };
      this.cdp.handlers.push(h);
    });
    await this.send('Page.reload'); await within(loaded, 15000);
    if (this.manual) await this.advance(50);
  }

  // 在页面里执行代码。可传函数（参数需可 JSON 化）或表达式字符串，返回值需可 JSON 化。
  async eval(fn, ...args) {
    const expression = typeof fn === 'function' ? `(${fn})(${args.map(a => JSON.stringify(a) ?? 'undefined').join(',')})` : String(fn);
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('页面内报错: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  state() { return this.eval(() => window.__game && JSON.parse(JSON.stringify(window.__game.state()))); }
  async waitFor(fn, timeout = 5000, ...args) {
    const t = Date.now();
    for (;;) {
      const v = await this.eval(fn, ...args); if (v) return v;
      if (Date.now() - t > timeout) throw new Error('等待超时: ' + String(fn).slice(0, 120));
      await (this.manual ? this.advance(50) : sleep(50));
    }
  }
  // 手动时钟模式下推进 ms 毫秒；真实时钟模式下等同 sleep。
  async advance(ms, step) {
    if (!this.manual) return sleep(ms);
    let left = ms; // 分段推进，避免单次 evaluate 太久
    while (left > 0) { const d = Math.min(left, 4000); await this.eval((d, s) => window.__clock.advance(d, s), d, step ?? 1000 / 60); left -= d; }
  }

  // —— 鼠标 ——
  async move(x, y) { await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: this._down ? 'left' : 'none', buttons: this._down ? 1 : 0 }); }
  async down(x, y, button = 'left') { await this.move(x, y); this._down = button === 'left'; await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: button === 'left' ? 1 : 2, clickCount: 1 }); }
  async up(x, y, button = 'left') { this._down = false; await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1 }); }
  async click(x, y, { button = 'left', hold = 30 } = {}) { await this.down(x, y, button); await this.advance(hold); await this.up(x, y, button); }
  async wheel(x, y, dy) { await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy }); }
  async drag(points, { duration = 300, steps = 12 } = {}) {
    const path_ = densify(points, steps); await this.down(...path_[0]);
    for (const p of path_.slice(1)) { await this.move(...p); await this.advance(duration / path_.length); }
    await this.up(...path_.at(-1));
  }
  // —— 触摸 ——（points: [[x,y],...] 支持多指）
  async touchStart(points) { await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points.map(([x, y], id) => ({ x, y, id })) }); }
  async touchMove(points) { await this.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points.map(([x, y], id) => ({ x, y, id })) }); }
  async touchEnd() { await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
  async tap(x, y, hold = 40) { await this.touchStart([[x, y]]); await this.advance(hold); await this.touchEnd(); }
  async swipe(points, { duration = 250, steps = 12 } = {}) {
    const path_ = densify(points, steps); await this.touchStart([path_[0]]);
    for (const p of path_.slice(1)) { await this.touchMove([p]); await this.advance(duration / path_.length); }
    await this.touchEnd();
  }
  // 按视口自动选择点按或点击
  press(x, y, hold) { return this.vp?.touch ? this.tap(x, y, hold) : this.click(x, y, { hold }); }
  // —— 键盘 ——
  async keyDown(k) { const d = keyDef(k); await this.send('Input.dispatchKeyEvent', { type: d.text ? 'keyDown' : 'rawKeyDown', key: d.key, code: d.code, windowsVirtualKeyCode: d.vk, nativeVirtualKeyCode: d.vk, text: d.text, unmodifiedText: d.text }); }
  async keyUp(k) { const d = keyDef(k); await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: d.key, code: d.code, windowsVirtualKeyCode: d.vk, nativeVirtualKeyCode: d.vk }); }
  async key(k, hold = 40) { await this.keyDown(k); await this.advance(hold); await this.keyUp(k); }
  async type(text, gap = 40) { for (const c of text) await this.key(c, gap); }

  // 找到可见元素并真实点击其中心。sel 是 CSS 选择器；text 可选，按文本过滤。
  async rect(sel, text) {
    return this.eval((sel, text) => {
      const els = [...document.querySelectorAll(sel)].filter(e => {
        const r = e.getBoundingClientRect(), s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05 && (!text || e.textContent.replace(/\s+/g, '').includes(text.replace(/\s+/g, '')));
      });
      if (!els.length) return null;
      const e = els.sort((a, b) => a.textContent.length - b.textContent.length)[0], r = e.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2, top = document.elementFromPoint(x, y);
      return { x, y, w: r.width, h: r.height, text: e.textContent.trim().slice(0, 60), covered: !(top && (e.contains(top) || top.contains(e))) };
    }, sel, text);
  }
  async clickOn(sel, text) {
    const r = await this.rect(sel, text);
    if (!r) throw new Error(`找不到可见元素: ${sel} ${text || ''}`);
    if (r.covered) throw new Error(`元素被遮挡，玩家点不到: ${sel} ${text || ''}`);
    await this.press(r.x, r.y); return r;
  }
  // 列出当前可见的可点元素，便于了解界面
  buttons() {
    return this.eval(() => [...document.querySelectorAll('button,a,[role=button],input,select,[data-action]')].map(e => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      return r.width && r.height && s.visibility !== 'hidden' && +s.opacity > 0.05 ? { tag: e.tagName, id: e.id, cls: String(e.className).slice(0, 40), text: (e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 40), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) } : null;
    }).filter(Boolean));
  }

  // 模拟切走标签页 / 切回来
  async blur() { await this.eval(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('blur')); }); }
  async focus() { await this.eval(() => { delete document.hidden; delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); }); }

  // —— 画面 ——
  async shot(file, { clip, quality } = {}) {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    const jpg = /\.jpe?g$/i.test(file);
    const r = await this.send('Page.captureScreenshot', { format: jpg ? 'jpeg' : 'png', ...(jpg ? { quality: quality ?? 85 } : {}), ...(clip ? { clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: clip.scale ?? 1 } } : {}) });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64')); return file;
  }
  // 连拍 n 张拼成一张图，用来检查动画和手感。each 可在每帧之间执行操作。
  async burst(file, { n = 9, every = 120, cols = 3, width = 480, each } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccgame-burst-'));
    try {
      for (let i = 0; i < n; i++) { await this.shot(path.join(dir, `f${String(i).padStart(3, '0')}.png`)); if (each) await each(i); await this.advance(every); }
      fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(dir, 'f%03d.png'), '-vf', `scale=${width}:-2,tile=${cols}x${Math.ceil(n / cols)}:padding=6:color=white`, '-frames:v', '1', '-update', '1', file]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    return file;
  }
  // 录一段 mp4。play 是录制期间执行的操作（async 函数），返回即停止。
  // 手动时钟：play 里用 page.advance 推进，逐帧截图，绝对流畅；真实时钟：用屏幕流。
  async record(file, play, { fps = 30, width = 640, crf = 27 } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccgame-rec-')); let n = 0;
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    try {
      if (this.manual) {
        const orig = this.advance; const frame = 1000 / fps; let acc = 0;
        this.advance = async ms => { let left = ms; while (left > 1e-6) { const d = Math.min(left, frame - acc); await orig.call(this, d, Math.min(d, 1000 / 60)); acc += d; left -= d; if (acc >= frame - 1e-6) { acc = 0; await this.shot(path.join(dir, `f${String(n++).padStart(5, '0')}.jpg`), { quality: 92 }); } } };
        try { await play(this); } finally { this.advance = orig; }
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, 'f%05d.jpg'), '-vf', `scale=${width}:-2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', String(crf), '-preset', 'slow', '-movflags', '+faststart', '-an', file]);
      } else {
        const frames = [];
        this._onFrame = p => { const f = path.join(dir, `f${String(n++).padStart(5, '0')}.jpg`); fs.writeFileSync(f, Buffer.from(p.data, 'base64')); frames.push({ f, t: p.metadata.timestamp }); this.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {}); };
        await this.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 });
        try { await play(this); } finally { await this.send('Page.stopScreencast'); this._onFrame = null; }
        if (frames.length < 2) throw new Error('录制没有得到足够的帧');
        const list = frames.map((x, i) => `file '${x.f}'\nduration ${Math.max(0.001, ((frames[i + 1]?.t ?? x.t + 1 / fps) - x.t)).toFixed(4)}`).join('\n') + `\nfile '${frames.at(-1).f}'\n`;
        fs.writeFileSync(path.join(dir, 'list.txt'), list);
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', `fps=${fps},scale=${width}:-2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', String(crf), '-preset', 'slow', '-movflags', '+faststart', '-an', file]);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    return file;
  }
  // 采样真实帧耗时（仅真实时钟模式有意义）
  frames(ms = 2000) {
    return this.eval(ms => new Promise(res => { const d = []; let last = performance.now(), t0 = last; const f = t => { d.push(t - last); last = t; if (t - t0 < ms) requestAnimationFrame(f); else { d.shift(); d.sort((a, b) => a - b); const avg = d.reduce((a, b) => a + b, 0) / d.length; res({ fps: +(1000 / avg).toFixed(1), p95: +d[Math.floor(d.length * .95)].toFixed(1), max: +d.at(-1).toFixed(1), slow: d.filter(x => x > 34).length, n: d.length }); } }; requestAnimationFrame(f); }), ms);
  }
  // 采样 ms 毫秒的声音输出，返回每个 AudioContext 的 { state, peak, rms }；peak 接近或超过 1 说明会爆音。仅真实时钟可用。
  audio(ms = 800) { return this.eval(ms => window.__audioProbe ? window.__audioProbe(ms) : [], ms); }
  // 布局体检：页面是否能滚动、文字是否被裁、可点元素是否出界或太小
  layout() {
    return this.eval(() => {
      const W = innerWidth, H = innerHeight, out = [], de = document.documentElement;
      if (de.scrollWidth > W + 1) out.push(`页面横向溢出 ${de.scrollWidth} > ${W}`);
      if (de.scrollHeight > H + 1 && getComputedStyle(document.body).overflowY !== 'hidden' && getComputedStyle(de).overflowY !== 'hidden') out.push(`页面可纵向滚动 ${de.scrollHeight} > ${H}`);
      const vis = e => { for (let p = e; p; p = p.parentElement) { const s = getComputedStyle(p); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity < 0.05) return false; } return true; };
      const scrollable = e => { for (let p = e.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowY + s.overflowX) && (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1)) return true; } return false; };
      const touch = navigator.maxTouchPoints > 1;
      for (const e of document.querySelectorAll('button,a,[role=button],[data-action]')) {
        const r = e.getBoundingClientRect(); if (!r.width || !r.height || !vis(e) || scrollable(e)) continue;
        const name = (e.textContent || e.getAttribute('aria-label') || e.id || e.className).toString().trim().slice(0, 16);
        if (r.left < -1 || r.top < -1 || r.right > W + 1 || r.bottom > H + 1) out.push(`按钮出界「${name}」 ${[r.left, r.top, r.right, r.bottom].map(Math.round)}`);
        if (touch && (r.width < 36 || r.height < 36)) out.push(`触屏按钮太小「${name}」 ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
      for (const e of document.querySelectorAll('body *')) {
        if (!e.childNodes.length || ![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
        const r = e.getBoundingClientRect(); if (!r.width || !vis(e)) continue; const s = getComputedStyle(e), t = e.textContent.trim().slice(0, 16);
        if (!scrollable(e) && (r.right > W + 2 || r.left < -2)) out.push(`文字出界「${t}」`);
        if (s.overflow === 'hidden' && e.scrollWidth > e.clientWidth + 2) out.push(`文字被裁「${t}」`);
        if (parseFloat(s.fontSize) < 11) out.push(`字号过小 ${s.fontSize}「${t}」`);
      }
      return [...new Set(out)].slice(0, 30);
    });
  }
  async throttleCPU(rate) { await this.send('Emulation.setCPUThrottlingRate', { rate }); }
  async close() {
    if (!this.shared) return this.browser.close();
    this.cdp.handlers = this.cdp.handlers.filter(h => h !== this._handler);
    await this.cdp.send('Target.disposeBrowserContext', { browserContextId: this.contextId }).catch(() => {});
  }
}
function densify(points, steps) {
  const out = [points[0]];
  for (let i = 1; i < points.length; i++) for (let s = 1; s <= steps; s++) out.push([points[i - 1][0] + (points[i][0] - points[i - 1][0]) * s / steps, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * s / steps]);
  return out;
}

// 打开一个游戏页。opts: viewport（见 VIEWPORTS 或自定义）、clock: 'real' | 'manual'、
// storage: 预置 localStorage 键值、reducedMotion、init: 页面加载前注入的脚本、
// browser: 复用 launch() 得到的浏览器（各页存储互相隔离，可并行开多页，比各开一个 Chrome 省资源）
export async function open(target, { viewport = 'desktop', clock = 'real', storage, reducedMotion, init, headless, browser: reuse } = {}) {
  const browser = reuse || await launch({ headless });
  try {
    const { browserContextId } = await browser.cdp.send('Target.createBrowserContext', { disposeOnDetach: false });
    const { targetId } = await browser.cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await browser.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(browser, sessionId); page.manual = clock === 'manual'; page.shared = !!reuse; page.contextId = browserContextId;
    await Promise.all(['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable'].map(m => page.send(m)));
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await page.setViewport(viewport);
    if (reducedMotion) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    if (page.manual) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: MANUAL_CLOCK });
    if (!page.manual) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: AUDIO_PROBE });
    if (init) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: typeof init === 'function' ? `(${init})()` : init });
    if (storage) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{if(!sessionStorage.__seeded){sessionStorage.__seeded=1;for(const[k,v]of Object.entries(${JSON.stringify(storage)}))localStorage.setItem(k,typeof v==='string'?v:JSON.stringify(v));}}catch(e){}` });
    if (target) await page.goto(target);
    return page;
  } catch (e) { if (!reuse) await browser.close(); throw e; }
}
