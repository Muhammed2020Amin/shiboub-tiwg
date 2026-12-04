// طبقة الأمان الجديدة للنشر العام (2026-11-27):
//  2) SEC-1: حارس قراءات بالمضيف على واجهاتي الاستوديو والمحرر.
//  3) SEC-4: سقف32 اتصال SSE (429 لما زاد).
//  4) SEC-5: منقّى SVG يفكّ الكيانات أولاً — `&#106;avascript:` كان يمرّ.
// كل الكتابات معزولة: لا شبكة ولا ملفات حقيقية.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { hostAllowed, svgIsSafe } from '../server/editor-api.mjs';
import { createEventStream, MAX_SSE_CLIENTS } from '../server/event-stream.mjs';

const fakeRes = () => {
  const res = new EventEmitter();
  res.statusCode = null;
  res.headers = null;
  res.body = '';
  res.writeHead = (s, h) => {
    res.statusCode = s;
    res.headers = h || {};
  };
  res.write = (c) => {
    res.body += c;
    return true;
  };
  res.end = (c) => {
    if (c) res.body += c;
  };
  return res;
};
const fakeReq = () => new EventEmitter();

// ── 2) SEC-1: حارس القراءات بالمضيف ─────────────────────────────────────────
test('SEC-1 read guard: hostAllowed', () => {
  assert.equal(hostAllowed('localhost:5180'), true);
  assert.equal(hostAllowed('127.0.0.1:5180'), true);
  assert.equal(hostAllowed('192.168.1.7'), true);
  assert.equal(hostAllowed('shiboub-tiwg.onrender.com'), true);
  assert.equal(hostAllowed('5180-abc.e2b.app'), true);
  assert.equal(hostAllowed('evil.example.com'), false);
  assert.equal(hostAllowed('attacker.test.evil.example.com'), false);
  assert.equal(hostAllowed(''), false);
  assert.equal(hostAllowed(undefined), false);
});

// ── 3) SEC-4: سقف SSE ───────────────────────────────────────────────────────
test('SEC-4 SSE cap:32 clients then429', () => {
  // Transport limits must not depend on a developer's configured/live store.
  const stream = createEventStream();
  const openEvents = stream.open, editorStats = stream.stats;
  const opened = [];
  try {
    for (let i = 0; i < MAX_SSE_CLIENTS; i++) {
      const res = fakeRes();
      openEvents(fakeReq(), res);
      assert.equal(res.statusCode, 200, `client #${i}`);
      opened.push(res);
    }
    assert.equal(editorStats().sseClients, MAX_SSE_CLIENTS);

    const extra = fakeRes();
    openEvents(fakeReq(), extra);
    assert.equal(extra.statusCode, 429);
    assert.match(extra.body, /Too many SSE clients/);
    assert.equal(editorStats().sseClients, MAX_SSE_CLIENTS, 'السقف لا يسمح بالزيادة');
    assert.equal(MAX_SSE_CLIENTS, 32);
  } finally {
    // التفريغ: openEvents يسجّل drop على res أيضاً — إطلاق close يزيل كل عميل.
    for (const res of opened) res.emit('close');
    assert.equal(editorStats().sseClients, 0);
    stream.close();
  }
});

// ── 4) SEC-5: منقّى SVG ─────────────────────────────────────────────────────
test('SEC-5 svgIsSafe: entity-aware, fail-closed', () => {
  // نظيف
  assert.equal(svgIsSafe('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10H0z"/></svg>'), true);
  assert.equal(svgIsSafe('<svg><use href="#icon"/></svg>'), true);
  assert.equal(svgIsSafe('<svg><a href="/page">x</a></svg>'), true);

  // التهديد المُثبَّت: كيان مشكّل يفكّ إلى javascript:
  assert.equal(svgIsSafe('<svg><a href="&#106;avascript:alert(1)">x</a></svg>'), false);
  assert.equal(svgIsSafe('<svg><a href="&#x6a;avascript:alert(1)">x</a></svg>'), false);
  assert.equal(svgIsSafe('<svg><a href="&#0000106;avascript:alert(1)">x</a></svg>'), false);

  // الأنماط الكلاسيكية
  assert.equal(svgIsSafe('<svg onload="alert(1)"/>'), false);
  assert.equal(svgIsSafe('<svg><script>alert(1)</script></svg>'), false);
  assert.equal(svgIsSafe('<svg><a href="javascript:alert(1)">x</a></svg>'), false);
  assert.equal(svgIsSafe('<svg><a href="data:text/html;base64,PHNjcmlwdD4=">x</a></svg>'), false);
  assert.equal(svgIsSafe('<svg><a xlink:href="https://evil.example/x">x</a></svg>'), false);

  // كيانات/DOCTYPE (XXE) — رفض من الأساس، وCDATA الحاوية نص سكربت يُرفض أيضاً (fail-closed)
  assert.equal(svgIsSafe('<!DOCTYPE svg [<!ENTITY x "y">]><svg/>'), false);
  assert.equal(svgIsSafe('<svg><desc><![CDATA[<script>x</script>]]></desc></svg>'), false);

  // ترميز مزدوج: `&amp;#106;` يبقى نصاً عند المتصفح (فك واحد) ⇒ مسموح (سلوك مطابق)
  assert.equal(svgIsSafe('<svg><a href="&amp;#106;avascript:alert(1)">x</a></svg>'), true);
});
