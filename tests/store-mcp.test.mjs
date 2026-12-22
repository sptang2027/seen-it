import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createMediaMemoryStore, normalizeProjectKey } from '../src/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../src/cli.mjs');

function makeTempDir(prefix = 'media-memory-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('normalizeProjectKey handles paths, git slugs, and prevents collisions', () => {
  const k1 = normalizeProjectKey('/Users/demo/proj/');
  const k2 = normalizeProjectKey('/Users/demo/proj');
  assert.equal(k1, k2);
  assert.match(k1, /^[a-z0-9-]+-[0-9a-f]{8}$/);

  const s1 = normalizeProjectKey('sptang2026/agy-plus');
  const s2 = normalizeProjectKey('other/agy-plus');
  assert.notEqual(s1, s2);
});

test('store isolates projects, handles short Chinese/English search, FTS5 trigram, and archives', () => {
  const tmpDir = makeTempDir();
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  try {
    // Save source in project A
    const saved1 = store.saveSource({
      project: 'proj-alpha',
      urlOrPath: 'https://youtu.be/abc123def45?si=track1&t=30',
      title: '复古未来设计美学详解',
      summary: '探讨 80 年代复古未来视觉语言与 AI 生成工作流。',
      tags: ['设计', 'AI'],
      durationSec: 300,
      watchedIntervals: [{ startSec: 0, endSec: 120 }],
      segments: [
        {
          heading: '开场概览',
          content: '本期分享复古霓虹光影与 Chrome 质感的调色方法。',
          startSec: 0,
          endSec: 60,
          tags: ['复古'],
        },
        {
          heading: 'AI 提示词',
          content: '如何用简洁的 AI 提示词稳定复刻复古未来风格海报。',
          startSec: 60,
          endSec: 120,
        },
      ],
    });

    assert.equal(saved1.source.sourceId, 'youtube:abc123def45');
    assert.ok(fs.existsSync(saved1.archivePath));
    const archive1 = fs.readFileSync(saved1.archivePath, 'utf8');
    assert.match(archive1, /source_id: "youtube:abc123def45"/);
    assert.match(archive1, /\[00:00 - 02:00\]/);
    assert.match(archive1, /\[00:00 - 01:00\] 开场概览/);

    // Incremental update merges watched intervals and appends segment
    const saved2 = store.saveSource({
      project: 'proj-alpha',
      urlOrPath: 'https://www.youtube.com/watch?v=abc123def45&utm_source=test',
      watchedIntervals: [{ startSec: 119.5, endSec: 200 }],
      segments: [
        {
          heading: '实操演示',
          content: '最终导出高分辨率渲染结果。',
          startSec: 120,
          endSec: 200,
        },
      ],
    });
    assert.deepEqual(saved2.watchedIntervals, [{ startSec: 0, endSec: 200 }]);
    assert.equal(saved2.segmentCount, 3);

    // Check gap via different URL alias
    const check = store.checkSource({
      project: 'proj-alpha',
      urlOrPath: 'https://m.youtube.com/shorts/abc123def45?feature=share',
    });
    assert.equal(check.exists, true);
    assert.equal(check.recommendation, 'inspect_missing_only');
    assert.deepEqual(check.gap.missingIntervals, [{ startSec: 200, endSec: 300 }]);

    // Short 2-char Chinese search -> LIKE fallback
    const shortZh = store.search({ project: 'proj-alpha', query: '复古' });
    assert.equal(shortZh.mode, 'like');
    assert.ok(shortZh.results.length >= 2);

    // Short 2-char English search -> LIKE fallback
    const shortEn = store.search({ project: 'proj-alpha', query: 'AI' });
    assert.equal(shortEn.mode, 'like');
    assert.ok(shortEn.results.length >= 1);

    // >=3-char Chinese search -> FTS5 trigram
    const longZh = store.search({ project: 'proj-alpha', query: '复古未来' });
    assert.equal(longZh.mode, 'fts5');
    assert.ok(longZh.results.length >= 1);

    // >=3-char English search -> FTS5 trigram
    const longEn = store.search({ project: 'proj-alpha', query: 'Chrome' });
    assert.equal(longEn.mode, 'fts5');
    assert.equal(longEn.results.length, 1);

    // Mixed length query -> LIKE fallback with AND semantics
    const mixed = store.search({ project: 'proj-alpha', query: 'AI 复古未来' });
    assert.equal(mixed.mode, 'like');
    assert.ok(mixed.results.length >= 1);

    // Project isolation: proj-beta sees nothing from proj-alpha
    const otherSearch = store.search({ project: 'proj-beta', query: '复古' });
    assert.equal(otherSearch.results.length, 0);
    const otherCheck = store.checkSource({
      project: 'proj-beta',
      urlOrPath: 'https://youtu.be/abc123def45',
    });
    assert.equal(otherCheck.exists, false);
    assert.equal(fs.existsSync(path.join(tmpDir, normalizeProjectKey('proj-beta'))), false);

    // Time-filtered getSegments
    const segs = store.getSegments({
      project: 'proj-alpha',
      urlOrPath: 'https://youtu.be/abc123def45',
      startSec: 70,
      endSec: 130,
    });
    assert.equal(segs.found, true);
    assert.deepEqual(
      segs.segments.map((s) => s.heading),
      ['AI 提示词', '实操演示']
    );
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ingestLocalMarkdown extracts frontmatter and splits headings while ignoring fenced code', () => {
  const tmpDir = makeTempDir();
  const store = createMediaMemoryStore({ baseDir: path.join(tmpDir, 'store') });
  try {
    const mdPath = path.join(tmpDir, 'guide.md');
    fs.writeFileSync(
      mdPath,
      [
        '---',
        'title: 剪辑节奏手册',
        'tags: [视频, 剪辑]',
        '---',
        '',
        '# 总纲',
        '黄金三秒原则决定完播率。',
        '',
        '## 节奏控制',
        '```bash',
        '# 这是代码注释，不应切分章节',
        'echo hello',
        '```',
        '每 8 秒制造一次画面变化。',
        '',
        '### 转场细节',
        '使用音效桥接画面切换。',
      ].join('\n'),
      'utf8'
    );

    const ingested = store.ingestLocalMarkdown({
      project: 'video-docs',
      filePath: mdPath,
      tags: ['教程'],
    });
    assert.equal(ingested.source.title, '剪辑节奏手册');
    assert.deepEqual(ingested.source.tags, ['视频', '剪辑', '教程']);
    assert.equal(ingested.segmentCount, 3);

    const segs = store.getSegments({
      project: 'video-docs',
      urlOrPath: mdPath,
    });
    assert.deepEqual(
      segs.segments.map((s) => s.heading),
      ['总纲', '总纲 > 节奏控制', '总纲 > 节奏控制 > 转场细节']
    );
    assert.match(segs.segments[1].content, /# 这是代码注释/);

    const hit = store.search({ project: 'video-docs', query: '音效' });
    assert.equal(hit.results.length, 1);
    assert.equal(hit.results[0].heading, '总纲 > 节奏控制 > 转场细节');
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stdio MCP server end-to-end via spawned src/cli.mjs', async () => {
  const tmpDir = makeTempDir();
  const child = spawn(process.execPath, [CLI_PATH], {
    env: {
      ...process.env,
      MEDIA_MEMORY_HOME: tmpDir,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map();
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });

  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.id !== null && msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  const sendRequest = (id, method, params) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for response to ${method} (id=${id})`));
      }, 5000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    // 1. initialize
    const initResp = await sendRequest(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '0.1.0' },
    });
    assert.equal(initResp.result.protocolVersion, '2024-11-05');
    assert.equal(initResp.result.serverInfo.name, 'media-memory-mcp');

    // Notification (must not crash or emit response)
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`
    );

    // 2. tools/list
    const listResp = await sendRequest(2, 'tools/list', {});
    const modelToolNames = listResp.result.tools
      .filter((t) => !(t._meta?.ui?.visibility?.length === 1 && t._meta.ui.visibility[0] === 'app'))
      .map((t) => t.name)
      .sort();
    assert.deepEqual(modelToolNames, [
      'memory_check_source',
      'memory_get_segments',
      'memory_ingest_local_markdown',
      'memory_list_sources',
      'memory_save_source',
      'memory_scan_project_links',
      'memory_search',
      'open_memory_board',
    ]);
    assert.ok(listResp.result.capabilities === undefined);
    assert.ok(initResp.result.capabilities.resources);

    // 3. tools/call: save -> check -> search -> get_segments -> list_sources
    const saveResp = await sendRequest(3, 'tools/call', {
      name: 'memory_save_source',
      arguments: {
        project: 'e2e-proj',
        urlOrPath: 'https://www.bilibili.com/video/BV1test12345?spm_id_from=333.1',
        title: 'MCP 协议入门',
        summary: '零依赖本地 MCP 服务搭建教程',
        durationSec: 600,
        watchedIntervals: [{ startSec: 0, endSec: 240 }],
        segments: [
          {
            heading: '标准输入输出通信',
            content: 'MCP stdio 通过按行分隔的 JSON-RPC 2.0 消息进行通信。',
            startSec: 0,
            endSec: 240,
            tags: ['MCP', '协议'],
          },
        ],
      },
    });
    assert.equal(saveResp.result.isError, undefined);
    const savedPayload = JSON.parse(saveResp.result.content[0].text);
    assert.equal(savedPayload.source.sourceId, 'bilibili:BV1test12345');

    const checkResp = await sendRequest(4, 'tools/call', {
      name: 'memory_check_source',
      arguments: {
        project: 'e2e-proj',
        urlOrPath: 'https://m.bilibili.com/video/BV1test12345?p=1&vd_source=zzz',
      },
    });
    const checkPayload = JSON.parse(checkResp.result.content[0].text);
    assert.equal(checkPayload.exists, true);
    assert.equal(checkPayload.recommendation, 'inspect_missing_only');
    assert.deepEqual(checkPayload.gap.missingIntervals, [{ startSec: 240, endSec: 600 }]);

    const searchResp = await sendRequest(5, 'tools/call', {
      name: 'memory_search',
      arguments: { project: 'e2e-proj', query: '协议' },
    });
    const searchPayload = JSON.parse(searchResp.result.content[0].text);
    assert.equal(searchPayload.results.length, 1);

    const segResp = await sendRequest(6, 'tools/call', {
      name: 'memory_get_segments',
      arguments: { project: 'e2e-proj', sourceId: 'bilibili:BV1test12345' },
    });
    const segPayload = JSON.parse(segResp.result.content[0].text);
    assert.equal(segPayload.segments.length, 1);

    const listSourcesResp = await sendRequest(7, 'tools/call', {
      name: 'memory_list_sources',
      arguments: { project: 'e2e-proj' },
    });
    const listSourcesPayload = JSON.parse(listSourcesResp.result.content[0].text);
    assert.equal(listSourcesPayload.sources.length, 1);

    // 4. Unknown tool returns JSON-RPC error without crashing
    const errResp = await sendRequest(8, 'tools/call', {
      name: 'memory_nonexistent',
      arguments: {},
    });
    assert.equal(errResp.error.code, -32602);
  } finally {
    rl.close();
    child.stdin.end();
    await new Promise((resolve) => {
      const killTimer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 2000);
      child.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
