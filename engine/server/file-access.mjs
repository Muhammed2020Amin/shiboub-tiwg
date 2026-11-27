// Never allow Vite's file server/transform endpoints to expose local Studio data.
export function isPrivateStudioPath(rawUrl) {
  let pathname = String(rawUrl || '').split('?')[0];
  try { pathname = decodeURIComponent(pathname); } catch { return true; }
  pathname = pathname.replaceAll('\\', '/');
  return /(?:^|\/)\.secrets(?:\/|$)/i.test(pathname) || /(?:^|\/)engine\/data(?:\/|$)/i.test(pathname);
}
export const STUDIO_FS_DENY = ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.secrets/**', '**/engine/data/**'];
