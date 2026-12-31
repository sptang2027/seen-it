#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const MARKETPLACE_NAME = 'seen-it';
const PLUGIN_NAME = 'seen-it';
const PLUGIN_SPEC = `${PLUGIN_NAME}@${MARKETPLACE_NAME}`;
const HOOK_STATUS_TAG = 'Seen It memory pre-check';

const args = process.argv.slice(2);
const uninstallMode = args.includes('--uninstall');
const skipCli = args.includes('--skip-codex-cli');
const codexHomeArg = args.find((a) => a.startsWith('--codex-home='));
const CODEX_HOME = codexHomeArg
  ? path.resolve(codexHomeArg.slice('--codex-home='.length))
  : path.join(os.homedir(), '.codex');
const HOOKS_JSON_PATH = path.join(CODEX_HOME, 'hooks.json');

function validateCodexPluginAssets() {
  const required = [
    '.codex-plugin/plugin.json',
    '.agents/plugins/marketplace.json',
    '.mcp.json',
    'skills/seen-it/SKILL.md',
    'hooks/pre-invocation.mjs',
    'src/cli.mjs',
    'ui/app.html',
    'assets/logo.svg',
  ];
  for (const rel of required) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing required Codex plugin asset: ${abs}`);
    }
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.codex-plugin', 'plugin.json'), 'utf8'));
  if (!manifest.name || !manifest.version) {
    throw new Error('.codex-plugin/plugin.json must include name and version');
  }
  const marketplace = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, '.agents', 'plugins', 'marketplace.json'), 'utf8')
  );
  if (!marketplace.name || !Array.isArray(marketplace.plugins) || marketplace.plugins.length === 0) {
    throw new Error('.agents/plugins/marketplace.json must declare at least one plugin');
  }
  return manifest;
}

function compareSemverDesc(a, b) {
  const parse = (name) => {
    const m = String(name || '').match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
    if (!m) return null;
    return {
      major: Number(m[1]),
      minor: Number(m[2]),
      patch: Number(m[3]),
      pre: m[4] || '',
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa && !pb) return -1;
  if (!pa && pb) return 1;
  if (!pa && !pb) return String(b).localeCompare(String(a));
  if (pa.major !== pb.major) return pb.major - pa.major;
  if (pa.minor !== pb.minor) return pb.minor - pa.minor;
  if (pa.patch !== pb.patch) return pb.patch - pa.patch;
  if (!pa.pre && pb.pre) return -1;
  if (pa.pre && !pb.pre) return 1;
  return pb.pre.localeCompare(pa.pre);
}

export function resolveInstalledHookScriptPath(preferredVersion = null, codexHome = CODEX_HOME) {
  const cacheBase = path.join(codexHome, 'plugins', 'cache', MARKETPLACE_NAME, PLUGIN_NAME);
  if (fs.existsSync(cacheBase)) {
    if (preferredVersion) {
      const preferredPath = path.join(cacheBase, String(preferredVersion), 'hooks', 'pre-invocation.mjs');
      if (fs.existsSync(preferredPath)) {
        return preferredPath;
      }
    }
    const versions = fs
      .readdirSync(cacheBase, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => ({
        name: d.name,
        hookPath: path.join(cacheBase, d.name, 'hooks', 'pre-invocation.mjs'),
      }))
      .filter((entry) => fs.existsSync(entry.hookPath))
      .sort((a, b) => compareSemverDesc(a.name, b.name));
    if (versions.length > 0) {
      return versions[0].hookPath;
    }
  }
  return path.join(REPO_ROOT, 'hooks', 'pre-invocation.mjs');
}

function isSeenItHookItem(h) {
  return Boolean(h && typeof h === 'object' && h.statusMessage === HOOK_STATUS_TAG);
}

function stripSeenItHooks(entries) {
  let removedCount = 0;
  const preserved = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !Array.isArray(entry.hooks)) {
      preserved.push(entry);
      continue;
    }
    const keptItems = entry.hooks.filter((h) => {
      if (isSeenItHookItem(h)) {
        removedCount += 1;
        return false;
      }
      return true;
    });
    if (keptItems.length > 0) {
      preserved.push({ ...entry, hooks: keptItems });
    }
  }
  return { preserved, removedCount };
}

function readHooksJsonSafe(hooksPath) {
  if (!fs.existsSync(hooksPath)) {
    return { hooks: {} };
  }
  const raw = fs.readFileSync(hooksPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid hooks.json structure at ${hooksPath}`);
  }
  if (!parsed.hooks || typeof parsed.hooks !== 'object' || Array.isArray(parsed.hooks)) {
    parsed.hooks = {};
  }
  return parsed;
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function mergeCodexHook(hooksPath, hookScriptPath, nodeBin = process.execPath) {
  const data = readHooksJsonSafe(hooksPath);
  const existing = Array.isArray(data.hooks.UserPromptSubmit) ? data.hooks.UserPromptSubmit : [];
  const { preserved } = stripSeenItHooks(existing);
  const resolvedNode = typeof nodeBin === 'string' && nodeBin.trim() ? nodeBin.trim() : 'node';
  const seenItEntry = {
    hooks: [
      {
        type: 'command',
        command: `${JSON.stringify(resolvedNode)} ${JSON.stringify(hookScriptPath)}`,
        timeout: 5,
        statusMessage: HOOK_STATUS_TAG,
      },
    ],
  };
  data.hooks.UserPromptSubmit = [...preserved, seenItEntry];
  writeJsonAtomic(hooksPath, data);
  return {
    hooksPath,
    hookScriptPath,
    preservedCount: preserved.length,
    totalUserPromptSubmitHooks: data.hooks.UserPromptSubmit.length,
  };
}

export function removeCodexHook(hooksPath) {
  if (!fs.existsSync(hooksPath)) {
    return { hooksPath, removed: false };
  }
  const data = readHooksJsonSafe(hooksPath);
  const existing = Array.isArray(data.hooks.UserPromptSubmit) ? data.hooks.UserPromptSubmit : [];
  const { preserved, removedCount } = stripSeenItHooks(existing);
  const removed = removedCount > 0;
  if (removed) {
    data.hooks.UserPromptSubmit = preserved;
    writeJsonAtomic(hooksPath, data);
  }
  return {
    hooksPath,
    removed,
    remainingUserPromptSubmitHooks: preserved.length,
  };
}

function runCodexCli(cliArgs) {
  return execFileSync('codex', cliArgs, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function installCodexPlugin() {
  const manifest = validateCodexPluginAssets();

  const cliPath = path.join(REPO_ROOT, 'src', 'cli.mjs');
  if (fs.existsSync(cliPath)) {
    fs.chmodSync(cliPath, 0o755);
  }

  let marketplaceResult = 'skipped';
  let pluginAddResult = 'skipped';
  if (!skipCli) {
    try {
      runCodexCli(['plugin', 'marketplace', 'remove', MARKETPLACE_NAME]);
    } catch {
      // Not registered yet
    }
    marketplaceResult = runCodexCli(['plugin', 'marketplace', 'add', REPO_ROOT]).trim();
    try {
      runCodexCli(['plugin', 'remove', PLUGIN_SPEC]);
    } catch {
      // Not installed yet
    }
    pluginAddResult = runCodexCli(['plugin', 'add', PLUGIN_SPEC]).trim();
  }

  const hookScriptPath = resolveInstalledHookScriptPath(manifest.version);
  const hookInfo = mergeCodexHook(HOOKS_JSON_PATH, hookScriptPath);
  const trustReminder =
    '请在 Codex 内确认信任 Seen It 的 UserPromptSubmit Hook（若未自动生效，可在 Codex 设置中查看 hooks 审批）。';
  const nodePathNote =
    process.execPath !== '/usr/local/bin/node'
      ? `hooks.json 已写入当前 Node 路径：${process.execPath}（若后续升级/切换 Node 版本导致失效，请重跑本安装脚本）。`
      : null;

  process.stdout.write(
    `${JSON.stringify(
      {
        installed: true,
        target: 'codex',
        plugin: PLUGIN_SPEC,
        version: manifest.version,
        marketplace: marketplaceResult,
        pluginInstall: pluginAddResult,
        hook: hookInfo,
        trustReminder,
        ...(nodePathNote ? { nodePathNote } : {}),
      },
      null,
      2
    )}\n`
  );
  process.stderr.write(`\n[Seen It] ${trustReminder}\n${nodePathNote ? `[Seen It] ${nodePathNote}\n` : ''}`);
}

function uninstallCodexPlugin() {
  let pluginRemoved = 'skipped';
  let marketplaceRemoved = 'skipped';
  if (!skipCli) {
    try {
      pluginRemoved = runCodexCli(['plugin', 'remove', PLUGIN_SPEC]).trim() || 'removed';
    } catch (err) {
      pluginRemoved = `not_installed (${err.message.split('\n')[0]})`;
    }
    try {
      marketplaceRemoved = runCodexCli(['plugin', 'marketplace', 'remove', MARKETPLACE_NAME]).trim() || 'removed';
    } catch (err) {
      marketplaceRemoved = `not_registered (${err.message.split('\n')[0]})`;
    }
  }
  const hookInfo = removeCodexHook(HOOKS_JSON_PATH);
  process.stdout.write(
    `${JSON.stringify(
      {
        uninstalled: true,
        target: 'codex',
        plugin: PLUGIN_SPEC,
        pluginRemoved,
        marketplaceRemoved,
        hook: hookInfo,
      },
      null,
      2
    )}\n`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (uninstallMode) {
    uninstallCodexPlugin();
  } else {
    installCodexPlugin();
  }
}
