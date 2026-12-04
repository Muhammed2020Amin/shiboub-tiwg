import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ARTIFACT_DIR = '.studio-production';
export const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
export function runtimeMode(value = process.env.STUDIO_RUNTIME) {
  if (value === undefined || value === '' || value === 'development') return 'development';
  if (value === 'production') return value;
  throw new Error('STUDIO_RUNTIME must be development or production');
}

export function fileList(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    .map(f => path.relative(root, path.join(f.parentPath, f.name)).split(path.sep).join('/')).sort();
}
export function sourceFingerprint(root) {
  const files = ['package.json', 'pnpm-lock.yaml', 'vite.config.ts', 'twilight.json', 'engine/studio.mjs', 'engine/production.mjs',
    ...['app', 'locales', 'engine/client', 'engine/build-tools', 'engine/server', 'engine/scripts'].flatMap(dir => fileList(path.join(root, dir)).map(f => `${dir}/${f}`))];
  const hash = crypto.createHash('sha256');
  for (const name of files.sort()) {
    if (name.endsWith('.tsbuildinfo') || name.endsWith('.pyc') || name.split('/').includes('__pycache__')) continue;
    hash.update(name + '\0'); hash.update(fs.readFileSync(path.join(root, name))); hash.update('\0');
  }
  return hash.digest('hex');
}
const safeName = name => typeof name === 'string' && name.length > 0 && !name.includes('\\')
  && !name.startsWith('/') && name.split('/').every(part => part && part !== '.' && part !== '..');

export function readProductionArtifact(root, directory = path.join(root, ARTIFACT_DIR)) {
  const fail = why => { throw new Error(`[studio:production] ${why}. Run npm run build:studio before starting production; no Vite fallback is used.`); };
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(directory, 'studio.json'), 'utf8')); }
  catch { return fail('Missing or invalid build artifact'); }
  if (meta?.format !== 1 || meta.kind !== 'studio-production' || !meta.files || typeof meta.files !== 'object'
    || !Array.isArray(meta.schema?.settings) || !Array.isArray(meta.schema?.components)) return fail('Unsupported artifact/schema');
  if (meta.sourceHash !== sourceFingerprint(root)) return fail('Theme sources changed since the build');
  if (!Object.hasOwn(meta.files, 'server/index.js')) return fail('Missing server entry');
  for (const [name, digest] of Object.entries(meta.files)) {
    if (!safeName(name) || !/^(?:client|server)\//.test(name) || !/^[a-f0-9]{64}$/.test(digest)) return fail('Invalid artifact file list');
    let bytes;
    try {
      const file = path.join(directory, name);
      if (fs.realpathSync(file) !== path.resolve(file)) return fail('Symlink in artifact');
      bytes = fs.readFileSync(file);
    } catch { return fail(`Missing artifact file: ${name}`); }
    if (sha256(bytes) !== digest) return fail(`Artifact integrity mismatch: ${name}`);
  }
  return { directory, meta };
}
