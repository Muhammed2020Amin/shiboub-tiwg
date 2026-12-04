// Prebuilt Studio runtime: no Vite, TS compiler, file watcher or HMR imports.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { readProductionArtifact, sha256 } from './production-artifact.mjs';
import { setSchemaLoader, refreshSchema } from './theme-state.mjs';
import { createFetchSsrHandler } from './ssr-runtime.mjs';

const types = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8', '.webmanifest': 'application/manifest+json' };

export async function createProductionHost(root) {
  const artifact = readProductionArtifact(root);
  const { directory, meta } = artifact;
  const manifestHash = sha256(fs.readFileSync(path.join(root, 'twilight.json')));
  setSchemaLoader(async () => {
    if (sha256(fs.readFileSync(path.join(root, 'twilight.json'))) !== manifestHash)
      throw Object.assign(new Error('twilight.json changed; rebuild and restart Studio production'), { statusCode: 503 });
    return meta.schema;
  }, { strict: true });
  await refreshSchema();
  const entry = await import(pathToFileURL(path.join(directory, 'server/index.js')).href);
  if (typeof entry.default?.fetch !== 'function') throw new Error('[studio:production] Invalid worker entry');
  const handleSsr = createFetchSsrHandler({ loadEntry: async () => entry, production: true });
  const publicFiles = new Set(Object.keys(meta.files).filter(name => name.startsWith('client/'))
    .map(name => name.slice(7)).filter(name => !name.split('/').some(part => part.startsWith('.')) && !name.startsWith('_') && !name.endsWith('.map')));

  async function serveStatic(req, res, url) {
    let name;
    try { name = decodeURIComponent(url.pathname).slice(1); }
    catch { res.writeHead(400); res.end(); return true; }
    if (!publicFiles.has(name)) {
      // Missing assets/dev endpoints must never become HTML/SSR200 responses.
      if (/^(?:assets\/|@|node_modules\/|\.studio-production(?:\/|$))/.test(name)) {
        res.writeHead(404, { 'cache-control': 'no-store' }); res.end(); return true;
      }
      return false;
    }
    if (!['GET', 'HEAD'].includes(req.method)) { req.resume(); res.writeHead(405, { allow: 'GET, HEAD' }); res.end(); return true; }
    const file = path.join(directory, 'client', name);
    const stat = await fs.promises.stat(file);
    const immutable = /^assets\/.*[-.][A-Za-z0-9_-]{8,}\.[a-z0-9]+$/.test(name);
    res.writeHead(200, { 'content-type': types[path.extname(name)] || 'application/octet-stream',
      'content-length': stat.size, 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff' });
    if (req.method === 'HEAD') res.end();
    else {
      try { await pipeline(fs.createReadStream(file), res); }
      catch (err) { if (!res.destroyed) throw err; }
    }
    return true;
  }
  return { handleSsr, serveStatic, builtAt: meta.builtAt };
}
