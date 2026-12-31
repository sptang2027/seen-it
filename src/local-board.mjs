import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeProjectKey } from './store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_APP_HTML_PATH = path.resolve(__dirname, '../ui/app.html');
const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_TAB_REUSE_WINDOW_MS = 45 * 1000;
const PROJECT_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]*-[0-9a-f]{8}$/;

const ALLOWED_BOARD_TOOLS = new Set([
  'open_memory_board',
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
]);

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

export function openUrlInDefaultBrowser(url) {
  return new Promise((resolve) => {
    if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) {
      resolve({ opened: false, error: 'Invalid local board URL' });
      return;
    }
    let cmd;
    let args;
    if (process.platform === 'darwin') {
      cmd = 'open';
      args = [url];
    } else if (process.platform === 'win32') {
      cmd = 'cmd';
      args = ['/c', 'start', '', url];
    } else {
      cmd = 'xdg-open';
      args = [url];
    }
    execFile(cmd, args, { timeout: 5000 }, (err) => {
      if (err) {
        resolve({ opened: false, error: err.message });
      } else {
        resolve({ opened: true });
      }
    });
  });
}

function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function detectCodexContext(sessionState, hostName = null) {
  const explicitHost = typeof hostName === 'string' && hostName.trim() ? hostName.trim() : '';
  const clientName = String(sessionState?.clientInfo?.name || '').trim();
  if (explicitHost) return /codex/i.test(explicitHost);
  if (clientName) return /codex/i.test(clientName);
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('CODEX_')) return true;
  }
  return false;
}

function readCodexAppearanceTheme(codexConfigPath = null) {
  try {
    const cfgPath =
      codexConfigPath || path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
    if (!fs.existsSync(cfgPath)) return null;
    const content = fs.readFileSync(cfgPath, 'utf8');
    const match = content.match(/^\s*appearanceTheme\s*=\s*["'](light|dark)["']\s*(?:#.*)?$/im);
    return match ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

function resolveHostContext({ sessionState = null, hostName = null, codexConfigPath = null } = {}) {
  const isCodex = detectCodexContext(sessionState, hostName);
  const hostTheme = isCodex ? readCodexAppearanceTheme(codexConfigPath) : null;
  const hostLabel = isCodex ? 'Codex' : (typeof hostName === 'string' && hostName.trim() ? hostName.trim() : null);
  return {
    ...(hostTheme ? { theme: hostTheme } : {}),
    ...(hostLabel ? { hostLabel } : {}),
  };
}

/**
 * Create a lazy, localhost-only HTTP bridge serving ui/app.html and /api/rpc
 * for MCP hosts without native MCP Apps embedded side-pane UI (e.g., Codex).
 */
export function createLocalBoardServer({
  store,
  handleRpcAsync,
  rpcOptions = {},
  sessionState = null,
  hostName = null,
  codexConfigPath = null,
  tabReuseWindowMs = DEFAULT_TAB_REUSE_WINDOW_MS,
  appHtmlPath,
  openBrowserFn = openUrlInDefaultBrowser,
  autoOpen = true,
}) {
  const token = crypto.randomBytes(24).toString('hex');
  const sessionCookie = crypto.randomBytes(24).toString('hex');
  const pathPrefix = `/seen-it/${crypto.randomBytes(12).toString('hex')}`;
  let server = null;
  let port = null;
  let startPromise = null;
  let lastOpenArgs = {};
  let lastOpenedProject = null;
  let lastDefaultResolvedKey = null;
  const lastSeenByProject = new Map();

  function resolveExistingTabProjectKey(trimmed) {
    if (PROJECT_KEY_PATTERN.test(trimmed) && store?.baseDir) {
      const candidateDir = path.join(store.baseDir, trimmed);
      if (fs.existsSync(path.join(candidateDir, 'index.sqlite'))) {
        return trimmed;
      }
    }
    if (!path.isAbsolute(trimmed) && !trimmed.includes('/') && !trimmed.includes('\\')) {
      try {
        const listed = store?.listProjects?.();
        const projects = Array.isArray(listed?.projects) ? listed.projects : [];
        const matches = projects.filter(
          (p) => p && (p.projectKey === trimmed || String(p.displayName || p.label || '').trim() === trimmed)
        );
        if (matches.length === 1 && PROJECT_KEY_PATTERN.test(matches[0].projectKey)) {
          return matches[0].projectKey;
        }
      } catch {
        // Ignore project lookup failures
      }
    }
    return null;
  }

  function normalizeTabKey(project) {
    if (typeof project !== 'string') return '__default__';
    const trimmed = project.trim();
    if (!trimmed || trimmed === '__default__') return '__default__';
    if (PROJECT_KEY_PATTERN.test(trimmed)) return trimmed;
    const existing = resolveExistingTabProjectKey(trimmed);
    if (existing) return existing;
    return normalizeProjectKey(trimmed);
  }

  function resolveHtmlPath() {
    return appHtmlPath || process.env.MEDIA_MEMORY_APP_HTML || DEFAULT_APP_HTML_PATH;
  }

  function buildUrl(args = null) {
    if (!port) return null;
    const params = new URLSearchParams({ token });
    const proj = args && typeof args.project === 'string' && args.project.trim() ? args.project.trim() : null;
    if (proj) params.set('project', proj);
    return `http://127.0.0.1:${port}${pathPrefix}/?${params.toString()}`;
  }

  function buildSafeOrigin() {
    if (!port) return null;
    return `http://127.0.0.1:${port}`;
  }

  function markTabSeen(project) {
    lastSeenByProject.set(normalizeTabKey(project), Date.now());
  }

  function hasValidSessionCookie(req) {
    const cookies = parseCookies(req.headers.cookie);
    return timingSafeEqualStr(cookies.seen_it_sid || '', sessionCookie);
  }

  function injectStandaloneBridgeMeta(html) {
    const metaTag = '<meta name="seen-it-bridge" content="http" />';
    if (html.includes(metaTag)) return html;
    return html.replace(/<head>/i, `<head>\n  ${metaTag}`);
  }

  function isAllowedHostAndOrigin(req) {
    const expectedHost = `127.0.0.1:${port}`;
    const hostHeader = String(req.headers.host || '').toLowerCase();
    if (hostHeader !== expectedHost && hostHeader !== `localhost:${port}`) {
      return false;
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      const normalizedOrigin = String(origin).toLowerCase();
      if (normalizedOrigin !== `http://${expectedHost}` && normalizedOrigin !== `http://localhost:${port}`) {
        return false;
      }
    }
    return true;
  }

  async function ensureStarted() {
    if (server && port) {
      return { port, url: buildUrl(lastOpenArgs), token };
    }
    if (startPromise) {
      return startPromise;
    }

    startPromise = new Promise((resolve, reject) => {
      const srv = http.createServer(async (req, res) => {
        try {
          if (!isAllowedHostAndOrigin(req)) {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'Forbidden origin or host' }));
            return;
          }

          const urlObj = new URL(req.url || '/', `http://127.0.0.1:${port}`);

          if (req.method === 'GET' && urlObj.pathname === pathPrefix) {
            res.writeHead(302, {
              Location: `${pathPrefix}/${urlObj.search || ''}`,
              'Cache-Control': 'no-store',
            });
            res.end();
            return;
          }

          if (req.method === 'GET' && (urlObj.pathname === `${pathPrefix}/` || urlObj.pathname === '/')) {
            const qToken = urlObj.searchParams.get('token') || '';
            const qProject = urlObj.searchParams.get('project');
            const trimmedProject = typeof qProject === 'string' && qProject.trim() ? qProject.trim() : null;
            if (qToken) {
              if (!timingSafeEqualStr(qToken, token)) {
                res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Unauthorized: invalid or missing Seen It session token.');
                return;
              }
              const locationQs = trimmedProject ? `?project=${encodeURIComponent(trimmedProject)}` : '';
              res.writeHead(302, {
                Location: `${pathPrefix}/${locationQs}`,
                'Set-Cookie': `seen_it_sid=${sessionCookie}; HttpOnly; SameSite=Strict; Path=${pathPrefix}/`,
                'Cache-Control': 'no-store',
              });
              res.end();
              return;
            }
            if (urlObj.pathname !== `${pathPrefix}/` || !hasValidSessionCookie(req)) {
              res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
              res.end('Unauthorized: invalid or missing Seen It session.');
              return;
            }
            markTabSeen(trimmedProject || lastOpenedProject);
            const html = injectStandaloneBridgeMeta(fs.readFileSync(resolveHtmlPath(), 'utf8'));
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
              'Content-Security-Policy':
                "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
              'X-Content-Type-Options': 'nosniff',
            });
            res.end(html);
            return;
          }

          if (req.method === 'POST' && (urlObj.pathname === `${pathPrefix}/api/rpc` || urlObj.pathname === '/api/rpc')) {
            const headerToken = String(req.headers['x-seenit-token'] || '');
            const cookieAuthed =
              urlObj.pathname === `${pathPrefix}/api/rpc` &&
              hasValidSessionCookie(req) &&
              String(req.headers['x-seenit-requested-with'] || '') === '1';
            const tokenAuthed = Boolean(headerToken) && timingSafeEqualStr(headerToken, token);
            if (!cookieAuthed && !tokenAuthed) {
              res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ error: 'Unauthorized' }));
              return;
            }

            const body = await readJsonBody(req);
            if (body && body.method === 'seen_it/heartbeat') {
              const hbProject =
                typeof body?.params?.project === 'string' && body.params.project.trim()
                  ? body.params.project.trim()
                  : lastOpenedProject;
              markTabSeen(hbProject);
              res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
              });
              res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, result: { ok: true } }));
              return;
            }

            if (body && body.method === 'seen_it/bye') {
              const byeProject =
                typeof body?.params?.project === 'string' && body.params.project.trim()
                  ? body.params.project.trim()
                  : lastOpenedProject;
              const byeKey = normalizeTabKey(byeProject);
              lastSeenByProject.delete(byeKey);
              if (byeKey === lastDefaultResolvedKey) {
                lastDefaultResolvedKey = null;
                lastSeenByProject.delete('__default__');
              }
              res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
              });
              res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, result: { ok: true } }));
              return;
            }

            if (body && body.method === 'seen_it/bootstrap') {
              const reqProject =
                typeof body?.params?.project === 'string' && body.params.project.trim()
                  ? body.params.project.trim()
                  : null;
              markTabSeen(reqProject || lastOpenedProject);
              const bootArgs = reqProject ? { project: reqProject } : (lastOpenArgs || {});
              const snapshotResp = await handleRpcAsync(
                store,
                {
                  jsonrpc: '2.0',
                  id: body.id ?? 1,
                  method: 'tools/call',
                  params: {
                    name: 'open_memory_board',
                    arguments: bootArgs,
                  },
                },
                { ...rpcOptions, disableLocalBoard: true }
              );
              const resolvedActive = snapshotResp?.result?.structuredContent?.activeProject;
              if (!reqProject && typeof resolvedActive === 'string' && resolvedActive.trim()) {
                const resolvedKey = normalizeTabKey(resolvedActive);
                lastDefaultResolvedKey = resolvedKey;
                lastSeenByProject.set(resolvedKey, Date.now());
                lastSeenByProject.delete('__default__');
              }
              const hostContext = resolveHostContext({ sessionState, hostName, codexConfigPath });
              if (snapshotResp && snapshotResp.result && typeof snapshotResp.result === 'object') {
                snapshotResp.result.hostContext = hostContext;
              }
              res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
              });
              res.end(JSON.stringify(snapshotResp));
              return;
            }

            const toolName = body?.params?.name;
            if (body?.method !== 'tools/call' || !ALLOWED_BOARD_TOOLS.has(toolName)) {
              res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: body?.id ?? null,
                  error: { code: -32601, message: 'Tool not allowed on local board bridge' },
                })
              );
              return;
            }

            markTabSeen(body?.params?.arguments?.project || lastOpenedProject);
            const rpcResp = await handleRpcAsync(store, body, {
              ...rpcOptions,
              disableLocalBoard: true,
            });
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            });
            res.end(JSON.stringify(rpcResp));
            return;
          }

          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Not Found' }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
      });

      srv.on('error', (err) => {
        startPromise = null;
        reject(err);
      });

      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        port = typeof addr === 'object' && addr ? addr.port : null;
        server = srv;
        resolve({ port, url: buildUrl(lastOpenArgs), token });
      });
    });

    return startPromise;
  }

  async function openBoard(args = {}) {
    const cleanArgs = args && typeof args === 'object' ? { ...args } : {};
    lastOpenArgs = cleanArgs;
    const proj = typeof cleanArgs.project === 'string' && cleanArgs.project.trim() ? cleanArgs.project.trim() : null;
    lastOpenedProject = proj;
    let tabKey = normalizeTabKey(proj);
    if (tabKey === '__default__' && lastDefaultResolvedKey) {
      tabKey = lastDefaultResolvedKey;
    }
    const info = await ensureStarted();
    const url = buildUrl(cleanArgs);
    const lastSeen = lastSeenByProject.get(tabKey) || 0;
    const reusedTab = tabReuseWindowMs > 0 && lastSeen > 0 && Date.now() - lastSeen < tabReuseWindowMs;
    let browserResult = { opened: false };
    if (!reusedTab && autoOpen && typeof openBrowserFn === 'function') {
      browserResult = await Promise.resolve(openBrowserFn(url)).catch((err) => ({
        opened: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
    return {
      url,
      safeOrigin: buildSafeOrigin(),
      port: info.port,
      openedInBrowser: Boolean(browserResult && browserResult.opened),
      reusedTab,
    };
  }

  function close() {
    if (server) {
      try {
        server.close();
      } catch {
        // Ignore close error
      }
      server = null;
      port = null;
      startPromise = null;
    }
  }

  return {
    ensureStarted,
    openBoard,
    close,
    getUrl: buildUrl,
  };
}
