import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  BLINDBOX_CODE,
  BLINDBOX_PROJECT,
  VALID_THEMES,
  createMediaMemoryStore,
  normalizeProjectKey,
} from '../src/store.mjs';
import {
  APP_RESOURCE_MIME_TYPE,
  APP_RESOURCE_URI,
  handleJsonRpcMessage,
  handleJsonRpcMessageAsync,
  startStdioMcpServer,
} from '../src/mcp-server.mjs';
import { canonicalizeSource } from '../src/canonical.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'media-memory-app-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('plugin manifest, rules, logo, and single-file UI strictly follow Antigravity & CSP rules', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
  const allowedTopLevel = new Set([
    'name',
    'displayName',
    'description',
    'version',
    'logo',
    'suggestedPrompts',
  ]);
  for (const key of Object.keys(manifest)) {
    assert.ok(allowedTopLevel.has(key), `Unexpected field in plugin.json: ${key}`);
  }
  assert.equal(manifest.name, 'media-memory');
  assert.equal(manifest.displayName, 'Seen It');
  assert.equal(manifest.logo, 'assets/logo.svg');
  assert.equal(Array.isArray(manifest.suggestedPrompts), true);
  assert.equal(manifest.suggestedPrompts.length, 3);

  const logoPath = path.join(REPO_ROOT, manifest.logo);
  assert.ok(fs.existsSync(logoPath));
  const svg = fs.readFileSync(logoPath, 'utf8');
  assert.match(svg, /viewBox="0 0 128 128"/);

  const rulesText = fs.readFileSync(path.join(REPO_ROOT, 'rules/AGENTS.md'), 'utf8');
  assert.equal(rulesText.startsWith('---'), false, 'rules/AGENTS.md must not have frontmatter');
  assert.match(rulesText, /memory_check_source/);
  assert.match(rulesText, /memory_save_source/);
  assert.match(rulesText, /open_memory_board/);

  const mcpCfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'mcp_config.json'), 'utf8'));
  assert.ok(mcpCfg.mcpServers['media-memory']);
  assert.ok(mcpCfg.mcpServers['media-memory'].args[0].includes('${PLUGIN_ROOT}'));

  const html = fs.readFileSync(path.join(REPO_ROOT, 'ui/app.html'), 'utf8');
  assert.ok(Buffer.byteLength(html, 'utf8') < 10 * 1024 * 1024);
  // Zero native select elements (strip HTML/CSS/JS comments before checking)
  const strippedHtml = html.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/<select\b/i.test(strippedHtml), false, 'ui/app.html must not contain native <select>');
  // Zero external CDN script/style/img/font loads
  assert.equal(/<script[^>]+src\s*=/i.test(html), false, 'no external script tags');
  assert.equal(/<link[^>]+href\s*=\s*["']https?:/i.test(html), false, 'no external stylesheet links');
  assert.equal(/<img[^>]+src\s*=\s*["']https?:/i.test(html), false, 'no external images');
  assert.equal(/url\(\s*["']?https?:/i.test(html), false, 'no external CSS urls');
  // Rich Apollo palette preserved verbatim
  assert.match(html, /#EBE6D8/i);
  assert.match(html, /#D79C3B/i);
  assert.match(html, /#3C3A34/i);
  assert.match(html, /#232D30/i);
  assert.match(html, /#2D6E96/i);
  assert.match(html, /#6CE8A4/i);
});

test('store resolves existing projectKey without double hashing, edits tags, deletes, persists theme, and runs blindbox check', () => {
  const tmpDir = makeTempDir();
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  try {
    const saved = store.saveSource({
      project: '/Users/demo/Workspace/FindJob',
      urlOrPath: 'https://www.bilibili.com/video/BV1phase2test',
      title: '第二阶段测试视频',
      summary: '原始摘要备注',
      tags: ['旧标签', '视频'],
      durationSec: 200,
      watchedIntervals: [
        { startSec: 0, endSec: 60 },
        { startSec: 140, endSec: 180 },
      ],
      segments: [
        { heading: '第一段', content: '介绍区间去重原理', startSec: 0, endSec: 60 },
        { heading: '第三段', content: '演示可视化时间轴覆盖', startSec: 140, endSec: 180 },
      ],
    });

    const originalKey = normalizeProjectKey('/Users/demo/Workspace/FindJob');
    assert.equal(saved.projectKey, originalKey);

    // listProjects returns the real directory key
    const projRes = store.listProjects();
    assert.equal(projRes.projects.length, 1);
    assert.equal(projRes.projects[0].projectKey, originalKey);
    assert.equal(projRes.projects[0].videoCount, 1);

    // Using projectKey directly MUST hit existing project instead of hashing twice
    const boardList = store.listSourcesForBoard({ project: originalKey, category: 'video' });
    assert.equal(boardList.projectKey, originalKey);
    assert.equal(boardList.counts.video, 1);
    assert.equal(boardList.sources[0].timeline.missingIntervals.length, 2);
    assert.equal(boardList.sources[0].timeline.coverageRatio, 0.5);

    // updateSource replaces tags cleanly and rebuilds FTS5 + markdown archive
    const updated = store.updateSource({
      project: originalKey,
      sourceId: saved.source.sourceId,
      title: '更新后的标题',
      summary: '更新后的摘要备注',
      tags: ['新标签A', '新标签B'],
    });
    assert.equal(updated.source.title, '更新后的标题');
    assert.deepEqual(updated.source.tags, ['新标签A', '新标签B']);
    assert.match(updated.archiveMarkdown, /更新后的标题/);
    assert.match(updated.archiveMarkdown, /新标签A/);
    assert.equal(updated.archiveMarkdown.includes('旧标签'), false);

    // Search sees new tag across segments and NOT removed tag
    const newHit = store.search({ project: originalKey, query: '新标签A' });
    assert.ok(newHit.results.length >= 1);
    assert.ok(newHit.results.every((r) => r.sourceId === saved.source.sourceId));
    const oldHit = store.search({ project: originalKey, query: '旧标签' });
    assert.equal(oldHit.results.length, 0);

    // Server-side UI preferences persistence (including invalid rejection, lang & tourCompleted)
    assert.equal(store.getUiPreferences().theme, 'apollo');
    assert.equal(store.getUiPreferences().lang, 'zh');
    assert.equal(store.getUiPreferences().tourCompleted, false);
    for (const theme of VALID_THEMES) {
      store.setUiPreferences({ theme });
      assert.equal(store.getUiPreferences().theme, theme);
    }
    store.setUiPreferences({ lang: 'en', tourCompleted: true });
    assert.equal(store.getUiPreferences().theme, VALID_THEMES[VALID_THEMES.length - 1]);
    assert.equal(store.getUiPreferences().lang, 'en');
    assert.equal(store.getUiPreferences().tourCompleted, true);
    assert.throws(() => store.setUiPreferences({ theme: 'invalid-theme' }), TypeError);
    assert.throws(() => store.setUiPreferences({ lang: 'fr' }), TypeError);
    assert.throws(() => store.setUiPreferences({ tourCompleted: 'yes' }), TypeError);
    // .ui-preferences.json must not appear as a project
    assert.equal(store.listProjects().projects.length, 1);

    // Blind box self-check passes all 4 real steps and preserves unrelated entries if project name collides
    const bb = store.runBlindBoxCheck({ code: BLINDBOX_CODE });
    assert.equal(bb.ok, true);
    assert.equal(bb.steps.length, 4);
    assert.ok(bb.steps.every((s) => s.passed));
    store.saveSource({
      project: BLINDBOX_PROJECT,
      urlOrPath: 'https://example.com/user-owned-note',
      title: '用户同名项目记录',
      summary: '清理盲盒时不应被删除',
    });
    const kept = store.clearBlindBoxCheck();
    assert.equal(kept.cleared, true);
    assert.equal(kept.directoryKept, true);
    assert.equal(kept.remainingSources, 1);

    // Deleting user entry then clearing removes directory cleanly
    store.deleteSource({
      project: normalizeProjectKey(BLINDBOX_PROJECT),
      sourceId: store.listSources({ project: BLINDBOX_PROJECT }).sources[0].sourceId,
    });
    const cleared = store.clearBlindBoxCheck();
    assert.equal(cleared.cleared, true);
    assert.equal(cleared.directoryKept, false);
    assert.equal(store.listProjects().projects.length, 1);

    // Empty search with projectKey does not double-hash returned key
    const emptySearch = store.search({ project: originalKey, query: '' });
    assert.equal(emptySearch.projectKey, originalKey);

    // install-plugin.mjs refuses dangerous --target=. pointing at repo root
    assert.throws(() => {
      execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/install-plugin.mjs'), `--target=${REPO_ROOT}`], {
        stdio: 'pipe',
        timeout: 5000,
      });
    });

    // deleteSource removes DB rows, FTS index, and archive markdown
    const del = store.deleteSource({ project: originalKey, sourceId: saved.source.sourceId });
    assert.equal(del.deleted, true);
    assert.equal(del.archiveRemoved, true);
    assert.equal(fs.existsSync(saved.archivePath), false);
    assert.equal(store.search({ project: originalKey, query: '新标签A' }).results.length, 0);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('MCP server exposes resources, open_memory_board entrypoints, and app-only visibility tools', () => {
  const tmpDir = makeTempDir();
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  try {
    const initResp = handleJsonRpcMessage(store, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {},
    });
    assert.ok(initResp.result.capabilities.tools);
    assert.ok(initResp.result.capabilities.resources);

    const resList = handleJsonRpcMessage(store, {
      jsonrpc: '2.0',
      id: 2,
      method: 'resources/list',
      params: {},
    });
    const appRes = resList.result.resources.find((r) => r.uri === APP_RESOURCE_URI);
    assert.ok(appRes);
    assert.equal(appRes.mimeType, APP_RESOURCE_MIME_TYPE);

    const resRead = handleJsonRpcMessage(store, {
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: APP_RESOURCE_URI },
    });
    assert.equal(resRead.result.contents[0].mimeType, APP_RESOURCE_MIME_TYPE);
    assert.match(resRead.result.contents[0].text, /ui\/initialize/);

    const toolsResp = handleJsonRpcMessage(store, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/list',
      params: {},
    });
    const tools = toolsResp.result.tools;
    const openTool = tools.find((t) => t.name === 'open_memory_board');
    assert.ok(openTool);
    assert.equal(openTool._meta.ui.resourceUri, APP_RESOURCE_URI);
    assert.deepEqual(openTool._meta['com.google.antigravity/ui'].entrypoints, [
      { type: 'aux_pane', title: 'Seen It' },
      { type: 'global', title: 'Seen It' },
    ]);

    const appOnlyNames = [
      'app_list_projects',
      'app_list_sources',
      'app_get_source_detail',
      'app_update_source',
      'app_delete_source',
      'app_get_preferences',
      'app_set_preferences',
      'app_run_blindbox_check',
      'app_clear_blindbox_check',
      'app_get_stats',
      'app_scan_project',
      'app_list_candidate_projects',
      'app_scan_projects_batch',
      'app_open_local_file',
      'app_pick_folder',
      'app_check_update',
    ];
    for (const name of appOnlyNames) {
      const t = tools.find((x) => x.name === name);
      assert.ok(t, `Missing tool ${name}`);
      assert.deepEqual(t._meta.ui.visibility, ['app']);
    }

    // Empty {} launch works even when store has no projects yet
    const emptyOpen = handleJsonRpcMessage(store, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'open_memory_board', arguments: {} },
    });
    assert.equal(emptyOpen.result.isError, undefined);
    assert.deepEqual(emptyOpen.result.structuredContent.projects, []);

    // Persist preference via app tool
    handleJsonRpcMessage(store, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'app_set_preferences', arguments: { theme: 'mint' } },
    });
    const prefsResp = handleJsonRpcMessage(store, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'app_get_preferences', arguments: {} },
    });
    assert.equal(prefsResp.result.structuredContent.theme, 'mint');

    // app_open_local_file opens archived local file safely via injected opener and rejects non-file URLs
    const tempDoc = path.join(tmpDir, 'demo-note.md');
    fs.writeFileSync(tempDoc, '# hello\nworld\n', 'utf8');
    const savedDoc = store.saveSource({
      project: 'open-test',
      urlOrPath: tempDoc,
      title: '可打开本地文档',
    });
    const savedWeb = store.saveSource({
      project: 'open-test',
      urlOrPath: 'https://example.com/article',
      title: '网页条目',
    });
    const opened = [];
    const openOk = handleJsonRpcMessage(
      store,
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: {
          name: 'app_open_local_file',
          arguments: { project: savedDoc.projectKey, sourceId: savedDoc.source.sourceId },
        },
      },
      { openFileFn: (p, rev) => opened.push({ p, rev }) }
    );
    assert.equal(openOk.result.isError, undefined);
    assert.equal(openOk.result.structuredContent.opened, true);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].p, tempDoc);

    const openWebErr = handleJsonRpcMessage(
      store,
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'app_open_local_file',
          arguments: { project: savedWeb.projectKey, sourceId: savedWeb.source.sourceId },
        },
      },
      { openFileFn: () => {} }
    );
    assert.equal(openWebErr.result.isError, true);

    // Missing resource returns -32002
    const badRes = handleJsonRpcMessage(store, {
      jsonrpc: '2.0',
      id: 8,
      method: 'resources/read',
      params: { uri: 'ui://media-memory/missing.html' },
    });
    assert.equal(badRes.error.code, -32002);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('stats tracking counts real hits, deduplicates avoided sources, ignores blindbox, and PreInvocation hook stays silent unless URL matches', () => {
  const tmpDir = makeTempDir();
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  const hookPath = path.join(REPO_ROOT, 'hooks', 'pre-invocation.mjs');
  const hooksCfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'hooks.json'), 'utf8'));
  assert.ok(hooksCfg['media-memory-pre-check'].PreInvocation.length === 1);

  try {
    const project = '/Users/demo/Workspace/StatsProj';
    const url = 'https://www.bilibili.com/video/BV1statsDemo';
    store.saveSource({
      project,
      urlOrPath: url,
      title: '统计测试视频',
      summary: '用于核验真实省 Token 统计。',
      durationSec: 300,
      watchedIntervals: [{ startSec: 0, endSec: 120 }],
      segments: [{ heading: '开场', content: '一段用于估算字数的内容。', startSec: 0, endSec: 120 }],
    });

    // Blindbox self-check must NOT pollute real stats
    store.runBlindBoxCheck({ code: BLINDBOX_CODE });
    assert.equal(store.getStats().hits, 0);

    // Two checkSource hits on the same URL deduplicate avoidedCount = 1, accumulate hits = 2 & videoSec = 240
    store.checkSource({ project, urlOrPath: url, durationSec: 300 });
    store.checkSource({ project, urlOrPath: `${url}?spm_id_from=333.1`, durationSec: 300 });
    const stats = store.getStats({ project });
    assert.equal(stats.hits, 2);
    assert.equal(stats.avoidedCount, 1);
    assert.equal(stats.avoidedVideoSec, 240);
    assert.ok(stats.estimatedTokensSaved >= 360);

    // Search hit adds to hits & tokens
    store.search({ project, query: '统计' });
    const afterSearch = store.getStats({ project });
    assert.equal(afterSearch.hits, 3);
    assert.ok(afterSearch.estimatedTokensSaved > stats.estimatedTokensSaved);

    // PreInvocation hook: no URL -> {}
    const runHook = (payload) =>
      JSON.parse(
        execFileSync(process.execPath, [hookPath], {
          input: JSON.stringify(payload),
          env: { ...process.env, MEDIA_MEMORY_HOME: tmpDir },
          encoding: 'utf8',
          timeout: 5000,
        })
      );

    assert.deepEqual(runHook({ invocationNum: 0, lastUserInput: '帮我写一个冒泡排序', workspacePaths: [project] }), {});
    // PreInvocation hook: invocationNum > 0 -> {} even with URL
    assert.deepEqual(runHook({ invocationNum: 1, lastUserInput: `看看 ${url}`, workspacePaths: [project] }), {});
    // PreInvocation hook: unknown URL -> {}
    assert.deepEqual(
      runHook({ invocationNum: 0, lastUserInput: '看看 https://example.com/never-seen', workspacePaths: [project] }),
      {}
    );
    // PreInvocation hook: known URL -> valid injectSteps systemMessage AND must not inflate stats
    const injected = runHook({
      invocationNum: 0,
      lastUserInput: `帮我总结后半段 ${url}?vd_source=abc`,
      workspacePaths: [project],
    });
    assert.ok(Array.isArray(injected.injectSteps));
    assert.equal(injected.injectSteps.length, 1);
    assert.match(injected.injectSteps[0].systemMessage.systemMessage, /统计测试视频/);
    assert.match(injected.injectSteps[0].systemMessage.systemMessage, /02:00–05:00/);
    assert.equal(store.getStats({ project }).hits, 3);

    // PreInvocation hook: conversational recall without URL triggers lightweight reminder only for non-empty project
    for (const prompt of ['我之前看过的那个视频讲了什么？', '昨天发给你的那个视频怎么说的？']) {
      const recallHint = runHook({
        invocationNum: 0,
        lastUserInput: prompt,
        workspacePaths: [project],
      });
      assert.ok(Array.isArray(recallHint.injectSteps), `Expected recall hint for: ${prompt}`);
      assert.match(recallHint.injectSteps[0].systemMessage.systemMessage, /memory_search/);
    }
    assert.equal(store.getStats({ project }).hits, 3);

    // Empty project stays completely silent even on recall phrasing
    assert.deepEqual(
      runHook({
        invocationNum: 0,
        lastUserInput: '我之前看过的那个视频讲了什么？',
        workspacePaths: ['/Users/demo/Workspace/EmptyProj'],
      }),
      {}
    );
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanProjectLinks discovers media links, short-links, PDFs, and custom dot-dirs while skipping textures and node_modules', () => {
  const tmpDir = makeTempDir();
  const storeDir = path.join(tmpDir, 'store');
  const projDir = path.join(tmpDir, 'sample-proj');
  const store = createMediaMemoryStore({ baseDir: storeDir });
  try {
    fs.mkdirSync(path.join(projDir, 'notes'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '.findjob'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'textures'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'node_modules/pkg'), { recursive: true });

    fs.writeFileSync(
      path.join(projDir, 'notes/refs.md'),
      [
        '# 项目参考',
        '- 视频：https://www.bilibili.com/video/BV1scanTest1?spm_id_from=333.1',
        '- 推文：https://x.com/demo/status/9988776655?s=20',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(projDir, '.findjob/channels.md'),
      [
        '- B站短链：https://b23.tv/demoShort1',
        '- 小红书短链：https://xhslink.cn/o/demoShort2',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(path.join(projDir, '.findjob/resume.pdf'), 'fake-pdf');
    fs.writeFileSync(path.join(projDir, 'textures/albedo.png'), 'fake-png');
    fs.writeFileSync(path.join(projDir, 'notes/clip.mp4'), 'fake-mp4');
    fs.writeFileSync(
      path.join(projDir, 'node_modules/pkg/doc.md'),
      'https://www.youtube.com/watch?v=ignoredNode',
      'utf8'
    );

    const first = store.scanProjectLinks({ project: projDir, includeVideos: true, includePdfs: true });
    assert.equal(first.discoveredLinks, 4);
    assert.equal(first.addedLinks, 4);
    assert.equal(first.discoveredVideos, 1);
    assert.equal(first.addedVideos, 1);
    assert.equal(first.discoveredPdfs, 1);
    assert.equal(first.addedPdfs, 1);
    assert.equal(first.truncated, false);
    assert.equal(store.listSources({ project: projDir }).sources.length, 6);

    // Re-scan is idempotent and skips already archived entries
    const second = store.scanProjectLinks({ project: projDir, includeVideos: true, includePdfs: true });
    assert.equal(second.addedLinks, 0);
    assert.equal(second.addedVideos, 0);
    assert.equal(second.addedPdfs, 0);
    assert.equal(second.skippedExisting, 6);

    // registerWorkspace + listCandidateProjects + scanProjectsBatch work without touching real HOME
    const extraParent = path.join(tmpDir, 'ws-parent');
    const wsB = path.join(extraParent, 'proj-two');
    fs.mkdirSync(wsB, { recursive: true });
    fs.writeFileSync(path.join(wsB, 'todo.md'), 'See https://youtu.be/batchDemo01\n', 'utf8');
    const wsSeen = path.join(tmpDir, 'seen-only');
    fs.mkdirSync(wsSeen, { recursive: true });
    store.registerWorkspace(wsSeen);

    const cand = store.listCandidateProjects({ extraRoots: [extraParent] }).candidates;
    assert.ok(cand.some((c) => c.rootPath === projDir && c.group === 'connected'));
    assert.ok(cand.some((c) => c.rootPath === wsSeen && c.group === 'seen'));
    assert.ok(cand.some((c) => c.rootPath === wsB && c.group === 'suggested'));

    const batch = store.scanProjectsBatch({ projects: [{ rootDir: wsB }], includeVideos: true, includePdfs: true });
    assert.equal(batch.totals.projects, 1);
    assert.equal(batch.totals.addedLinks, 1);

    // Real file mtime is preserved instead of "today"
    const oldDoc = path.join(wsB, 'archive-2024.md');
    fs.writeFileSync(oldDoc, 'Old link https://www.bilibili.com/video/BV1oldDate2024\n', 'utf8');
    const oldTime = new Date('2024-03-15T10:20:30.000Z');
    fs.utimesSync(oldDoc, oldTime, oldTime);
    const oldPdf = path.join(wsB, 'report-2024.pdf');
    fs.writeFileSync(oldPdf, 'fake-old-pdf', 'utf8');
    fs.utimesSync(oldPdf, oldTime, oldTime);

    store.scanProjectLinks({ project: wsB, includeVideos: true, includePdfs: true });
    const oldCheck = store.checkSource({ project: wsB, urlOrPath: 'https://www.bilibili.com/video/BV1oldDate2024', trackStats: false });
    assert.equal(oldCheck.source.updatedAt.slice(0, 10), '2024-03-15');
    const pdfCheck = store.checkSource({ project: wsB, urlOrPath: oldPdf, trackStats: false });
    assert.equal(pdfCheck.source.updatedAt.slice(0, 10), '2024-03-15');

    // Opt-in GitHub repo scanning: skipped by default, clean owner/repo only when enabled
    const ghDoc = path.join(wsB, 'repos.md');
    fs.writeFileSync(
      ghDoc,
      [
        'Clean repo: https://github.com/sptang2027/seen-it?tab=readme-ov-file',
        'Issue noise: https://github.com/sptang2027/seen-it/issues/12',
        'Pricing page: https://github.com/pricing/plans',
      ].join('\n'),
      'utf8'
    );
    const ghOff = store.scanProjectLinks({ project: wsB, includeVideos: false, includePdfs: false, includeGithub: false });
    assert.equal(ghOff.addedGithub, 0);
    const ghOn = store.scanProjectLinks({ project: wsB, includeVideos: false, includePdfs: false, includeGithub: true });
    assert.equal(ghOn.discoveredGithub, 1);
    assert.equal(ghOn.addedGithub, 1);
    const ghHit = store.checkSource({ project: wsB, urlOrPath: 'https://github.com/sptang2027/seen-it', trackStats: false });
    assert.equal(ghHit.exists, true);

    // Per-entry date headings override today's file mtime
    const logDoc = path.join(wsB, 'daily-log.md');
    fs.writeFileSync(
      logDoc,
      [
        '# Log',
        '## 2025-07-04（1 条）',
        '- `09:30` [Demo](https://www.youtube.com/watch?v=dateHead001)',
      ].join('\n'),
      'utf8'
    );
    store.scanProjectLinks({ project: wsB, includeVideos: false, includePdfs: false });
    const logCheck = store.checkSource({ project: wsB, urlOrPath: 'https://www.youtube.com/watch?v=dateHead001', trackStats: false });
    assert.equal(logCheck.source.updatedAt.slice(0, 10), '2025-07-04');
    // Scanned placeholder entry must recommend fetch_new and not inflate stats until analyzed
    assert.equal(logCheck.recommendation, 'fetch_new');
    const beforeHits = store.getStats({ project: wsB }).hits;
    store.checkSource({ project: wsB, urlOrPath: 'https://www.youtube.com/watch?v=dateHead001', trackStats: true });
    assert.equal(store.getStats({ project: wsB }).hits, beforeHits);

    // Dedicated note with 1-2 links + rich body (>= 160 chars) imports real title/summary/chapters and returns reuse_memory
    const richNote = path.join(wsB, 'tp-demo.md');
    fs.writeFileSync(
      richNote,
      [
        '---',
        'title: 零基础用 AI 指挥 Blender 搭 3D 片场实战',
        'quickPitch: 通过本地剧本 + Blender 3D 场景 + 云端 GPU 渲染稳定角色形象，适合长期系列制作。',
        'sourceUrl: https://www.youtube.com/watch?v=richNote001',
        '---',
        '',
        '# 零基础用 AI 指挥 Blender 搭 3D 片场实战',
        '',
        '## 核心思路与背景',
        '这份笔记记录了如何用结构化脚本替代纯随机抽卡，先在 Blender 里建立固定摄像机与角色骨骼，再结合云端 GPU 批量输出高分辨率镜头，大幅减少画面抖动与角色脸部崩坏。',
        '',
        '## 可复用流程清单',
        '第一步整理分镜脚本与镜头参数，第二步导出场景工程并交给云端渲染队列执行，第三步回收成片并做音画合成与字幕校对。整套流程可沉淀为跨项目模板长期复用，每次只替换场景资产与台词。',
      ].join('\n'),
      'utf8'
    );
    // Digest doc with >= 3 links must remain placeholder
    const digestDoc = path.join(wsB, 'digest-list.md');
    fs.writeFileSync(
      digestDoc,
      [
        '# 每日链接汇总',
        '- sourceUrl: https://www.youtube.com/watch?v=digestOne01',
        '- https://www.youtube.com/watch?v=digestTwo02',
        '- https://www.youtube.com/watch?v=digestThr03',
        '以上只是收集的链接列表，还没有单独分析正文要点。'.repeat(6),
      ].join('\n'),
      'utf8'
    );
    store.scanProjectLinks({ project: wsB, includeVideos: false, includePdfs: false });
    const richHit = store.checkSource({ project: wsB, urlOrPath: 'https://www.youtube.com/watch?v=richNote001', trackStats: false });
    assert.equal(richHit.recommendation, 'reuse_memory');
    assert.equal(richHit.source.title, '零基础用 AI 指挥 Blender 搭 3D 片场实战');
    assert.equal(richHit.source.metadata.archivedFromDoc, true);
    assert.ok(!richHit.source.metadata.isPlaceholder);
    const richDetail = store.getSourceDetail({ project: wsB, sourceId: richHit.source.sourceId });
    assert.ok(richDetail.segments.length >= 2);

    const digestHit = store.checkSource({ project: wsB, urlOrPath: 'https://www.youtube.com/watch?v=digestOne01', trackStats: false });
    assert.equal(digestHit.recommendation, 'fetch_new');
    assert.equal(digestHit.source.metadata.isPlaceholder, true);
    assert.ok(!/^sourceUrl:/i.test(digestHit.source.title));
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('legacy raw file:// URLs migrate safely on openDb when source_id matches', () => {
  const tmpDir = makeTempDir('media-memory-legacy-url-');
  let store = createMediaMemoryStore({ baseDir: tmpDir });
  try {
    const project = 'legacy-url-proj';
    const rawFile = path.join(tmpDir, 'note#1?v=2%ok.md');
    fs.writeFileSync(rawFile, '# Legacy\ncontent', 'utf8');
    const expected = canonicalizeSource(rawFile);
    store.saveSource({
      project,
      urlOrPath: rawFile,
      title: 'Legacy note',
      summary: 'Contains special chars',
      segments: [{ heading: 'H1', content: 'Body' }],
    });
    store.close();

    // Downgrade canonical_url to raw unencoded file:// format inside SQLite
    const projectKey = normalizeProjectKey(project);
    const dbPath = path.join(tmpDir, projectKey, 'index.sqlite');
    const rawDb = new DatabaseSync(dbPath);
    rawDb
      .prepare('UPDATE sources SET canonical_url = ? WHERE source_id = ?')
      .run(`file://${path.resolve(rawFile)}`, expected.sourceId);
    // Also insert a mismatched row whose source_id does not match the raw path
    rawDb
      .prepare(`
        INSERT INTO sources (
          source_id, project_key, platform, platform_id, canonical_url,
          title, summary, tags_json, duration_sec, watched_json,
          archive_path, metadata_json, created_at, updated_at
        ) VALUES (?, ?, 'local', 'mismatch1', ?, 'Mismatch', '', '[]', NULL, '[]', '', '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `)
      .run('local:mismatch1', projectKey, `file://${path.resolve(rawFile)}`);
    rawDb.close();

    store = createMediaMemoryStore({ baseDir: tmpDir });
    const migrated = store.getSourceDetail({ project, sourceId: expected.sourceId });
    assert.equal(migrated.source.canonicalUrl, pathToFileURL(path.resolve(rawFile)).href);
    const untouched = store.getSourceDetail({ project, sourceId: 'local:mismatch1' });
    assert.equal(untouched.source.canonicalUrl, `file://${path.resolve(rawFile)}`);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('corrupt .project-roots.json is backed up before rewrite and leaves no lock file', () => {
  const tmpDir = makeTempDir('media-memory-roots-lock-');
  const wsDir = path.join(tmpDir, 'my-proj');
  fs.mkdirSync(wsDir, { recursive: true });
  const rootsPath = path.join(tmpDir, '.project-roots.json');
  fs.writeFileSync(rootsPath, '{broken json', 'utf8');
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  try {
    const ws = store.registerWorkspace(wsDir);
    assert.ok(ws && ws.projectKey);
    const files = fs.readdirSync(tmpDir);
    assert.ok(files.some((f) => f.startsWith('.project-roots.json.corrupt-') && f.endsWith('.bak')));
    assert.ok(!files.includes('.project-roots.json.lock'));
    assert.ok(!files.includes('.project-names.json.lock'));
    const parsed = JSON.parse(fs.readFileSync(rootsPath, 'utf8'));
    assert.equal(parsed[ws.projectKey], path.resolve(wsDir));
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('JSON-RPC batch executes real async app_check_update/app_pick_folder and reports open errors', async () => {
  const tmpDir = makeTempDir('media-memory-async-rpc-');
  const pickedDir = path.join(tmpDir, 'picked');
  fs.mkdirSync(pickedDir, { recursive: true });
  const sampleFile = path.join(tmpDir, 'doc.md');
  fs.writeFileSync(sampleFile, '# Doc\n', 'utf8');
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  const saved = store.saveSource({
    project: 'async-proj',
    urlOrPath: sampleFile,
    title: 'Doc',
    summary: 'Open test',
    segments: [{ heading: 'S', content: 'C' }],
  });

  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', (c) => chunks.push(c));
  const server = startStdioMcpServer({
    store,
    input,
    output,
    pickFolderFn: async () => ({ supported: true, cancelled: false, path: pickedDir }),
    checkUpdateFn: async () => ({
      status: 'update_available',
      currentVersion: '0.3.0',
      latestVersion: '0.4.0',
      hasUpdate: true,
      repoUrl: 'https://github.com/sptang2027/seen-it',
      notes: 'Batch async test',
    }),
    openFileFn: async () => {
      throw new Error('launcher boom');
    },
  });

  try {
    const batchReq = [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'app_check_update', arguments: {} } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'app_pick_folder', arguments: {} } },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'app_open_local_file', arguments: { project: 'async-proj', sourceId: saved.source.sourceId } },
      },
    ];
    input.write(`${JSON.stringify(batchReq)}\n`);
    await new Promise((r) => setTimeout(r, 80));
    const line = Buffer.concat(chunks).toString('utf8').trim();
    const responses = JSON.parse(line);
    assert.equal(responses.length, 3);
    assert.equal(responses[0].result.structuredContent.status, 'update_available');
    assert.equal(responses[1].result.structuredContent.path, pickedDir);
    assert.equal(responses[2].result.isError, true);
    assert.match(responses[2].result.content[0].text, /launcher boom/);

    // Direct handleJsonRpcMessageAsync also rejects non-object arguments cleanly
    const badArgs = await handleJsonRpcMessageAsync(
      store,
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'app_check_update', arguments: 'bad' } },
      {}
    );
    assert.equal(badArgs.result.isError, true);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanProjectsBatch reports skippedProjectsCount when more than 30 projects are passed', () => {
  const tmpDir = makeTempDir('media-memory-batch-cap-');
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  try {
    const projects = Array.from({ length: 32 }, (_, i) => ({
      rootDir: path.join(tmpDir, `missing-proj-${i}`),
    }));
    const res = store.scanProjectsBatch({ projects, includeVideos: false, includePdfs: false });
    assert.equal(res.results.length, 30);
    assert.equal(res.totals.requestedProjects, 32);
    assert.equal(res.totals.skippedProjectsCount, 2);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('public URLs share read-only across projects while private local files and placeholders stay isolated', () => {
  const tmpDir = makeTempDir('media-memory-cross-proj-');
  const secretFile = path.join(tmpDir, 'private-resume.md');
  fs.writeFileSync(secretFile, '# 私密简历\n保密内容 CROSS_SECRET_TOKEN\n', 'utf8');
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  const hookPath = path.join(REPO_ROOT, 'hooks', 'pre-invocation.mjs');
  try {
    const projA = 'proj-a-source';
    const projB = 'proj-b-empty';
    const projAKey = normalizeProjectKey(projA);
    const projBKey = normalizeProjectKey(projB);
    const videoUrl = 'https://www.bilibili.com/video/BV1crossShare99';
    const githubUrl = 'https://github.com/sptang2027/seen-it';
    const placeholderUrl = 'https://www.youtube.com/watch?v=crossPh001';

    store.saveSource({
      project: projA,
      urlOrPath: videoUrl,
      title: '跨项目共享 B站视频',
      summary: 'CROSS_PUBLIC_VIDEO 总结内容',
      durationSec: 300,
      watchedIntervals: [{ startSec: 0, endSec: 120 }],
      segments: [{ heading: '要点', content: 'CROSS_PUBLIC_VIDEO 详细拆解', startSec: 0, endSec: 120 }],
    });
    store.saveSource({
      project: projA,
      urlOrPath: githubUrl,
      title: 'Seen It 开源仓库',
      summary: 'CROSS_PUBLIC_REPO 本地优先媒体记忆',
      segments: [{ heading: 'README', content: 'CROSS_PUBLIC_REPO 说明' }],
    });
    store.saveSource({
      project: projA,
      urlOrPath: secretFile,
      title: '私密简历文档',
      summary: 'CROSS_SECRET_TOKEN 不可跨项目共享',
      segments: [{ heading: '保密', content: 'CROSS_SECRET_TOKEN' }],
    });
    store.saveSource({
      project: projA,
      urlOrPath: placeholderUrl,
      title: '占位链接',
      summary: '尚未分析',
      metadata: { isPlaceholder: true },
      segments: [{ heading: '来源', content: 'CROSS_PLACEHOLDER_TOKEN' }],
    });

    // Default remains strictly isolated
    assert.equal(store.checkSource({ project: projB, urlOrPath: videoUrl, trackStats: false }).exists, false);

    // Cross-project check hits public video & GitHub repo without creating projB folder
    const crossVid = store.checkSource({
      project: projB,
      urlOrPath: `${videoUrl}?spm_id_from=333.1`,
      trackStats: false,
      includeOtherProjects: true,
    });
    assert.equal(crossVid.exists, true);
    assert.equal(crossVid.crossProject, true);
    assert.equal(crossVid.matchedProjectKey, projAKey);
    assert.equal(crossVid.recommendation, 'inspect_missing_only');
    assert.equal(fs.existsSync(path.join(tmpDir, projBKey)), false);

    const crossGh = store.checkSource({
      project: projB,
      urlOrPath: githubUrl,
      trackStats: false,
      includeOtherProjects: true,
    });
    assert.equal(crossGh.exists, true);
    assert.equal(crossGh.crossProject, true);

    // Local private file and placeholder never leak across projects
    assert.equal(
      store.checkSource({ project: projB, urlOrPath: secretFile, trackStats: false, includeOtherProjects: true }).exists,
      false
    );
    assert.equal(
      store.checkSource({ project: projB, urlOrPath: placeholderUrl, trackStats: false, includeOtherProjects: true }).exists,
      false
    );

    // Cross-project search returns public video only, excludes private local file & placeholder
    const pubSearch = store.search({ project: projB, query: 'CROSS_PUBLIC_VIDEO', includeOtherProjects: true, trackStats: false });
    assert.equal(pubSearch.crossProjectIncluded, true);
    assert.equal(pubSearch.results.length, 1);
    assert.equal(pubSearch.results[0].crossProject, true);
    assert.equal(pubSearch.results[0].sourceProjectKey, projAKey);

    const secretSearch = store.search({ project: projB, query: 'CROSS_SECRET_TOKEN', includeOtherProjects: true, trackStats: false });
    assert.equal(secretSearch.results.length, 0);

    const phSearch = store.search({ project: projB, query: 'CROSS_PLACEHOLDER_TOKEN', includeOtherProjects: true, trackStats: false });
    assert.equal(phSearch.results.length, 0);

    // PreInvocation hook checks across projects for pasted public URLs and explicit cross-project recall
    const runHook = (payload) =>
      JSON.parse(
        execFileSync(process.execPath, [hookPath], {
          input: JSON.stringify(payload),
          env: { ...process.env, MEDIA_MEMORY_HOME: tmpDir },
          encoding: 'utf8',
          timeout: 5000,
        })
      );

    const hookUrlHit = runHook({
      invocationNum: 0,
      lastUserInput: `帮我看看这个视频 ${videoUrl}`,
      workspacePaths: [projB],
    });
    assert.ok(Array.isArray(hookUrlHit.injectSteps));
    assert.match(hookUrlHit.injectSteps[0].systemMessage.systemMessage, new RegExp(projAKey));
    assert.match(hookUrlHit.injectSteps[0].systemMessage.systemMessage, /02:00–05:00/);

    const hookCrossRecall = runHook({
      invocationNum: 0,
      lastUserInput: '我在别的项目看过的那个视频讲了啥？',
      workspacePaths: [projB],
    });
    assert.ok(Array.isArray(hookCrossRecall.injectSteps));
    assert.match(hookCrossRecall.injectSteps[0].systemMessage.systemMessage, /includeOtherProjects/);

    // Plain recall in empty project without mentioning other projects stays silent
    const hookSilent = runHook({
      invocationNum: 0,
      lastUserInput: '我之前看过的那个视频讲了啥？',
      workspacePaths: [projB],
    });
    assert.deepEqual(hookSilent, {});

    // Explicit prohibition or meta-discussion must NOT trigger cross-project search
    const hookForbidden = runHook({
      invocationNum: 0,
      lastUserInput: '不要跨项目检索 CROSS_PUBLIC_VIDEO',
      workspacePaths: [projB],
    });
    assert.deepEqual(hookForbidden, {});

    const hookMeta = runHook({
      invocationNum: 0,
      lastUserInput: '我们来讨论跨项目共享的设计方案',
      workspacePaths: [projB],
    });
    assert.deepEqual(hookMeta, {});

    // Private IPv6 / IPv4 / internal host / non-whitelisted docs must NEVER share across projects
    const privateUrls = [
      'http://[fd12:3456::1]/internal',
      'http://192.168.1.5/doc',
      'https://docs.internal.company.com/secret',
      'https://feishu.cn/docx/private123',
    ];
    for (const [idx, pu] of privateUrls.entries()) {
      store.saveSource({
        project: projA,
        urlOrPath: pu,
        title: `私有地址 ${idx}`,
        summary: `PRIVATE_NET_TOKEN_${idx}`,
        segments: [{ heading: '内网', content: `PRIVATE_NET_TOKEN_${idx}` }],
      });
      assert.equal(
        store.checkSource({ project: projB, urlOrPath: pu, trackStats: false, includeOtherProjects: true }).exists,
        false,
        `Private URL must not share across projects: ${pu}`
      );
      const privSearch = store.search({
        project: projB,
        query: `PRIVATE_NET_TOKEN_${idx}`,
        includeOtherProjects: true,
        trackStats: false,
      });
      assert.equal(privSearch.results.length, 0);
    }

    // Entries imported from local Markdown notes (archivedFromDoc) must NOT leak across projects even on YouTube URLs
    const docNoteVideoUrl = 'https://www.youtube.com/watch?v=localNoteLeak1';
    store.saveSource({
      project: projA,
      urlOrPath: docNoteVideoUrl,
      title: '本地私密选题卡',
      summary: 'ARCHIVED_FROM_DOC_SECRET',
      metadata: { archivedFromDoc: true, discoveredFrom: 'private/topic.md' },
      segments: [{ heading: '私有', content: 'ARCHIVED_FROM_DOC_SECRET' }],
    });
    assert.equal(
      store.checkSource({ project: projB, urlOrPath: docNoteVideoUrl, trackStats: false, includeOtherProjects: true }).exists,
      false
    );
    assert.equal(
      store.search({ project: projB, query: 'ARCHIVED_FROM_DOC_SECRET', includeOtherProjects: true, trackStats: false }).results.length,
      0
    );

    // Local placeholder in project C should fall back to complete public analysis in project A
    const projC = 'proj-c-placeholder';
    store.saveSource({
      project: projC,
      urlOrPath: videoUrl,
      title: '本地占位',
      summary: '占位内容',
      metadata: { isPlaceholder: true },
      segments: [{ heading: '来源', content: '占位' }],
    });
    const fallbackHit = store.checkSource({
      project: projC,
      urlOrPath: videoUrl,
      trackStats: false,
      includeOtherProjects: true,
    });
    assert.equal(fallbackHit.exists, true);
    assert.equal(fallbackHit.crossProject, true);
    assert.equal(fallbackHit.matchedProjectKey, projAKey);

    // SQL pre-filter ensures many local private docs do NOT crowd out a matching public video
    const crowdProject = 'proj-crowd-docs';
    for (let i = 0; i < 15; i += 1) {
      const df = path.join(tmpDir, `crowd-${i}.md`);
      fs.writeFileSync(df, `# Local ${i}\nCROWD_SHARED_KEY local doc ${i}\n`, 'utf8');
      store.saveSource({
        project: crowdProject,
        urlOrPath: df,
        title: `CROWD_SHARED_KEY 本地文档 ${i}`,
        summary: 'CROWD_SHARED_KEY 私有内容',
        segments: [{ heading: 'H', content: `CROWD_SHARED_KEY local ${i}` }],
      });
    }
    store.saveSource({
      project: crowdProject,
      urlOrPath: 'https://www.bilibili.com/video/BV1crowdPub01',
      title: 'CROWD_SHARED_KEY 公开视频',
      summary: '公开教程',
      segments: [{ heading: '教程', content: 'CROWD_SHARED_KEY 公开视频内容' }],
    });
    const crowdSearch = store.search({
      project: projB,
      query: 'CROWD_SHARED_KEY',
      limit: 3,
      includeOtherProjects: true,
      trackStats: false,
    });
    assert.equal(crowdSearch.results.length, 1);
    assert.equal(crowdSearch.results[0].sourceId, 'bilibili:BV1crowdPub01');

    // Cross-project read-only checks never create projB directory
    assert.equal(fs.existsSync(path.join(tmpDir, projBKey)), false);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('image reference cards stay project-isolated, weibo shares cross-project, and hook recalls reference image prompts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-mem-img-ref-'));
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  const hookPath = path.join(REPO_ROOT, 'hooks', 'pre-invocation.mjs');
  try {
    const projA = 'proj-img-a';
    const projB = 'proj-img-b';
    const imgPath = path.join(tmpDir, 'retro-palette-ref.jpg');
    fs.writeFileSync(imgPath, 'fake-img');

    store.saveSource({
      project: projA,
      urlOrPath: imgPath,
      title: '复古未来主义橙青配色参考图',
      summary: '高明度中世纪胶印橙青撞色，带 CRT 斜角电视外壳。',
      tags: ['复古未来', '配色参考'],
      segments: [{ heading: '视觉要点', content: '橙青撞色 + 纸张微噪点 + 1960s 花字。' }],
    });

    store.saveSource({
      project: projA,
      urlOrPath: 'https://weibo.com/1234567890/XyZ98765',
      title: '复古未来主义海报微博',
      summary: '微博设计参考帖',
      tags: ['复古未来'],
      segments: [{ heading: '要点', content: '太空时代几何排版。' }],
    });

    const boardA = store.listSourcesForBoard({ project: projA, category: 'image' });
    assert.equal(boardA.counts.image, 1);
    assert.equal(boardA.sources.length, 1);
    assert.equal(boardA.sources[0].category, 'image');
    assert.equal(boardA.sources[0].metadata.localMediaType, 'image');

    const projects = store.listProjects().projects;
    const metaA = projects.find((p) => p.label === projA || p.projectKey.startsWith('proj-img-a-'));
    assert.equal(metaA.imageCount, 1);

    // Local reference images must NOT leak across projects
    const crossImg = store.checkSource({
      project: projB,
      urlOrPath: imgPath,
      includeOtherProjects: true,
      trackStats: false,
    });
    assert.equal(crossImg.exists, false);

    // Weibo posts ARE eligible for read-only cross-project reuse
    const crossWb = store.checkSource({
      project: projB,
      urlOrPath: 'https://m.weibo.cn/detail/XyZ98765',
      includeOtherProjects: true,
      trackStats: false,
    });
    assert.equal(crossWb.exists, true);
    assert.equal(crossWb.crossProject, true);

    // Non-post weibo pages (e.g. DM/profile) must NOT share cross-project
    const wbDmUrl = 'https://weibo.com/messages/private-dm';
    store.saveSource({
      project: projA,
      urlOrPath: wbDmUrl,
      title: '私信页面',
      summary: '私有内容',
    });
    const crossDm = store.checkSource({
      project: projB,
      urlOrPath: wbDmUrl,
      includeOtherProjects: true,
      trackStats: false,
    });
    assert.equal(crossDm.exists, false);

    // Web page with `.jpg` in query string must stay in `web`, not `image`
    store.saveSource({
      project: projA,
      urlOrPath: 'https://example.com/article?cover=demo.jpg',
      title: '带封面参数的普通网页',
      summary: '不是图片文件',
    });
    const boardWeb = store.listSourcesForBoard({ project: projA, category: 'web' });
    assert.equal(boardWeb.sources.some((s) => s.title === '带封面参数的普通网页'), true);

    // Explicit metadata.shareable === false blocks cross-project sharing (checkSource + LIKE + FTS5 search)
    store.saveSource({
      project: projA,
      urlOrPath: 'https://weibo.com/1234567890/PrivatePost1',
      title: '仅自己可见微博',
      summary: '机密参考 PRIVATE_WB_TOKEN',
      metadata: { shareable: false },
      segments: [{ heading: '机密', content: '机密参考 PRIVATE_WB_TOKEN' }],
    });
    const crossPrivWb = store.checkSource({
      project: projB,
      urlOrPath: 'https://m.weibo.cn/detail/PrivatePost1',
      includeOtherProjects: true,
      trackStats: false,
    });
    assert.equal(crossPrivWb.exists, false);
    const crossLikeSearch = store.search({
      project: projB,
      query: '机密',
      includeOtherProjects: true,
      trackStats: false,
    });
    assert.equal(crossLikeSearch.results.length, 0);
    const crossFtsSearch = store.search({
      project: projB,
      query: 'PRIVATE_WB_TOKEN',
      includeOtherProjects: true,
      trackStats: false,
    });
    assert.equal(crossFtsSearch.results.length, 0);

    // Backward compatibility: older weibo entries saved under generic web:* still hit checkSource, getSegments & saveSource
    const legacyUrl = 'https://weibo.com/1234567890/LegacyPost9';
    const legacyId = 'web:' + (await import('node:crypto')).createHash('sha256').update(legacyUrl).digest('hex').slice(0, 16);
    const dbFile = path.join(tmpDir, projects.find((p) => p.label === projA || p.projectKey.startsWith('proj-img-a-')).projectKey, 'index.sqlite');
    const rawDb = new DatabaseSync(dbFile);
    try {
      rawDb.prepare(`
        INSERT INTO sources (
          source_id, project_key, platform, platform_id, canonical_url,
          title, summary, tags_json, duration_sec, watched_json,
          archive_path, metadata_json, created_at, updated_at
        ) VALUES (?, ?, 'web', ?, ?, '历史微博记录', '旧版 web:* 归档', '[]', NULL, '[]', 'legacy.md', '{}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
      `).run(legacyId, metaA.projectKey, legacyId.slice(4), legacyUrl);
      rawDb.prepare(`
        INSERT INTO segments (
          segment_id, source_id, heading, content, start_sec, end_sec, tags_json, kind, updated_at
        ) VALUES (?, ?, '旧切片', '历史微博正文', NULL, NULL, '[]', 'note', '2026-12-01T00:00:00.000Z')
      `).run(`${legacyId}:0`, legacyId);
    } finally {
      rawDb.close();
    }
    const legacyHit = store.checkSource({ project: projA, urlOrPath: legacyUrl, trackStats: false });
    assert.equal(legacyHit.exists, true);
    assert.equal(legacyHit.source.title, '历史微博记录');
    assert.equal(legacyHit.segmentCount, 1);

    const legacySegs = store.getSegments({ project: projA, urlOrPath: legacyUrl });
    assert.equal(legacySegs.found, true);
    assert.equal(legacySegs.segments.length, 1);

    const legacyUpdated = store.saveSource({
      project: projA,
      urlOrPath: legacyUrl,
      title: '历史微博记录（已更新）',
      summary: '原地更新不产生重复条',
    });
    assert.equal(legacyUpdated.source.sourceId, legacyId);
    assert.equal(legacyUpdated.segmentCount, 1);

    // MCP tools/list category enums must include 'image'
    const listResp = await handleJsonRpcMessage(store, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const tools = listResp.result.tools;
    const openTool = tools.find((t) => t.name === 'open_memory_board');
    const listTool = tools.find((t) => t.name === 'app_list_sources');
    assert.equal(openTool.inputSchema.properties.category.enum.includes('image'), true);
    assert.equal(listTool.inputSchema.properties.category.enum.includes('image'), true);

    // PreInvocation hook catches natural Chinese phrasing about fed/uploaded reference images
    const hookOut = execFileSync(process.execPath, [hookPath], {
      input: JSON.stringify({
        invocationNum: 0,
        workspacePaths: [projA],
        lastUserInput: '之前我给你喂了很多参考图，帮我整理复古未来主义的美学标准。',
      }),
      env: { ...process.env, MEDIA_MEMORY_HOME: tmpDir },
      encoding: 'utf8',
    });
    const parsed = JSON.parse(hookOut);
    assert.equal(Array.isArray(parsed.injectSteps), true);
    assert.equal(parsed.injectSteps.length, 1);
    assert.match(parsed.injectSteps[0].systemMessage.systemMessage, /参考图/);

    // Hook must NOT falsely fire on non-recall questions merely mentioning "视觉参考"
    const hookNeg = execFileSync(process.execPath, [hookPath], {
      input: JSON.stringify({
        invocationNum: 0,
        workspacePaths: [projA],
        lastUserInput: '什么时候需要视觉参考？',
      }),
      env: { ...process.env, MEDIA_MEMORY_HOME: tmpDir },
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(hookNeg), {});

    // Short display name must resolve to the single existing project created by full path
    const fullPath = path.join(tmpDir, 'workspace', '00-my-studio');
    fs.mkdirSync(fullPath, { recursive: true });
    store.saveSource({
      project: fullPath,
      urlOrPath: 'https://www.youtube.com/watch?v=shortName01',
      title: '完整路径写入',
      summary: '验证简称不会分裂出第二个同名库',
    });
    const viaShortName = store.saveSource({
      project: '00-my-studio',
      urlOrPath: 'https://www.youtube.com/watch?v=shortName02',
      title: '简称写入',
      summary: '应当落回同一个 projectKey',
    });
    const byFullKey = normalizeProjectKey(fullPath);
    assert.equal(viaShortName.projectKey, byFullKey);
    const shortCheck = store.checkSource({
      project: '00-my-studio',
      urlOrPath: 'https://www.youtube.com/watch?v=shortName01',
      trackStats: false,
    });
    assert.equal(shortCheck.exists, true);
    assert.equal(shortCheck.projectKey, byFullKey);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
