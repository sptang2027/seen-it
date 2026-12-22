import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { canonicalizeSource, parseTimeToSeconds, formatSeconds } from '../src/canonical.mjs';
import { mergeIntervals, diffUnwatchedIntervals } from '../src/intervals.mjs';

test('parseTimeToSeconds handles integers, unit strings, and colon formats', () => {
  assert.equal(parseTimeToSeconds(75), 75);
  assert.equal(parseTimeToSeconds(75.9), 75);
  assert.equal(parseTimeToSeconds('75'), 75);
  assert.equal(parseTimeToSeconds('75s'), 75);
  assert.equal(parseTimeToSeconds('1m15s'), 75);
  assert.equal(parseTimeToSeconds('1h2m3s'), 3723);
  assert.equal(parseTimeToSeconds('2h'), 7200);
  assert.equal(parseTimeToSeconds('01:15'), 75);
  assert.equal(parseTimeToSeconds('1:02:03'), 3723);
  assert.equal(parseTimeToSeconds(-5), null);
  assert.equal(parseTimeToSeconds('invalid'), null);
  assert.equal(parseTimeToSeconds(''), null);
  assert.equal(parseTimeToSeconds(null), null);
});

test('formatSeconds formats mm:ss and hh:mm:ss', () => {
  assert.equal(formatSeconds(0), '00:00');
  assert.equal(formatSeconds(75), '01:15');
  assert.equal(formatSeconds(3723), '01:02:03');
  assert.equal(formatSeconds(-1), '00:00');
});

test('canonicalizeSource deduplicates YouTube variants and strips tracking/time params', () => {
  const urls = [
    'https://youtu.be/dQw4w9WgXcQ?t=1m15s&si=abc123',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&utm_source=twitter&feature=share&start=75',
    'https://m.youtube.com/shorts/dQw4w9WgXcQ?si=xyz#t=75',
    'https://www.youtube.com/embed/dQw4w9WgXcQ?t=1h2m3s',
  ];

  const results = urls.map((u) => canonicalizeSource(u));
  for (const res of results) {
    assert.equal(res.platform, 'youtube');
    assert.equal(res.platformId, 'dQw4w9WgXcQ');
    assert.equal(res.sourceId, 'youtube:dQw4w9WgXcQ');
    assert.equal(res.canonicalUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(res.isVideo, true);
  }
  assert.equal(results[0].requestedTimeSec, 75);
  assert.equal(results[1].requestedTimeSec, 75);
  assert.equal(results[2].requestedTimeSec, 75);
  assert.equal(results[3].requestedTimeSec, 3723);
});

test('canonicalizeSource handles Bilibili pages, omitting p=1 and keeping p>1', () => {
  const p1a = canonicalizeSource(
    'https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333.788&vd_source=deadbeef&t=75'
  );
  const p1b = canonicalizeSource(
    'https://m.bilibili.com/video/BV1xx411c7mD?p=1&share_source=copy_web&bbid=xyz'
  );
  const p2 = canonicalizeSource(
    'https://www.bilibili.com/video/BV1xx411c7mD?p=2&spm_id_from=333.1007'
  );
  const av = canonicalizeSource('https://www.bilibili.com/video/AV170001?ts=123');

  assert.equal(p1a.sourceId, 'bilibili:BV1xx411c7mD');
  assert.equal(p1a.canonicalUrl, 'https://www.bilibili.com/video/BV1xx411c7mD');
  assert.equal(p1a.requestedTimeSec, 75);
  assert.equal(p1b.sourceId, 'bilibili:BV1xx411c7mD');
  assert.equal(p1b.canonicalUrl, 'https://www.bilibili.com/video/BV1xx411c7mD');

  assert.equal(p2.sourceId, 'bilibili:BV1xx411c7mD:p2');
  assert.equal(p2.platformId, 'BV1xx411c7mD:p2');
  assert.equal(p2.canonicalUrl, 'https://www.bilibili.com/video/BV1xx411c7mD?p=2');

  assert.equal(av.sourceId, 'bilibili:av170001');
  assert.equal(av.canonicalUrl, 'https://www.bilibili.com/video/av170001');
});

test('canonicalizeSource handles Xiaohongshu and Douyin variants', () => {
  const xhs1 = canonicalizeSource(
    'https://www.xiaohongshu.com/explore/65ab12cd34ef5678?xsec_token=abc&xsec_source=pc_feed'
  );
  const xhs2 = canonicalizeSource(
    'https://www.xiaohongshu.com/discovery/item/65ab12cd34ef5678?share_medium=ios'
  );
  const xhs3 = canonicalizeSource(
    'https://www.xiaohongshu.com/user/profile/999888/65ab12cd34ef5678?utm_campaign=x'
  );
  for (const res of [xhs1, xhs2, xhs3]) {
    assert.equal(res.platform, 'xiaohongshu');
    assert.equal(res.sourceId, 'xiaohongshu:65ab12cd34ef5678');
    assert.equal(res.canonicalUrl, 'https://www.xiaohongshu.com/explore/65ab12cd34ef5678');
  }

  const dy1 = canonicalizeSource(
    'https://www.douyin.com/video/7345678901234567890?share_plat=ios&unique_k=111'
  );
  const dy2 = canonicalizeSource(
    'https://www.douyin.com/note/7345678901234567890?ref=share'
  );
  const dy3 = canonicalizeSource(
    'https://www.douyin.com/discover?modal_id=7345678901234567890&fbclid=aaa'
  );
  for (const res of [dy1, dy2, dy3]) {
    assert.equal(res.platform, 'douyin');
    assert.equal(res.sourceId, 'douyin:7345678901234567890');
    assert.equal(res.canonicalUrl, 'https://www.douyin.com/video/7345678901234567890');
  }
});

test('canonicalizeSource normalizes generic web URLs and preserves root slash', () => {
  const a = canonicalizeSource(
    'HTTPS://Example.COM:443/docs/guide/?b=2&utm_source=x&a=1&gclid=zzz#section'
  );
  const b = canonicalizeSource('https://example.com/docs/guide?a=1&b=2&ref_src=home');
  assert.equal(a.platform, 'web');
  assert.equal(a.canonicalUrl, 'https://example.com/docs/guide?a=1&b=2');
  assert.equal(a.sourceId, b.sourceId);
  assert.match(a.sourceId, /^web:[0-9a-f]{16}$/);

  const root = canonicalizeSource('http://EXAMPLE.com:80/?fbclid=1#t=30');
  assert.equal(root.canonicalUrl, 'http://example.com/');
  assert.equal(root.requestedTimeSec, 30);
});

test('canonicalizeSource normalizes local file:// URIs and absolute paths', () => {
  const absPath = path.resolve('/tmp/sample-media/notes.md');
  const fromPath = canonicalizeSource(absPath);
  const fromUri = canonicalizeSource(`file://${absPath}`);
  assert.equal(fromPath.platform, 'local');
  assert.equal(fromPath.sourceId, fromUri.sourceId);
  assert.equal(fromPath.canonicalUrl, `file://${absPath}`);
  assert.match(fromPath.sourceId, /^local:[0-9a-f]{16}$/);
});

test('canonicalizeSource rejects empty and invalid inputs', () => {
  assert.throws(() => canonicalizeSource(''), TypeError);
  assert.throws(() => canonicalizeSource('not-a-url'), TypeError);
  assert.throws(() => canonicalizeSource('ftp://example.com/file'), TypeError);
});

test('mergeIntervals filters invalid items and merges overlapping or <= tolerance gaps', () => {
  const merged = mergeIntervals(
    [
      [10, 20],
      [21, 30], // gap == 1 -> merges with default tolerance
      [35, 50],
      [40, 45], // contained
      { startSec: 50.5, endSec: 60 },
      [-5, 10], // negative start -> filtered
      [15, 15], // zero length -> filtered
      [80, 70], // end <= start -> filtered
      [Number.NaN, 100], // non-finite -> filtered
    ],
    1
  );
  assert.deepEqual(merged, [
    { startSec: 10, endSec: 30 },
    { startSec: 35, endSec: 60 },
  ]);
});

test('diffUnwatchedIntervals handles reuse_memory, inspect_missing_only, and fetch_new', () => {
  const full = diffUnwatchedIntervals([0, 100], [[0, 60], [60.8, 100]], 100);
  assert.equal(full.recommendation, 'reuse_memory');
  assert.equal(full.coverageRatio, 1);
  assert.deepEqual(full.missingIntervals, []);

  const partial = diffUnwatchedIntervals(
    null,
    [
      { startSec: 0, endSec: 40 },
      { startSec: 80, endSec: 100 },
    ],
    100
  );
  assert.equal(partial.recommendation, 'inspect_missing_only');
  assert.equal(partial.coverageRatio, 0.6);
  assert.deepEqual(partial.missingIntervals, [{ startSec: 40, endSec: 80 }]);

  const none = diffUnwatchedIntervals({ startSec: 20, endSec: 60 }, [[0, 10], [70, 90]], 100);
  assert.equal(none.recommendation, 'fetch_new');
  assert.equal(none.coverageRatio, 0);
  assert.deepEqual(none.missingIntervals, [{ startSec: 20, endSec: 60 }]);

  // Clamp requested end to durationSec
  const clamped = diffUnwatchedIntervals([0, 500], [[0, 120]], 120);
  assert.deepEqual(clamped.requestedRange, { startSec: 0, endSec: 120 });
  assert.equal(clamped.recommendation, 'reuse_memory');
});

test('canonicalizeSource handles weibo posts and detects local image paths', () => {
  const wbDesktop = canonicalizeSource('https://weibo.com/1234567890/AbC123def?refer_flag=1001');
  const wbMobile = canonicalizeSource('https://m.weibo.cn/detail/AbC123def');
  assert.equal(wbDesktop.platform, 'weibo');
  assert.equal(wbDesktop.sourceId, 'weibo:AbC123def');
  assert.equal(wbDesktop.canonicalUrl, 'https://weibo.com/detail/AbC123def');
  assert.equal(wbMobile.sourceId, wbDesktop.sourceId);

  // Nested detail/status paths must extract the real post ID, never literal "detail"/"status"
  const wbNested = canonicalizeSource('https://weibo.com/2/detail/5375544398184996');
  assert.equal(wbNested.platform, 'weibo');
  assert.equal(wbNested.sourceId, 'weibo:5375544398184996');

  // Profile pages must NOT collide onto weibo:profile
  const wbProfA = canonicalizeSource('https://weibo.com/1234567890/profile');
  const wbProfB = canonicalizeSource('https://weibo.com/9876543210/profile');
  assert.equal(wbProfA.platform, 'web');
  assert.notEqual(wbProfA.sourceId, wbProfB.sourceId);

  const img = canonicalizeSource('/tmp/retro-style-ref.png');
  assert.equal(img.platform, 'local');
  assert.equal(img.isImage, true);
  assert.equal(img.isVideo, false);

  const heic = canonicalizeSource('/tmp/photo.HEIC');
  assert.equal(heic.isImage, true);

  const md = canonicalizeSource('/tmp/notes.md');
  assert.equal(md.isImage, false);
});
