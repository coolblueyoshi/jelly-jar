// Pre-renders upcoming jars. For each day it picks a secret count, pours that many beans into the jar with real physics,
// captures a turntable of WebP frames,
// and writes out/seed.sql (SECRET: contains the answers) plus out/jars/<day>/<n>.webp.
//
//   npm run render -- --start 2026-11-27 --days 30 --first-no 5
import { chromium } from 'playwright';
import { randomInt } from 'node:crypto';
import { mkdirSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { simulate, hash, rng } from './simulate.mjs';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const FRAMES = +(args.frames || 24);
const DAYS = +(args.days || 30);
const FIRST_NO = +(args['first-no'] || 1);
const fixed = args.counts ? args.counts.split(',').map(Number) : null; // optional, for testing
const etToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const start = args.start || new Date(Date.parse(etToday + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '..', 'out');
mkdirSync(path.join(out, 'jars'), { recursive: true });
const sqlFile = path.join(out, 'seed.sql');
if (!existsSync(sqlFile)) writeFileSync(sqlFile, '');

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
for (let d = 0; d < DAYS; d++) {
  const day = new Date(Date.parse(start + 'T12:00:00Z') + d * 864e5).toISOString().slice(0, 10);
  const count = fixed ? fixed[d % fixed.length] : 5 * randomInt(200, 6001); // 1,000 to 30,000, always ends in 0 or 5
  // A fresh model every day: its own physics pour, bean colours, lid colour and jar proportions.
  const sr = rng(hash('style:' + day + ':' + count));
  const style = { pal: Math.floor(sr() * 3), lid: Math.floor(sr() * 4), rs: [0.92, 1, 1.07][Math.floor(sr() * 3)], seed: hash('beans:' + day) };
  console.log(day, 'pouring', count, 'beans (jar width x' + style.rs + ')...');
  const sim = await simulate(count, day, style.rs, m => console.log(m));
  const page = await browser.newPage({ viewport: { width: 480, height: 576 } });
  await page.goto('file://' + path.join(here, 'jar-renderer.html'));
  const info = await page.evaluate(([s, st]) => window.setup({ w: s.w, beans: s.beans }, st), [{ w: sim.w, beans: Array.from(sim.beans) }, style]);
  if (info.beans !== count) throw new Error(`Rendered ${info.beans} beans but the answer is ${count}`);
  mkdirSync(path.join(out, 'jars', day), { recursive: true });
  for (let i = 0; i < FRAMES; i++) {
    const url = await page.evaluate(([i, n]) => window.frame(i, n), [i, FRAMES]);
    writeFileSync(path.join(out, 'jars', day, `${i}.webp`), Buffer.from(url.split(',')[1], 'base64'));
  }
  await page.close();
  appendFileSync(sqlFile, `INSERT OR IGNORE INTO jars(day, jar_no, count, frames) VALUES ('${day}', ${FIRST_NO + d}, ${count}, ${FRAMES});\n`);
  console.log(day, 'jar', FIRST_NO + d, 'beans drawn:', info.beans);
}
await browser.close();
console.log('Done. Keep out/seed.sql private: it contains the answers.');
