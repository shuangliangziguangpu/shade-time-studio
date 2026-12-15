import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const paths = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/brand.svg', 'brand.svg'],
  ['/lib/three.js', 'node_modules/three/build/three.module.js'],
  ['/lib/OrbitControls.js', 'node_modules/three/examples/jsm/controls/OrbitControls.js'],
  ['/lib/suncalc.js', 'node_modules/suncalc/suncalc.js'],
]);
const types = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml' };
const port = Number(process.env.PORT || 43151);
createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  const file =
    paths.get(path) ?? (/^\/src\/(?:[\w-]+\/)*[\w-]+\.(js|css)$/.test(path) ? path.slice(1) : null);
  if (!['HEAD', 'GET'].includes(req.method)) return res.writeHead(405).end();
  try {
    if (!file) return res.writeHead(404).end();
    const bytes = await readFile(new URL(file, import.meta.url));
    res
      .writeHead(200, {
        'Content-Type': `${types[extname(file)]}; charset=utf-8`,
        'Cache-Control': file.startsWith('node_modules/') ? 'private, max-age=3600' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      })
      .end(bytes);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`荫时 · ShadeTime Studio  http://127.0.0.1:${port}/`));
