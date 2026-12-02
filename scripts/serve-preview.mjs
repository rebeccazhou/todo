// Local-only preview. Production builds never include the sample-data adapter.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const assets = new Set(['styles.css','workflow.js','granola.js','app.js','suggestions.js','workspace.js','app-icon.svg']);
const port = Number(process.env.TODO_PREVIEW_PORT || 1421);
createServer(async (request, response) => {
  try {
    const name = new URL(request.url, 'http://localhost').pathname.slice(1);
    let source;
    let type = 'application/javascript';
    if (!name || name === 'index.html') {
      source = (await readFile(new URL('index.html', root), 'utf8'))
        .replace('<title>Personal To Do List</title>', '<title>To Do — Local preview</title>')
        .replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/[^\"]+"><\/script>/, '<script src="preview-data.js"></script>');
      type = 'text/html';
    } else if (name === 'preview-data.js') source = await readFile(new URL('scripts/local-preview-data.js', root));
    else if (assets.has(name)) {
      source = await readFile(new URL(name, root));
      if (name.endsWith('.css')) type = 'text/css';
      if (name.endsWith('.svg')) type = 'image/svg+xml';
    } else { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:" });
    response.end(source);
  } catch { response.writeHead(500); response.end('Could not load the local preview.'); }
}).listen(port, '127.0.0.1', () => console.log(`Local sample-data preview: http://127.0.0.1:${port}`));
