// Uploads out/jars/** to the R2 bucket. Run after `npm run render`.  Add --local to target the local dev bucket.
import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', 'out', 'jars');
const mode = process.argv.includes('--local') ? '--local' : '--remote';
for (const day of readdirSync(root)) for (const f of readdirSync(path.join(root, day))) {
  execFileSync('npx', ['wrangler', 'r2', 'object', 'put', `jelly-jar-images/jars/${day}/${f}`, '--file', path.join(root, day, f), '--content-type', 'image/webp', mode], { stdio: 'inherit' });
}
