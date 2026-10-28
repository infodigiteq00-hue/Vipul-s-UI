// npm run build:demo → dist-demo/ : a static site (no server). Upload the folder to any static host.
import { existsSync, cpSync, rmSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

for (const e of existsSync('dist-demo') ? readdirSync('dist-demo') : []) if (e !== '.git') rmSync(`dist-demo/${e}`, { recursive: true, force: true }); // keep .git so it can be pushed
mkdirSync('dist-demo/demo', { recursive: true });
cpSync('web', 'dist-demo', { recursive: true });
cpSync('shared', 'dist-demo/shared', { recursive: true });
cpSync('server', 'dist-demo/server', { recursive: true });
for (const f of ['node-stub.js', 'boot.js']) cpSync(`demo/${f}`, `dist-demo/demo/${f}`);
for (const f of ['sql-wasm.js', 'sql-wasm.wasm']) cpSync(`node_modules/sql.js/dist/${f}`, `dist-demo/demo/${f}`);
cpSync('demo/index.html', 'dist-demo/index.html'); // after the web/ copy, so it wins
console.log('dist-demo/ ready');

// GitHub project pages live under /<repo>/, but the app links to /js/…, /shared/… from the root:
//   BASE=/<repo> npm run build:demo   rewrites those links (leave BASE unset for a domain root).
const base = (process.env.BASE ?? '').replace(/\/$/, '');
if (base) {
  const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (['server', 'shared'].includes(e.name) ? [] : walk(`${d}/${e.name}`)) : [`${d}/${e.name}`]));
  for (const f of walk('dist-demo').filter(f => /\.(js|html|css)$/.test(f) && !f.endsWith('sql-wasm.js'))) {
    const t = readFileSync(f, 'utf8'), out = t.replace(/(["'`(])\/(shared|js|demo|server|css|app\.css)(?=[/"'`)])/g, `$1${base}/$2`);
    if (out !== t) writeFileSync(f, out);
  }
  console.log(`links rewritten for ${base}/`);
}
