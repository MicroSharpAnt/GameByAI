#!/usr/bin/env node
// 通用验收：node tools/check.mjs <slug> [截图输出目录]
// 静态检查 + 四种屏幕真实打开、开始、暂停、静音、坏存档、帧率。有「错误」则退出码为 1。
import fs from 'node:fs';
import path from 'node:path';
import { launch, open, sleep, ROOT } from './browser.mjs';

const slug = process.argv[2];
if (!slug) { console.error('用法: node tools/check.mjs <slug> [截图输出目录]'); process.exit(2); }
const file = path.join(ROOT, 'games', slug, 'index.html');
const out = path.resolve(process.argv[3] || path.join(process.env.TMPDIR || '/tmp', 'ccgame-check', slug));
fs.mkdirSync(out, { recursive: true });
const errors = [], warns = [], info = {};
const err = m => errors.push(m), warn = m => warns.push(m);

if (!fs.existsSync(file)) { console.error('缺少文件: ' + file); process.exit(1); }
const html = fs.readFileSync(file, 'utf8');
info.kb = Math.round(html.length / 1024); info.lines = html.split('\n').length;
if (!/<html[^>]+lang="zh-CN"/i.test(html)) err('缺少 <html lang="zh-CN">');
if (!/<meta[^>]+name="viewport"/i.test(html)) err('缺少 viewport meta');
if (!/<title>[^<]+<\/title>/i.test(html)) err('缺少 <title>');
if (html.length > 3e6) warn(`文件过大 ${info.kb}KB`);
for (const m of html.matchAll(/(?:src|href)\s*=\s*["'](https?:)?\/\/[^"']+|@import\s+[^;]+|url\(\s*["']?(?:https?:)?\/\/[^)]+|(?:fetch|importScripts)\(\s*["'`]https?:[^)]+/gi)) if (!/www\.w3\.org/.test(m[0])) err('引用外部资源: ' + m[0].slice(0, 90));
if (/[^.\w](alert|confirm|prompt)\s*\(/.test(html.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ''))) warn('疑似使用原生 alert/confirm/prompt');
if (!/href="\.\.\/\.\.\/index\.html"/.test(html)) err('缺少返回大厅的链接 href="../../index.html"');
const metaFile = path.join(ROOT, 'games', slug, 'meta.json');
if (!fs.existsSync(metaFile)) warn('还没有 meta.json');
else try { const m = JSON.parse(fs.readFileSync(metaFile, 'utf8')); for (const k of ['slug', 'title', 'tagline', 'genre', 'tags', 'duration', 'controls']) if (!m[k]) err('meta.json 缺字段 ' + k); if (m.slug !== slug) err('meta.json 的 slug 不一致'); } catch (e) { err('meta.json 解析失败: ' + e.message); }

const browser = await launch();
async function run(vp, fn) {
  let p; try { p = await open(slug, { viewport: vp, browser }); await sleep(700); await fn(p, m => err(`[${vp}] ${m}`), m => warn(`[${vp}] ${m}`)); for (const e of new Set(p.errors)) err(`[${vp}] ${e}`); }
  catch (e) { err(`[${vp}] ${e.message}`); }
  finally { await p?.close().catch(() => {}); }
}
async function basics(p, vp, e, w) {
  const g = await p.eval(() => window.__game ? { slug: __game.slug, realtime: __game.realtime, state: typeof __game.state, start: typeof __game.start } : null);
  if (!g) { e('没有 window.__game'); return null; }
  if (g.state !== 'function' || g.start !== 'function') e('__game.state / __game.start 必须是函数');
  const s = await p.state(); if (!s?.screen) e('state().screen 缺失');
  await p.shot(path.join(out, `title-${vp}.png`));
  for (const x of await p.layout()) w('标题界面: ' + x);
  if (!(await p.eval(() => { const a = document.querySelector('a[href="../../index.html"]'); if (!a) return false; const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0; }))) e('标题界面看不到返回大厅的链接');
  await p.eval(() => { __game.start(); }); await sleep(1500);
  const s2 = await p.state(); if (s2.screen !== 'playing') e(`start() 之后 screen 应为 playing，实际是 ${s2.screen}`);
  await p.shot(path.join(out, `play-${vp}.png`));
  for (const x of await p.layout()) w('游戏界面: ' + x);
  return g;
}
await Promise.all([
  run('desktop', async (p, e, w) => {
    const g = await basics(p, 'desktop', e, w); if (!g) return;
    info.fpsDesktop = await p.frames(1200);
    if (g.realtime && info.fpsDesktop.p95 > 25) w(`桌面帧率偏低 ${JSON.stringify(info.fpsDesktop)}`);
    if (g.realtime) {
      if ((await p.state()).screen === 'playing') {
        await p.key('p'); await sleep(200); if ((await p.state()).screen !== 'paused') e('按 P 没有暂停');
        await p.shot(path.join(out, 'paused-desktop.png'));
        await p.key('p'); await sleep(400); if ((await p.state()).screen !== 'playing') e('再按 P 没有继续');
        await p.blur(); await sleep(200); if ((await p.state()).screen !== 'paused') e('切走标签页没有自动暂停'); await p.focus();
      } else w('采样帧率后已不在 playing，跳过暂停检查');
    }
    const m0 = (await p.state()).muted; await p.key('m'); await sleep(150); const m1 = (await p.state()).muted;
    if (typeof m0 !== 'boolean') e('state().muted 应为布尔值'); else if (m0 === m1) e('按 M 没有切换静音');
    await p.reload(); await sleep(500); if (typeof m1 === 'boolean' && (await p.state())?.muted !== m1) e('静音设置刷新后没有保留');
    const keys = await p.eval(() => Object.keys(localStorage)); const bad = keys.filter(k => !k.startsWith(`ccgame:${slug}:`));
    if (bad.length) e('localStorage 键没有使用 ccgame:<slug>: 前缀: ' + bad.join(', '));
    info.storageKeys = keys; const before = p.errors.length;
    for (const junk of ['{{{坏数据', 'null', '[]', '-1']) { await p.eval((ks, j) => ks.forEach(k => localStorage.setItem(k, j)), keys, junk); await p.reload(); await sleep(250); if (!(await p.eval(() => !!(window.__game && __game.state().screen)))) e(`存档内容为 ${junk} 时无法启动`); }
    if (p.errors.length > before) e('存档损坏时抛出异常');
  }),
  run('phone', async (p, e, w) => {
    const g = await basics(p, 'phone', e, w); if (!g) return;
    await p.throttleCPU(4); info.fpsPhone4x = await p.frames(1200); await p.throttleCPU(1);
    if (g.realtime && info.fpsPhone4x.p95 > 40) w(`手机（CPU 降速 4 倍）帧率偏低 ${JSON.stringify(info.fpsPhone4x)}`);
    await p.setViewport('phone-landscape'); await sleep(500); await p.shot(path.join(out, 'rotate-phone.png'));
    for (const x of await p.layout()) w('游戏中旋转屏幕: ' + x);
  }),
  run('phone-landscape', async (p, e, w) => { await basics(p, 'phone-landscape', e, w); }),
  run('small', async (p, e, w) => { await basics(p, 'small', e, w); }),
]);
await browser.close();
console.log(`\n${slug}  ${info.kb}KB / ${info.lines} 行  桌面 ${info.fpsDesktop?.fps ?? '-'}fps  手机4倍降速 ${info.fpsPhone4x?.fps ?? '-'}fps  存档键 ${info.storageKeys?.length ?? 0} 个`);
console.log(`截图: ${out}`);
for (const e of errors) console.log('  ✗ 错误  ' + e);
for (const w of warns) console.log('  ! 警告  ' + w);
console.log(errors.length ? `结论: 未通过（${errors.length} 个错误，${warns.length} 个警告）` : `结论: 通过（${warns.length} 个警告）`);
process.exit(errors.length ? 1 : 0);
