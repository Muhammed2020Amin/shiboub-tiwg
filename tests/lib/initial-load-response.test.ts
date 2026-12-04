/** @vitest-environment node */
import { describe, expect, it } from 'vitest';
import { initialLoadResponse } from '../../app/lib/initial-load-response.server';

const root = (error: unknown) => [{ routeId: '__root__', status: 'error', error }];
const temporary = () => root({ name: 'SettingsError', reason: 'http', status: 503 });
const html = (status = 500) => new Response('<!doctype html><button>retry</button>', {
  status, headers: { 'content-type': 'text/html; charset=utf-8' },
});

describe('initial SSR failure HTTP status', () => {
  it.each([502, 503, 504])('maps a root settings HTTP %s failure from 500 to 503', async status => {
    const response = initialLoadResponse(html(), { method: 'GET' }, root({ name: 'SettingsError', reason: 'http', status }));
    expect(response.status).toBe(503); expect(response.statusText).toBe('Service Unavailable');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toContain('<button>retry</button>');
    expect(response.headers.has('retry-after')).toBe(false);
  });
  it.each(['timeout', 'network'])('maps settings %s failures without inspecting their HTML', reason => {
    expect(initialLoadResponse(html(), { method: 'GET' }, root({ name: 'SettingsError', reason })).status).toBe(503);
  });
  it('reuses a live body stream without consuming, buffering, cloning or teeing it', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
    const original = new Response(stream, { status: 500, headers: { 'content-type': 'text/html' } });
    const updated = initialLoadResponse(original, { method: 'GET' }, temporary());
    expect(updated.body).toBe(original.body); expect(updated.bodyUsed).toBe(false); expect(stream.locked).toBe(false);
    const pending = updated.text(); controller.enqueue(new TextEncoder().encode('late recovery shell')); controller.close();
    expect(await pending).toBe('late recovery shell');
  });
  it('keeps cancellation connected to the original stream', async () => {
    let cancelled: unknown;
    const stream = new ReadableStream({ cancel(reason) { cancelled = reason; } });
    const updated = initialLoadResponse(new Response(stream, { status: 500, headers: { 'content-type': 'text/html' } }), { method: 'GET' }, temporary());
    await updated.body!.cancel('client disconnected'); expect(cancelled).toBe('client disconnected');
  });
  it('preserves cookies, CSP nonce policy, Vary and other response headers', () => {
    const original = html();
    original.headers.append('set-cookie', 'first=1; HttpOnly'); original.headers.append('set-cookie', 'second=2; Secure');
    original.headers.set('content-security-policy', "script-src 'nonce-example'"); original.headers.set('vary', 'Cookie');
    original.headers.set('cache-control', 'public, max-age=3600');
    const updated = initialLoadResponse(original, { method: 'GET' }, temporary());
    expect(updated.headers.getSetCookie()).toEqual(original.headers.getSetCookie());
    expect(updated.headers.get('content-security-policy')).toBe(original.headers.get('content-security-policy'));
    expect(updated.headers.get('vary')).toBe('Cookie');
    expect(original.status).toBe(500); expect(original.headers.get('cache-control')).toBe('public, max-age=3600');
  });
  it.each([400, 401, 403, 404, 410, 422, 500])('leaves a settings HTTP %s error on its original error path', status => {
    const original = html(); expect(initialLoadResponse(original, { method: 'GET' }, root({ name: 'SettingsError', reason: 'http', status }))).toBe(original);
  });
  it.each([new SyntaxError('broken renderer'), new TypeError('Cannot read properties of undefined'), new Error('generic error'), null])('does not relabel programming or unknown exceptions: %s', error => {
    const original = html(); expect(initialLoadResponse(original, { method: 'GET' }, root(error))).toBe(original);
  });
  it.each([200, 204, 302, 401, 403, 404, 410, 503])('does not replace an already selected response status %s', status => {
    const original = new Response(null, { status, headers: { 'content-type': 'text/html' } });
    expect(initialLoadResponse(original, { method: 'GET' }, temporary())).toBe(original);
  });
  it.each(['POST', 'PUT', 'DELETE', 'OPTIONS'])('does not rewrite %s responses', method => {
    const original = html(); expect(initialLoadResponse(original, { method }, temporary())).toBe(original);
  });
  it('supports HEAD before Start strips its body, without manufacturing HTML', () => {
    const original = new Response(null, { status: 500, headers: { 'content-type': 'text/html' } });
    const updated = initialLoadResponse(original, { method: 'HEAD' }, temporary());
    expect(updated.status).toBe(503); expect(updated.body).toBeNull();
  });
  it.each(['application/json', 'text/plain', 'text/htmlish', ''])('leaves non-HTML content type %s alone', type => {
    const original = new Response('body', { status: 500, headers: { 'content-type': type } });
    expect(initialLoadResponse(original, { method: 'GET' }, temporary())).toBe(original);
  });
  it('also maps a child loader failure on a fresh SSR document, but not pending or successful matches', () => {
    const response = initialLoadResponse(html(), { method: 'GET' }, [
      { status: 'success' }, { status: 'error', error: { name: 'TimeoutError' } },
    ]);
    expect(response.status).toBe(503);
    for (const matches of [[], [{ status: 'success' }], [{ status: 'pending' }]]) {
      const original = html(); expect(initialLoadResponse(original, { method: 'GET' }, matches)).toBe(original);
    }
  });
  it('does not mask mixed transient and non-transient loader failures', () => {
    const original = html();
    expect(initialLoadResponse(original, { method: 'GET' }, [
      ...temporary(), { status: 'error', error: new SyntaxError('broken child') },
    ])).toBe(original);
  });
  it('does not carry status decisions between concurrent requests', async () => {
    const results = await Promise.all([
      Promise.resolve().then(() => initialLoadResponse(html(), { method: 'GET' }, temporary()).status),
      Promise.resolve().then(() => initialLoadResponse(html(200), { method: 'GET' }, [{ status: 'success' }]).status),
      Promise.resolve().then(() => initialLoadResponse(html(), { method: 'GET' }, root(new SyntaxError('bug'))).status),
    ]);
    expect(results).toEqual([503, 200, 500]);
  });
});
