#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_DIR_NAME = 'media-memory';

const args = process.argv.slice(2);
const targetArg = args.find((a) => a.startsWith('--target='));
const targetRoot = targetArg
  ? path.resolve(targetArg.slice('--target='.length))
  : path.join(os.homedir(), '.gemini', 'config', 'plugins', PLUGIN_DIR_NAME);

const COPY_ITEMS = [
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  'hooks',
  'assets',
  'rules',
  'ui',
  'src',
  'README.md',
  'LICENSE',
];

function assertSafeTarget(dest) {
  const resolved = path.resolve(dest);
  const parsed = path.parse(resolved);
  if (
    resolved === parsed.root ||
    resolved === os.homedir() ||
    resolved === REPO_ROOT ||
    REPO_ROOT.startsWith(resolved + path.sep)
  ) {
    throw new Error(`Refusing to install plugin into unsafe path: ${resolved}`);
  }
  return resolved;
}

function validateManifest(manifestPath) {
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const data = JSON.parse(raw);
  const allowed = new Set([
    'name',
    'displayName',
    'description',
    'version',
    'logo',
    'suggestedPrompts',
    'author',
    'homepage',
    'repository',
    'disabled',
  ]);
  for (const key of Object.keys(data)) {
    if (!allowed.has(key)) {
      throw new Error(`Unsupported top-level field in plugin.json: ${key}`);
    }
  }
  if (!data.name || !data.displayName || !data.version) {
    throw new Error('plugin.json must include name, displayName, and version');
  }
  if (!Array.isArray(data.suggestedPrompts) || data.suggestedPrompts.length !== 3) {
    throw new Error('plugin.json suggestedPrompts should contain exactly 3 items');
  }
  return data;
}

function installPlugin() {
  const dest = assertSafeTarget(targetRoot);
  const manifest = validateManifest(path.join(REPO_ROOT, 'plugin.json'));

  const appHtmlPath = path.join(REPO_ROOT, 'ui', 'app.html');
  if (!fs.existsSync(appHtmlPath)) {
    throw new Error(`Missing UI bundle: ${appHtmlPath}`);
  }

  // Preflight: ensure every required source exists before modifying target
  for (const item of COPY_ITEMS) {
    const srcPath = path.join(REPO_ROOT, item);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing required plugin asset: ${srcPath}`);
    }
  }

  fs.mkdirSync(dest, { recursive: true });
  for (const item of COPY_ITEMS) {
    const srcPath = path.join(REPO_ROOT, item);
    const dstPath = path.join(dest, item);
    fs.rmSync(dstPath, { recursive: true, force: true });
    fs.cpSync(srcPath, dstPath, { recursive: true });
  }

  // Ensure CLI stays executable
  const cliPath = path.join(dest, 'src', 'cli.mjs');
  if (fs.existsSync(cliPath)) {
    fs.chmodSync(cliPath, 0o755);
  }

  process.stdout.write(
    `${JSON.stringify(
      {
        installed: true,
        name: manifest.name,
        version: manifest.version,
        target: dest,
        files: COPY_ITEMS,
      },
      null,
      2
    )}\n`
  );
}

installPlugin();
