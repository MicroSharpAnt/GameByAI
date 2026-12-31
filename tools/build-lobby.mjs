#!/usr/bin/env node
// 汇总已上架的游戏，生成大厅用的 games/games.js。
// games/lobby.json 决定上架名单、顺序（按完成时间从早到晚）、心情分类、招牌字体、推荐。
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './browser.mjs';

const dir = path.join(ROOT, 'games');
const list = JSON.parse(fs.readFileSync(path.join(dir, 'lobby.json'), 'utf8'));
const problems = [], out = [];
for (const item of list) {
  const d = path.join(dir, item.slug), has = f => fs.existsSync(path.join(d, f));
  if (!has('index.html') || !has('meta.json') || !has('cover.jpg')) { problems.push(`${item.slug}: 缺少 ${['index.html', 'meta.json', 'cover.jpg'].filter(f => !has(f)).join('、')}，未上架`); continue; }
  const m = JSON.parse(fs.readFileSync(path.join(d, 'meta.json'), 'utf8'));
  out.push({ slug: item.slug, title: m.title, tagline: item.tagline || m.tagline, genre: m.genre, duration: m.duration, players: m.players || 1, controls: m.controls, colors: m.colors, best: m.best, time: item.time, moods: item.moods || [], font: item.font || 'song', pick: !!item.pick, preview: has('preview.mp4') });
}
fs.writeFileSync(path.join(dir, 'games.js'), '// 由 tools/build-lobby.mjs 生成，不要手改\nwindow.GAMES = ' + JSON.stringify(out, null, 1) + ';\n');
console.log(`已上架 ${out.length} 个游戏`); for (const p of problems) console.log('  ! ' + p);
