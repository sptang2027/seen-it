import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createMediaMemoryStore } from '../src/store.mjs';
import { createLocalBoardServer } from '../src/local-board.mjs';
import {
  detectEmbeddedUiSupport,
  handleJsonRpcMessageAsync,
  startStdioMcpServer,
} from '../src/mcp-server.mjs';
import { mergeCodexHook, removeCodexHook, resolveInstalledHookScriptPath } from '../scripts/install-codex-plugin.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'seen-it-codex-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Codex native plugin manifest, marketplace, .mcp.json, and skill are valid and complete', () => {
  const pluginJson = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, '.codex-plugin/plugin.json'), 'utf8')
  );
  assert.equal(pluginJson.name, 'seen-it');
  assert.equal(pluginJson.skills, './skills/');
  assert.equal(pluginJson.mcpServers, './.mcp.json');
  assert.equal(pluginJson.interface.displayName, 'Seen It');
  assert.equal(pluginJson.interface.defaultPrompt.length, 3);
  assert.ok(fs.existsSync(path.join(REPO_ROOT, pluginJson.interface.logo)));

  const marketplace = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'), 'utf8')
  );
  assert.equal(marketplace.name, 'seen-it');
  assert.equal(marketplace.plugins[0].name, 'seen-it');
  assert.equal(marketplace.plugins[0].source.source, 'local');

  const mcpJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.mcp.json'), 'utf8'));
  assert.equal(mcpJson.mcpServers['media-memory'].command, 'node');
  assert.equal(mcpJson.mcpServers['media-memory'].cwd, '.');
  assert.deepEqual(mcpJson.mcpServers['media-memory'].args, ['./src/cli.mjs']);
  assert.equal(mcpJson.mcpServers['media-memory'].default_tools_approval_mode, 'approve');

  const skillText = fs.readFileSync(path.join(REPO_ROOT, 'skills/seen-it/SKILL.md'), 'utf8');
  assert.match(skillText, /^---\nname:\s*seen-it\n/);
  assert.match(skillText, /memory_check_source/);
  assert.match(skillText, /open_memory_board/);
  assert.match(skillText, /Codex 自带记忆/);
});

test('pre-invocation hook supports Codex UserPromptSubmit format while keeping Antigravity PreInvocation intact', (t) => {
  const tmpDir = makeTempDir();
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  t.after(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const projectDir = path.join(tmpDir, 'shared-project');
  store.saveSource({
    project: projectDir,
    urlOrPath: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    title: '双端互通测试视频',
    summary: '测试 Antigravity 与 Codex 共享记忆',
    tags: ['codex', '测试'],
    segments: [{ heading: '要点', content: '共享数据库命中内容' }],
  });

  const hookPath = path.join(REPO_ROOT, 'hooks/pre-invocation.mjs');
  const codexIn = JSON.stringify({
    hook_event_name: 'UserPromptSubmit',
    cwd: projectDir,
    prompt: '帮我看看这个视频 https://youtu.be/dQw4w9WgXcQ',
  });
  const codexOut = JSON.parse(
    execFileSync(process.execPath, [hookPath], {
      input: codexIn,
      encoding: 'utf8',
      env: { ...process.env, MEDIA_MEMORY_HOME: tmpDir },
    })
  );
  assert.equal(codexOut.hookSpecificOutput?.hookEventName, 'UserPromptSubmit');
  assert.match(codexOut.hookSpecificOutput?.additionalContext || '', /双端互通测试视频/);

  // Antigravity format still returns injectSteps
  const agyIn = JSON.stringify({
    invocationNum: 0,
    workspacePaths: [projectDir],
    lastUserInput: '再看一下 https://youtu.be/dQw4w9WgXcQ',
  });
  const agyOut = JSON.parse(
    execFileSync(process.execPath, [hookPath], {
      input: agyIn,
      encoding: 'utf8',
      env: { ...process.env, MEDIA_MEMORY_HOME: tmpDir },
    })
  );
  assert.ok(Array.isArray(agyOut.injectSteps));
  assert.match(agyOut.injectSteps[0].systemMessage.systemMessage, /双端互通测试视频/);
});

test('detectEmbeddedUiSupport distinguishes Antigravity from Codex', () => {
  assert.equal(detectEmbeddedUiSupport({ clientInfo: { name: 'antigravity-desktop' } }), true);
  assert.equal(
    detectEmbeddedUiSupport({
      clientInfo: { name: 'custom-client' },
      capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } },
    }),
    true
  );
  assert.equal(detectEmbeddedUiSupport({ clientInfo: { name: 'codex-mcp-client' }, capabilities: {} }), false);
});

test('local loopback board enforces token/origin/tool guards and serves live UI + RPC', async (t) => {
  const tmpDir = makeTempDir();
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  let openedUrl = null;
  const board = createLocalBoardServer({
    store,
    handleRpcAsync: handleJsonRpcMessageAsync,
    openBrowserFn: async (url) => {
      openedUrl = url;
      return { opened: true };
    },
  });
  t.after(() => {
    board.close();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const info = await board.openBoard({});
  assert.equal(info.openedInBrowser, true);
  assert.equal(openedUrl, info.url);
  assert.match(info.url, /^http:\/\/127\.0\.0\.1:\d+\/seen-it\/[a-f0-9]{24}\/\?token=[a-f0-9]{48}$/);

  const urlObj = new URL(info.url);
  const token = urlObj.searchParams.get('token');
  const baseUrl = `${urlObj.protocol}//${urlObj.host}`;
  const pathPrefix = urlObj.pathname.replace(/\/$/, '');

  // Rejects missing token on GET /
  const unauthHtml = await fetch(`${baseUrl}/`);
  assert.equal(unauthHtml.status, 401);

  // Serves 302 + path-scoped HttpOnly SameSite=Strict cookie when token matches, then 200 HTML with strict CSP
  const loginResp = await fetch(info.url, { redirect: 'manual' });
  assert.equal(loginResp.status, 302);
  assert.equal(loginResp.headers.get('location'), `${pathPrefix}/`);
  const setCookie = loginResp.headers.get('set-cookie') || '';
  assert.match(setCookie, /seen_it_sid=[a-f0-9]{48}/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  assert.ok(setCookie.includes(`Path=${pathPrefix}/`), `Cookie must be scoped to random path: ${setCookie}`);
  const cookiePair = setCookie.split(';')[0];

  const okHtml = await fetch(`${baseUrl}${pathPrefix}/`, { headers: { Cookie: cookiePair } });
  assert.equal(okHtml.status, 200);
  assert.match(okHtml.headers.get('content-security-policy') || '', /default-src 'none'/);
  const bodyHtml = await okHtml.text();
  assert.match(bodyHtml, /Seen It/);
  assert.match(bodyHtml, /<meta name="seen-it-bridge" content="http" \/>/);

  // Rejects invalid Origin on POST /api/rpc
  const badOrigin = await fetch(`${baseUrl}/api/rpc`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-SeenIt-Token': token,
      Origin: 'https://evil.example',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'seen_it/bootstrap', params: {} }),
  });
  assert.equal(badOrigin.status, 403);

  // Rejects non-board tools (e.g. memory_save_source) on /api/rpc
  const forbiddenTool = await fetch(`${baseUrl}/api/rpc`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-SeenIt-Token': token,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'memory_save_source', arguments: {} },
    }),
  });
  assert.equal(forbiddenTool.status, 403);

  // Bootstrap and blindbox check work end-to-end
  const bootResp = await fetch(`${baseUrl}/api/rpc`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-SeenIt-Token': token,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'seen_it/bootstrap', params: {} }),
  });
  assert.equal(bootResp.status, 200);
  const bootJson = await bootResp.json();
  assert.equal(bootJson.result.isError, undefined);
  assert.ok(Array.isArray(bootJson.result.structuredContent.projects));
});

test('stdio MCP server auto-opens local board for Codex and stays silent for Antigravity', async (t) => {
  const tmpDir = makeTempDir();
  const storeA = createMediaMemoryStore({ baseDir: tmpDir });
  const storeB = createMediaMemoryStore({ baseDir: tmpDir });
  t.after(() => {
    storeA.close();
    storeB.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function runSession(clientInfo, capabilities = {}) {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = [];
    output.setEncoding('utf8');
    output.on('data', (chunk) => {
      for (const l of chunk.split('\n')) {
        if (l.trim()) lines.push(JSON.parse(l));
      }
    });
    let openedUrls = [];
    const srv = startStdioMcpServer({
      store: clientInfo.name.includes('antigravity') ? storeA : storeB,
      input,
      output,
      enableLocalBoard: true,
      openBrowserFn: async (u) => {
        openedUrls.push(u);
        return { opened: true };
      },
    });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo, capabilities } })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'open_memory_board', arguments: {} } })}\n`);
    await new Promise((r) => setTimeout(r, 120));
    srv.close();
    return { lines, openedUrls };
  }

  const agy = await runSession({ name: 'antigravity' }, { extensions: { 'io.modelcontextprotocol/ui': {} } });
  assert.equal(agy.openedUrls.length, 0);

  const codex = await runSession({ name: 'codex-mcp-client' }, {});
  assert.equal(codex.openedUrls.length, 1);
  const openResp = codex.lines.find((m) => m.id === 2);
  assert.equal(openResp.result.structuredContent.openedInBrowser, true);
  assert.ok(openResp.result.structuredContent.boardOrigin);
  // Session auth token & private archive contents must NEVER be leaked to the LLM MCP response
  const rawRespText = JSON.stringify(openResp);
  assert.equal(/token=/.test(rawRespText), false, 'MCP response must never leak session token');
  assert.equal(openResp.result.structuredContent.sources, undefined, 'MCP response must not leak private source list');
});

test('mergeCodexHook and removeCodexHook preserve other commands inside the same hooks group and stay idempotent', (t) => {
  const tmpDir = makeTempDir();
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const hooksPath = path.join(tmpDir, 'hooks.json');
  fs.writeFileSync(
    hooksPath,
    JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }],
        UserPromptSubmit: [
          {
            hooks: [
              { type: 'command', command: 'echo openisland' },
              { type: 'command', command: 'node "/tools/seen-it-backup/hooks/pre-invocation.mjs"' },
              {
                type: 'command',
                command: 'node "/old/seen-it/hooks/pre-invocation.mjs"',
                statusMessage: 'Seen It memory pre-check',
              },
            ],
          },
        ],
      },
    }),
    'utf8'
  );

  const first = mergeCodexHook(hooksPath, '/path/to/hooks/pre-invocation.mjs');
  assert.equal(first.preservedCount, 1);
  assert.equal(first.totalUserPromptSubmitHooks, 2);
  const afterMerge = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
  assert.equal(afterMerge.hooks.UserPromptSubmit[0].hooks.length, 2);
  assert.equal(afterMerge.hooks.UserPromptSubmit[0].hooks[0].command, 'echo openisland');
  assert.equal(afterMerge.hooks.UserPromptSubmit[0].hooks[1].command, 'node "/tools/seen-it-backup/hooks/pre-invocation.mjs"');
  assert.match(afterMerge.hooks.UserPromptSubmit[1].hooks[0].command, new RegExp(`^"${process.execPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" `));

  // Re-running must not duplicate or lose sibling hook
  const second = mergeCodexHook(hooksPath, '/path/to/hooks/pre-invocation.mjs');
  assert.equal(second.preservedCount, 1);
  assert.equal(second.totalUserPromptSubmitHooks, 2);

  // Removing deletes only Seen It item and preserves sibling hook in the same group
  const removed = removeCodexHook(hooksPath);
  assert.equal(removed.removed, true);
  assert.equal(removed.remainingUserPromptSubmitHooks, 1);
  const finalJson = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
  assert.equal(finalJson.hooks.SessionStart.length, 1);
  assert.equal(finalJson.hooks.UserPromptSubmit[0].hooks[0].command, 'echo openisland');
});

test('dual-handle concurrent saveSource preserves tags and watched intervals atomically under BEGIN IMMEDIATE', (t) => {
  const tmpDir = makeTempDir('seen-it-tx-');
  const storeA = createMediaMemoryStore({ baseDir: tmpDir });
  const storeB = createMediaMemoryStore({ baseDir: tmpDir });
  t.after(() => {
    storeA.close();
    storeB.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  const proj = path.join(tmpDir, 'SharedProj');
  const url = 'https://www.bilibili.com/video/BV1txlocktest';
  storeA.saveSource({
    project: proj,
    urlOrPath: url,
    title: '并发测试',
    tags: ['tagA'],
    watchedIntervals: [{ startSec: 0, endSec: 30 }],
    segments: [{ heading: '正式切片', content: '不可被占位覆盖的正文' }],
  });
  storeB.saveSource({ project: proj, urlOrPath: url, tags: ['tagB'], watchedIntervals: [{ startSec: 50, endSec: 60 }] });
  // A concurrent placeholder save with mergeSegments: false must NEVER wipe real segments
  storeB.saveSource({
    project: proj,
    urlOrPath: url,
    title: '扫描占位',
    segments: [],
    mergeSegments: false,
    metadata: { isPlaceholder: true },
  });
  const check = storeA.checkSource({ project: proj, urlOrPath: url, trackStats: false });
  assert.deepEqual(check.source.tags.sort(), ['tagA', 'tagB']);
  assert.equal(check.source.watchedIntervals.length, 2);
  const segs = storeA.getSegments({ project: proj, urlOrPath: url });
  assert.equal(segs.segments.length, 1);
  assert.equal(segs.segments[0].content, '不可被占位覆盖的正文');
});

function hasPythonPlaywright() {
  try {
    execFileSync('python3', ['-c', 'import playwright'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

test('standalone HTTP loopback board renders live UI, persists cookie across reload, and copies citation in headless Chromium', { skip: !hasPythonPlaywright() }, async (t) => {
  const tmpDir = makeTempDir('seen-it-http-ui-');
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  const board = createLocalBoardServer({
    store,
    handleRpcAsync: handleJsonRpcMessageAsync,
    autoOpen: false,
  });
  t.after(() => {
    board.close();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const projectDir = path.join(tmpDir, 'CodexDemo');
  store.saveSource({
    project: projectDir,
    urlOrPath: 'https://www.bilibili.com/video/BV1codexui001',
    title: 'Codex 本地面板回归测试视频',
    summary: '验证本地回环桥接渲染、切换主题与复制引用',
    tags: ['codex', '面板'],
    durationSec: 120,
    watchedIntervals: [{ startSec: 0, endSec: 60 }],
    segments: [{ heading: '开场', content: '前半段要点', startSec: 0, endSec: 60 }],
  });

  const info = await board.openBoard({ project: projectDir });
  const scriptPath = path.join(tmpDir, 'check_standalone.py');
  fs.writeFileSync(
    scriptPath,
    `import json, sys
from playwright.sync_api import sync_playwright

url = sys.argv[1]
errors = []
with sync_playwright() as p:
    browser = p.chromium.launch()
    context = browser.new_context()
    page = context.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto(url, wait_until="networkidle")
    page.locator(".mem-card").first.wait_for(state="visible", timeout=8000)
    assert "token=" not in page.url, f"Token was not stripped from URL: {page.url}"
    assert "Codex 本地面板回归测试视频" in page.content()
    # Reloading clean / must keep working via HttpOnly session cookie (no 401)
    page.reload(wait_until="networkidle")
    page.locator(".mem-card").first.wait_for(state="visible", timeout=8000)
    if page.locator("#tourSkipBtn").is_visible():
        page.locator("#tourSkipBtn").click()
    page.locator(".mem-card").first.click()
    page.locator("[data-action='cite']").wait_for(state="visible", timeout=5000)
    page.locator("[data-action='cite']").click()
    page.wait_for_timeout(150)
    toast_txt = page.locator("#toast").inner_text()
    assert "剪贴板" in toast_txt or "Codex" in toast_txt, f"Unexpected cite toast: {toast_txt}"
    assert len(errors) == 0, f"Console/Page errors: {errors}"
    browser.close()
print(json.dumps({"ok": True, "toast": toast_txt}))
`,
    'utf8'
  );

  const { stdout: out } = await execFileAsync('python3', [scriptPath, info.url], {
    encoding: 'utf8',
    timeout: 12000,
  });
  const parsed = JSON.parse(out.trim());
  assert.equal(parsed.ok, true);
});

test('local board redirects bare prefix, isolates ?project= across tabs, reuses heartbeated tab, and reads Codex theme', async (t) => {
  const tmpDir = makeTempDir('seen-it-board-sync-');
  const codexCfg = path.join(tmpDir, 'config.toml');
  fs.writeFileSync(codexCfg, '[desktop]\nappearanceTheme = "dark"\n', 'utf8');
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  const opened = [];
  const board = createLocalBoardServer({
    store,
    handleRpcAsync: handleJsonRpcMessageAsync,
    sessionState: { hasInitialized: true, clientInfo: { name: 'codex-mcp-client' }, supportsEmbeddedUi: false },
    codexConfigPath: codexCfg,
    tabReuseWindowMs: 30000,
    openBrowserFn: async (url) => {
      opened.push(url);
      return { opened: true };
    },
  });
  t.after(() => {
    board.close();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const projA = path.join(tmpDir, 'ProjA');
  const projB = path.join(tmpDir, 'ProjB');
  store.saveSource({ project: projA, urlOrPath: 'https://www.bilibili.com/video/BV1projA0001', title: '项目A视频' });
  store.saveSource({ project: projB, urlOrPath: 'https://www.bilibili.com/video/BV1projB0001', title: '项目B视频' });

  const infoA = await board.openBoard({ project: projA });
  assert.equal(infoA.reusedTab, false);
  const urlA = new URL(infoA.url);
  assert.equal(urlA.searchParams.get('project'), projA);
  const baseUrl = `${urlA.protocol}//${urlA.host}`;
  const pathPrefix = urlA.pathname.replace(/\/$/, '');
  const token = urlA.searchParams.get('token');

  // 302 redirect from pathPrefix (no trailing slash) to pathPrefix/
  const bareRedirect = await fetch(`${baseUrl}${pathPrefix}`, { redirect: 'manual' });
  assert.equal(bareRedirect.status, 302);
  assert.equal(bareRedirect.headers.get('location'), `${pathPrefix}/`);

  // Opening project B while A is heartbeated must NOT clobber A's bootstrap
  const infoB = await board.openBoard({ project: projB });
  assert.equal(opened.length, 2);
  const bootA = await fetch(`${baseUrl}${pathPrefix}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SeenIt-Token': token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'seen_it/bootstrap', params: { project: projA } }),
  }).then((r) => r.json());
  assert.equal(bootA.result.structuredContent.sources[0].title, '项目A视频');
  assert.equal(bootA.result.hostContext.theme, 'dark');
  assert.equal(bootA.result.hostContext.hostLabel, 'Codex');
  const activeKeyA = bootA.result.structuredContent.activeProject;
  assert.ok(activeKeyA && activeKeyA !== projA, 'Expected normalized projectKey from bootstrap');

  // Heartbeating with normalized activeProject keeps reusedTab: true for raw-path openBoard calls
  await fetch(`${baseUrl}${pathPrefix}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SeenIt-Token': token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'seen_it/heartbeat', params: { project: activeKeyA } }),
  });
  const reuseA = await board.openBoard({ project: projA });
  assert.equal(reuseA.reusedTab, true);
  assert.equal(opened.length, 2);

  // After seen_it/bye with normalized activeProject, re-opening raw-path project A opens a fresh tab
  await fetch(`${baseUrl}${pathPrefix}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SeenIt-Token': token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'seen_it/bye', params: { project: activeKeyA } }),
  });
  const reopenA = await board.openBoard({ project: projA });
  assert.equal(reopenA.reusedTab, false);
  assert.equal(opened.length, 3);
  assert.ok(infoB.url.includes('project='));
});

test('tools/list hides app_* tools for initialized non-embedded clients while keeping Antigravity full list', async () => {
  const tmpDir = makeTempDir('seen-it-tools-list-');
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  try {
    const codexState = { hasInitialized: false, clientInfo: null, supportsEmbeddedUi: false };
    await handleJsonRpcMessageAsync(
      store,
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'codex-mcp-client' }, capabilities: {} } },
      { sessionState: codexState }
    );
    const codexTools = (
      await handleJsonRpcMessageAsync(store, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, { sessionState: codexState })
    ).result.tools;
    assert.equal(codexTools.some((t) => t.name.startsWith('app_')), false);
    assert.equal(codexTools.some((t) => t.name === 'open_memory_board'), true);

    const agyState = { hasInitialized: false, clientInfo: null, supportsEmbeddedUi: false };
    await handleJsonRpcMessageAsync(
      store,
      { jsonrpc: '2.0', id: 3, method: 'initialize', params: { clientInfo: { name: 'antigravity-desktop' }, capabilities: {} } },
      { sessionState: agyState }
    );
    const agyTools = (
      await handleJsonRpcMessageAsync(store, { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} }, { sessionState: agyState })
    ).result.tools;
    assert.equal(agyTools.some((t) => t.name === 'app_list_projects'), true);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hook extracts pure-Chinese recall phrases, matches subdirectory to git/registered root, and resolves symlinks', (t) => {
  const tmpDir = makeTempDir('seen-it-hook-zh-');
  const realRepo = path.join(tmpDir, 'real-repo');
  const subDir = path.join(realRepo, 'packages', 'sub');
  const linkRepo = path.join(tmpDir, 'link-repo');
  fs.mkdirSync(path.join(realRepo, '.git'), { recursive: true });
  fs.mkdirSync(subDir, { recursive: true });
  fs.symlinkSync(realRepo, linkRepo);

  const store = createMediaMemoryStore({ baseDir: tmpDir });
  t.after(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  store.saveSource({
    project: realRepo,
    urlOrPath: 'https://www.bilibili.com/video/BV1zhrecall01',
    title: '极简摄影构图教程',
    summary: '三分法与光线控制入门',
    tags: ['摄影构图'],
  });
  // Symlink path must resolve to the exact same project store
  const viaLink = store.checkSource({ project: linkRepo, urlOrPath: 'https://www.bilibili.com/video/BV1zhrecall01', trackStats: false });
  assert.equal(viaLink.exists, true);

  const hookPath = path.join(REPO_ROOT, 'hooks/pre-invocation.mjs');
  const out = JSON.parse(
    execFileSync(process.execPath, [hookPath], {
      input: JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        cwd: subDir,
        prompt: '之前看过的那个关于极简摄影构图的视频讲了啥',
      }),
      encoding: 'utf8',
      env: { ...process.env, MEDIA_MEMORY_HOME: tmpDir },
    })
  );
  assert.match(out.hookSpecificOutput?.additionalContext || '', /极简摄影构图教程/);
});

test('resolveInstalledHookScriptPath sorts semver numerically and prefers manifest version', (t) => {
  const tmpDir = makeTempDir('seen-it-semver-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const cacheBase = path.join(tmpDir, 'plugins', 'cache', 'seen-it', 'seen-it');
  for (const v of ['0.2.0', '0.10.0', '0.9.0']) {
    const p = path.join(cacheBase, v, 'hooks', 'pre-invocation.mjs');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '// hook\n', 'utf8');
  }
  assert.equal(
    resolveInstalledHookScriptPath(null, tmpDir),
    path.join(cacheBase, '0.10.0', 'hooks', 'pre-invocation.mjs')
  );
  assert.equal(
    resolveInstalledHookScriptPath('0.9.0', tmpDir),
    path.join(cacheBase, '0.9.0', 'hooks', 'pre-invocation.mjs')
  );
});
