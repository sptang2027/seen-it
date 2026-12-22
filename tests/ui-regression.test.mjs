import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const APP_HTML_PATH = path.join(REPO_ROOT, 'ui', 'app.html');

function hasPythonPlaywright() {
  try {
    execFileSync('python3', ['-c', 'import playwright'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

test('UI regression suite in headless Chromium with strict CSP & SEP-1865 host bridge', { skip: !hasPythonPlaywright() }, () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-memory-ui-test-'));
  const scriptPath = path.join(tmpDir, 'run_ui_regression.py');
  const screenshotsDir = process.env.MEDIA_MEMORY_UI_SCREENSHOTS || '';

  const pyScript = `
import json, os, sys
from playwright.sync_api import sync_playwright

app_html_path = sys.argv[1]
shots_dir = sys.argv[2] if len(sys.argv) > 2 else ""

with open(app_html_path, "r", encoding="utf-8") as f:
    app_html = f.read()

host_template = r"""<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>SEP-1865 Test Host</title>
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;}</style>
</head>
<body>
<iframe id="appFrame"></iframe>
<script>
window.__LOG__ = {
  init: null,
  initialized: false,
  toolCalls: [],
  contextUpdates: [],
  messages: [],
  openLinks: [],
  externalRequests: [],
  prefs: { theme: "apollo", lang: "zh", tourCompleted: true, updatedAt: null },
  projects: [
    { projectKey: "proj-alpha-1111aaaa", label: "proj-alpha", sourceCount: 10, segmentCount: 14, videoCount: 2, webCount: 3, imageCount: 1, docCount: 4, lastUpdatedAt: "2026-12-22T01:00:00.000Z", isBlindBox: false },
    { projectKey: "proj-beta-2222bbbb", label: "proj-beta", sourceCount: 1, segmentCount: 1, videoCount: 0, webCount: 1, imageCount: 0, docCount: 0, lastUpdatedAt: "2026-12-20T01:00:00.000Z", isBlindBox: false }
  ],
  sources: Array.from({ length: 10 }, (_, i) => ({
    sourceId: i === 0 ? "bilibili:BV1demo00001" : (i === 1 ? "youtube:ytDemo00002" : (i === 9 ? "local:imgref09" : "local:doc" + i)),
    projectKey: "proj-alpha-1111aaaa",
    platform: i === 0 ? "bilibili" : (i === 1 ? "youtube" : (i === 9 ? "local" : (i % 2 === 0 ? "local" : "web"))),
    canonicalUrl: i === 0 ? "https://www.bilibili.com/video/BV1demo00001" : (i === 1 ? "https://www.youtube.com/watch?v=ytDemo00002" : (i === 9 ? "file:///tmp/retro-ref.png" : (i === 2 ? "file:///tmp/demo-%ZZ-legacy.md" : "file:///tmp/demo-" + i + ".md"))),
    title: i === 0 ? "阿波罗控制台演示视频（双缺口）" : ("记忆测试条目 #" + (i + 1) + " · 复古未来归档与去重验证"),
    summary: "**默认自动路由**，用于测试长列表滚动稳定性、悬停零抖动、编辑标签与视频时间轴覆盖条渲染。编号 " + (i + 1),
    tags: i === 0 ? ["视频", "去重"] : ["测试", "归档"],
    category: i <= 1 ? "video" : (i === 9 ? "image" : (i % 2 === 0 ? "doc" : "web")),
    segmentCount: 2,
    updatedAt: "2026-12-22T01:00:00.000Z",
    timeline: i === 0 ? {
      totalSec: 180, durationKnown: true, coverageRatio: 0.5556, coveredSec: 100,
      watchedIntervals: [{ startSec: 0, endSec: 60 }, { startSec: 120, endSec: 160 }],
      missingIntervals: [{ startSec: 60, endSec: 120 }, { startSec: 160, endSec: 180 }],
      segments: [
        { startSec: 0, endSec: 60, status: "watched", widthPct: 33.333 },
        { startSec: 60, endSec: 120, status: "missing", widthPct: 33.333 },
        { startSec: 120, endSec: 160, status: "watched", widthPct: 22.222 },
        { startSec: 160, endSec: 180, status: "missing", widthPct: 11.111 }
      ]
    } : null
  }))
};

const params = new URLSearchParams(location.search);
const mode = params.get("mode") || "aux_pane";
const hostTheme = params.get("hostTheme") || "light";
const initialTheme = params.get("theme") || "apollo";
const tourDone = params.get("tourDone") !== "0";
window.__LOG__.prefs.theme = initialTheme;
window.__LOG__.prefs.tourCompleted = tourDone;

const caps = mode === "global"
  ? { serverTools: {}, openLinks: {} }
  : { serverTools: {}, openLinks: {}, updateModelContext: { text: {} }, message: { text: {} } };

const frame = document.getElementById("appFrame");
const csp = "<meta http-equiv='Content-Security-Policy' content=\\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:;\\">";
const injected = window.__APP_HTML__.replace("<head>", "<head>" + csp);

function buildDetail(sourceId) {
  const s = window.__LOG__.sources.find((x) => x.sourceId === sourceId) || window.__LOG__.sources[0];
  if (!s) return { found: false, source: null, segments: [], archiveMarkdown: "", timeline: null };
  const timeline = s.timeline || (s.category === "video" ? {
    totalSec: null, durationKnown: false, watchedIntervals: [], missingIntervals: [], coveredSec: 0, coverageRatio: 0, segments: []
  } : null);
  return {
    found: true,
    projectKey: s.projectKey,
    source: s,
    timeline,
    segments: [
      { heading: "开场要点", content: "展示已覆盖区间与缺口计算。", startSec: s.timeline ? 0 : null, endSec: s.timeline ? 60 : null },
      { heading: "补充片段", content: "避免重复抓取整段视频节省 Token。", startSec: s.timeline ? 120 : null, endSec: s.timeline ? 160 : null }
    ],
    archiveMarkdown: "---\\nsource_id: " + s.sourceId + "\\n---\\n\\n# " + s.title + "\\n\\n" + s.summary
  };
}

function buildSnapshot() {
  const counts = { all: window.__LOG__.sources.length, video: 0, web: 0, image: 0, doc: 0 };
  window.__LOG__.sources.forEach((s) => { counts[s.category] = (counts[s.category] || 0) + 1; });
  return {
    projects: window.__LOG__.projects,
    activeProject: window.__LOG__.projects[0]?.projectKey || null,
    filters: { query: "", category: "all" },
    counts,
    searchMode: "list",
    sources: window.__LOG__.sources,
    selectedDetail: window.__LOG__.sources[0] ? buildDetail(window.__LOG__.sources[0].sourceId) : null,
    preferences: window.__LOG__.prefs,
    stats: { hits: 12, avoidedCount: 5, avoidedVideoSec: 270, estimatedTokensSaved: 4200 },
    totalStats: { hits: 12, avoidedCount: 5, avoidedVideoSec: 270, estimatedTokensSaved: 4200 }
  };
}

window.addEventListener("message", (ev) => {
  const msg = ev.data;
  if (!msg || msg.jsonrpc !== "2.0") return;
  const reply = (res) => frame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, result: res }, "*");

  if (msg.method === "ui/initialize") {
    window.__LOG__.init = msg.params;
    reply({
      protocolVersion: "2026-01-26",
      hostInfo: { name: "test-host", version: "1.0.0" },
      hostCapabilities: caps,
      hostContext: {
        theme: hostTheme,
        styles: {
          variables: {
            "--color-background-primary": hostTheme === "dark" ? "#1e1f24" : "#f9fafb",
            "--color-background-secondary": hostTheme === "dark" ? "#15161a" : "#f1f3f5",
            "--color-text-primary": hostTheme === "dark" ? "#f1f5f9" : "#111827",
            "--color-text-info": hostTheme === "dark" ? "#60a5fa" : "#2563eb"
          }
        }
      }
    });
    return;
  }
  if (msg.method === "ui/notifications/initialized") {
    window.__LOG__.initialized = true;
    frame.contentWindow.postMessage({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { structuredContent: buildSnapshot() }
    }, "*");
    return;
  }
  if (msg.method === "ui/update-model-context") {
    window.__LOG__.contextUpdates.push(msg.params);
    reply({});
    return;
  }
  if (msg.method === "ui/message") {
    window.__LOG__.messages.push(msg.params);
    reply({});
    return;
  }
  if (msg.method === "ui/open-link") {
    window.__LOG__.openLinks.push(msg.params);
    reply({});
    return;
  }
  if (msg.method === "com.google.antigravity/toggle-aux-pane") {
    reply({ isError: true });
    return;
  }
  if (msg.method === "tools/call") {
    const { name, arguments: args } = msg.params;
    window.__LOG__.toolCalls.push({ name, args });
    let sc = {};
    if (name === "app_set_preferences") {
      window.__LOG__.prefs = {
        theme: args.theme !== undefined ? args.theme : window.__LOG__.prefs.theme,
        lang: args.lang !== undefined ? args.lang : window.__LOG__.prefs.lang,
        tourCompleted: args.tourCompleted !== undefined ? args.tourCompleted : window.__LOG__.prefs.tourCompleted,
        updatedAt: new Date().toISOString()
      };
      sc = window.__LOG__.prefs;
    } else if (name === "app_get_preferences") {
      sc = window.__LOG__.prefs;
    } else if (name === "app_list_projects") {
      sc = { projects: window.__LOG__.projects, preferences: window.__LOG__.prefs };
    } else if (name === "app_list_sources") {
      let list = window.__LOG__.sources;
      const counts = { all: list.length, video: 0, web: 0, image: 0, doc: 0 };
      list.forEach((s) => { counts[s.category] = (counts[s.category] || 0) + 1; });
      if (args.category && args.category !== "all") list = list.filter((s) => s.category === args.category);
      if (args.query) {
        const q = args.query.toLowerCase();
        list = list.filter((s) => (s.title + " " + s.summary + " " + s.tags.join(" ")).toLowerCase().includes(q));
      }
      sc = { projectKey: args.project, mode: args.query && args.query.length <= 2 ? "like" : "list", counts, sources: list };
    } else if (name === "app_get_source_detail") {
      sc = buildDetail(args.sourceId);
    } else if (name === "app_update_source") {
      const target = window.__LOG__.sources.find((s) => s.sourceId === args.sourceId);
      if (target) {
        target.title = args.title;
        target.summary = args.summary;
        target.tags = args.tags;
      }
      sc = buildDetail(args.sourceId);
    } else if (name === "app_delete_source") {
      window.__LOG__.sources = window.__LOG__.sources.filter((s) => s.sourceId !== args.sourceId);
      sc = { deleted: true, sourceId: args.sourceId };
    } else if (name === "app_run_blindbox_check") {
      sc = {
        ok: true,
        projectKey: "blindbox-self-check-deadbeef",
        sourceId: "web:blindbox001",
        code: args.code || "蓝鲸7742",
        steps: [
          { id: "write", label: "写入本地 SQLite + Markdown 归档", passed: true, detail: "2 段切片已落盘" },
          { id: "dedupe", label: "带追踪参数别名 URL 查重命中", passed: true, detail: "计算出 2 段缺口" },
          { id: "search", label: "短词与完整暗号双检索命中", passed: true, detail: "LIKE + FTS5 命中" },
          { id: "isolation", label: "跨项目隔离验证", passed: true, detail: "隔离项目返回 0 条" }
        ]
      };
    } else if (name === "app_clear_blindbox_check") {
      sc = { cleared: true };
    } else if (name === "app_list_candidate_projects") {
      sc = {
        candidates: [
          { projectKey: "proj-alpha-1111aaaa", label: "proj-alpha", rootPath: "/tmp/proj-alpha", group: "connected", sourceCount: 10 },
          { projectKey: "proj-seen-3333cccc", label: "proj-seen", rootPath: "/tmp/proj-seen", group: "seen", sourceCount: 0 },
          { projectKey: "proj-local-4444dddd", label: "my-notes", rootPath: "/tmp/my-notes", group: "suggested", sourceCount: 0 }
        ]
      };
    } else if (name === "app_scan_projects_batch") {
      sc = {
        results: (args.projects || []).map((p) => ({ ok: true, projectKey: "proj-seen-3333cccc", label: p.rootDir.split("/").pop(), addedLinks: 3, addedVideos: 1, addedPdfs: 2, skippedExisting: 0 })),
        totals: { projects: (args.projects || []).length, addedLinks: 3, addedVideos: 1, addedPdfs: 2, skippedExisting: 0, truncated: 0 }
      };
    } else if (name === "app_pick_folder") {
      sc = { supported: true, cancelled: false, path: "/tmp/picked-from-finder", label: "picked-from-finder", projectKey: "picked-from-finder-5555eeee" };
    } else if (name === "app_check_update") {
      sc = { status: "no_release", currentVersion: "0.3.0", latestVersion: "0.3.0", hasUpdate: false, repoUrl: "https://github.com/sptang2027/seen-it", notes: "" };
    } else if (name === "app_open_local_file") {
      sc = { opened: true, filePath: "/tmp/demo-2.md", reveal: Boolean(args.reveal) };
    }
    reply({ structuredContent: sc, content: [{ type: "text", text: JSON.stringify(sc) }] });
    return;
  }
});

frame.srcdoc = injected;
</script>
</body>
</html>
"""

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    try:
        def load_host(mode="aux_pane", host_theme="light", width=1100, height=720, theme="apollo", tour_done=True):
            ctx = browser.new_context(viewport={"width": width, "height": height})
            page = ctx.new_page()
            console_errors = []
            page_errors = []
            external_reqs = []
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            page.on("request", lambda r: external_reqs.append(r.url) if r.url.startswith(("http://", "https://")) and not r.url.startswith("http://127.0.0.1") else None)
            safe_app_json = json.dumps(app_html).replace("</", "<\\\\/")
            injected_host = host_template.replace("window.__APP_HTML__", safe_app_json)
            page.route("http://127.0.0.1:48123/**", lambda route: route.fulfill(status=200, content_type="text/html; charset=utf-8", body=injected_host))
            page.goto(f"http://127.0.0.1:48123/host?mode={mode}&hostTheme={host_theme}&theme={theme}&tourDone={'1' if tour_done else '0'}")
            frame = page.frame_locator("#appFrame")
            frame.locator(".mem-card").first.wait_for(state="visible", timeout=5000)
            return ctx, page, frame, console_errors, page_errors, external_reqs

        # 1. aux_pane wide check: Apollo rich palette, zero <select>, zero external requests, hover never calls scrollIntoView
        ctx, page, frame, cerr, perr, ext = load_host("aux_pane", "light", 1100, 720, "apollo")
        try:
            assert frame.locator("select").count() == 0, "native <select> found"
            assert len(ext) == 0, f"external requests detected: {ext}"
            assert len(perr) == 0, f"page errors: {perr}"
            assert len(cerr) == 0, f"console errors: {cerr}"

            log = page.evaluate("() => window.__LOG__")
            assert log["init"]["protocolVersion"] == "2026-01-26"
            assert log["initialized"] is True

            # Verify Apollo original rich palette (not bleached!)
            colors = frame.locator("html").evaluate("""() => {
              const h = getComputedStyle(document.querySelector('.topbar')).backgroundColor;
              const c = getComputedStyle(document.querySelector('.mem-card:not(.is-selected)')).backgroundColor;
              const d = getComputedStyle(document.querySelector('.detail-pane')).backgroundColor;
              return { header: h, card: c, detail: d };
            }""")
            assert colors["header"] == "rgb(215, 156, 59)", f"Apollo header wrong: {colors['header']}"
            assert colors["card"] == "rgb(235, 230, 216)", f"Apollo card wrong: {colors['card']}"
            assert colors["detail"] == "rgb(35, 45, 48)", f"Apollo detail wrong: {colors['detail']}"

            # Verify aux_pane buttons are visible and emit proper host requests
            assert frame.get_by_role("button", name="引用到对话", exact=True).is_visible()
            assert frame.get_by_role("button", name="追问这段", exact=True).is_visible()
            frame.get_by_role("button", name="引用到对话", exact=True).click()
            frame.get_by_role("button", name="追问这段", exact=True).click()
            page.wait_for_timeout(120)
            log2 = page.evaluate("() => window.__LOG__")
            assert len(log2["contextUpdates"]) == 1
            assert len(log2["messages"]) == 1

            # Verify hover NEVER calls scrollIntoView and preserves scrollTop
            inner_frame = page.frames[1]
            inner_frame.evaluate("""() => {
              window.__SCROLL_INTO_VIEW_CALLS__ = 0;
              const orig = Element.prototype.scrollIntoView;
              Element.prototype.scrollIntoView = function(...args) {
                window.__SCROLL_INTO_VIEW_CALLS__ += 1;
                return orig.apply(this, args);
              };
            }""")
            list_pane = frame.locator("#listPane")
            list_pane.evaluate("el => el.scrollTop = 180")
            before_scroll = list_pane.evaluate("el => el.scrollTop")
            # Dispatch mouseenter/mouseover on every card AND real hover on visible cards
            for idx in [0, 1, 2, 3, 4, 5]:
                frame.locator(f".mem-card[data-index='{idx}']").dispatch_event("mouseenter")
                frame.locator(f".mem-card[data-index='{idx}']").dispatch_event("mouseover")
            frame.locator(".mem-card[data-index='2']").hover()
            page.wait_for_timeout(150)
            hover_calls = inner_frame.evaluate("() => window.__SCROLL_INTO_VIEW_CALLS__")
            after_scroll = list_pane.evaluate("el => el.scrollTop")
            assert hover_calls == 0, f"scrollIntoView called on hover {hover_calls} times"
            assert abs(after_scroll - before_scroll) <= 2, f"scrollTop jumped from {before_scroll} to {after_scroll}"

            # Verify keyboard ArrowDown IS allowed to scrollIntoView
            list_pane.focus()
            page.keyboard.press("ArrowDown")
            page.keyboard.press("ArrowDown")
            page.wait_for_timeout(120)
            kbd_calls = inner_frame.evaluate("() => window.__SCROLL_INTO_VIEW_CALLS__")
            assert kbd_calls >= 1, "keyboard navigation did not scrollIntoView"

            # Verify no horizontal overflow
            overflow_wide = inner_frame.evaluate("() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1")
            assert not overflow_wide, "horizontal overflow on wide viewport"

            assert frame.locator("#statHits").inner_text() == "12 次"
            assert frame.locator("#statAvoided").inner_text() == "5 份"
            assert frame.locator("#statVideo").inner_text() == "4 分 30 秒"
            assert frame.locator("#statTokens").inner_text() == "~4.20k"
            # Plain-language UI checks: no raw ** in card snippet, no LIST badge when query is empty
            first_snippet = frame.locator(".card-snippet").first.inner_text()
            assert "**" not in first_snippet, f"raw markdown leaked into card snippet: {first_snippet}"
            assert not frame.locator("#searchModeBadge").is_visible(), "search mode badge should be hidden when query is empty"
            assert not frame.locator("#clearSearchBtn").is_visible(), "clear search x should be hidden when query is empty"
            assert frame.locator(".sub-card .seg-content strong").count() >= 1, "rich text should render <strong>"
            frame.locator("#searchInput").fill("测试")
            page.wait_for_timeout(50)
            assert frame.locator("#clearSearchBtn").is_visible(), "clear search x should appear when query is non-empty"
            frame.locator("#clearSearchBtn").click()
            page.wait_for_timeout(50)
            assert not frame.locator("#clearSearchBtn").is_visible()

            if shots_dir:
                os.makedirs(shots_dir, exist_ok=True)
                page.screenshot(path=os.path.join(shots_dir, "apollo-light.png"))

            # Verify custom theme dropdown persists via app_set_preferences
            for tid, label in [("mint", "薄荷鼠尾草画报"), ("sky", "加州晴空机柜"), ("host", "跟随系统")]:
                frame.locator("#themeBtn").click()
                frame.locator(f".dd-option[data-theme-id='{tid}']").click()
                page.wait_for_timeout(100)
                assert frame.locator("html").get_attribute("data-theme") == tid
                if tid == "host":
                    assert frame.locator("#themeBtnLabel").inner_text() == "跟随系统"
                saved_theme = page.evaluate("() => window.__LOG__.prefs.theme")
                assert saved_theme == tid, f"theme {tid} not persisted: {saved_theme}"
                if shots_dir and tid == "mint":
                    page.screenshot(path=os.path.join(shots_dir, "mint-light.png"))
                if shots_dir and tid == "sky":
                    page.screenshot(path=os.path.join(shots_dir, "sky-light.png"))

            # Test host-context-changed dark mode update (partial vars must NOT leak stale light backgrounds!)
            page.evaluate("""() => {
              document.getElementById('appFrame').contentWindow.postMessage({
                jsonrpc: '2.0',
                method: 'ui/notifications/host-context-changed',
                params: { theme: 'dark', styles: { variables: { '--color-background-primary': '#1b1d22', '--color-text-primary': '#f3f4f6' } } }
              }, '*');
            }""")
            page.wait_for_timeout(100)
            assert frame.locator("html").get_attribute("data-host-theme") == "dark"
            dark_luminance = frame.locator("html").evaluate("""() => {
              const parseLum = (cssColor) => {
                const m = cssColor.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
                if (!m) return 1;
                return (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
              };
              const topBg = getComputedStyle(document.querySelector('.topbar')).backgroundColor;
              const detBg = getComputedStyle(document.querySelector('.detail-pane')).backgroundColor;
              const topFg = getComputedStyle(document.querySelector('.brand-title')).color;
              const detFg = getComputedStyle(document.querySelector('.detail-title')).color;
              return { topBg, detBg, topBgLum: parseLum(topBg), detBgLum: parseLum(detBg), topFgLum: parseLum(topFg), detFgLum: parseLum(detFg) };
            }""")
            assert dark_luminance["topBgLum"] < 0.35 and dark_luminance["topFgLum"] > 0.65, f"host-dark topbar contrast broken: {dark_luminance}"
            assert dark_luminance["detBgLum"] < 0.35 and dark_luminance["detFgLum"] > 0.65, f"host-dark detail contrast broken: {dark_luminance}"
            if shots_dir:
                page.screenshot(path=os.path.join(shots_dir, "host-dark.png"))

            # Test ZH -> EN live language switch (button displays CURRENT language!) and server persistence
            assert frame.locator("#langToggleBtn").inner_text() == "中"
            frame.locator("#langToggleBtn").click()
            page.wait_for_timeout(120)
            assert frame.locator("#langToggleBtn").inner_text() == "EN"
            assert frame.locator("#openBlindBoxBtn").inner_text() == "Self-Check"
            assert frame.locator("#openGuideBtn").inner_text() == "Guide"
            assert frame.locator("#refreshBtn").inner_text() == "Refresh"
            assert page.evaluate("() => window.__LOG__.prefs.lang") == "en"
            if shots_dir:
                page.screenshot(path=os.path.join(shots_dir, "host-dark-en.png"))
            frame.locator("#langToggleBtn").click()
            page.wait_for_timeout(100)
            assert frame.locator("#langToggleBtn").inner_text() == "中"
            assert frame.locator("#openBlindBoxBtn").inner_text() == "功能自检"
            assert page.evaluate("() => window.__LOG__.prefs.lang") == "zh"

            # Test local file fallback opens via app_open_local_file when aux pane refuses
            # Also verify illegal % in legacy file:// URL renders safely without crashing
            frame.locator(".mem-card[data-index='2']").click()
            page.wait_for_timeout(120)
            assert "%ZZ" in frame.locator(".detail-meta").inner_text(), "malformed % file URL should render raw path safely"
            assert len(perr) == 0, f"page error on malformed % file URL: {perr}"
            frame.get_by_role("button", name="打开原文件", exact=True).click()
            page.wait_for_timeout(150)
            open_local_calls = page.evaluate("() => window.__LOG__.toolCalls.filter(c => c.name === 'app_open_local_file').length")
            assert open_local_calls == 1, f"expected app_open_local_file fallback, got {open_local_calls}"

            # Test keyboard focus + Enter selects the focused card (2nd card, index 1)
            frame.locator(".mem-card[data-index='1']").focus()
            page.keyboard.press("Enter")
            page.wait_for_timeout(120)
            assert "记忆测试条目 #2" in frame.locator(".detail-title").inner_text(), "Enter on focused 2nd card should select it"
            assert "已归档摘要" in frame.locator(".detail-pane").inner_text(), "video without watched progress should display refined empty timeline hint"

            # Test inline edit + save tags
            frame.get_by_role("button", name="编辑", exact=True).click()
            frame.locator("#editTitle").fill("已编辑的新标题")
            frame.locator("#editTagInput").fill("新标签X")
            frame.locator("#editTagInput").press("Enter")
            frame.get_by_role("button", name="保存修改", exact=True).click()
            page.wait_for_timeout(150)
            assert "已编辑的新标题" in frame.locator(".detail-title").inner_text()

            # Test interactive spotlight tour replays from top-bar button
            frame.locator("#openGuideBtn").click()
            frame.locator("#tourPopover.is-open").wait_for(state="visible", timeout=2000)
            assert "0 Token" in frame.locator("#tourPopover").inner_text()
            assert "1 / 5" in frame.locator("#tourStepPill").inner_text()
            frame.locator("#tourNextBtn").click()
            page.wait_for_timeout(120)
            assert "2 / 5" in frame.locator("#tourStepPill").inner_text()
            frame.locator("#tourPrevBtn").click()
            page.wait_for_timeout(120)
            assert "1 / 5" in frame.locator("#tourStepPill").inner_text()
            if shots_dir:
                page.screenshot(path=os.path.join(shots_dir, "tour-step1.png"))
            frame.locator("#tourSkipBtn").click()
            page.wait_for_timeout(100)
            assert not frame.locator("#tourPopover.is-open").is_visible()

            # Test project picker & batch scan modal (+ focus trap & restore)
            frame.locator("#scanProjectBtn").focus()
            frame.locator("#scanProjectBtn").click()
            frame.locator("#scanModal.is-open").wait_for(state="visible", timeout=2000)
            page.wait_for_timeout(100)
            in_modal_start = inner_frame.evaluate("() => document.getElementById('scanModal').contains(document.activeElement)")
            assert in_modal_start, "focus should move into scanModal on open"
            for _ in range(16):
                page.keyboard.press("Tab")
                still_in = inner_frame.evaluate("() => document.getElementById('scanModal').contains(document.activeElement)")
                assert still_in, "Tab focus escaped scanModal"
            frame.locator("#scanSelectAllBtn").click()
            page.wait_for_timeout(80)
            assert "3" in frame.locator("#runBatchScanBtn").inner_text()
            # Test native Finder folder picker button adds folder automatically
            frame.locator("#scanCustomToggleBtn").click()
            page.wait_for_timeout(120)
            assert "4" in frame.locator("#runBatchScanBtn").inner_text()
            assert "picked-from-finder" in frame.locator("#scanList").inner_text()
            if shots_dir:
                page.screenshot(path=os.path.join(shots_dir, "scan-picker.png"))
            # Test opt-in GitHub checkbox defaults unchecked and updates hint text when toggled
            assert not frame.locator("#scanIncludeGithubCb").is_checked()
            assert "噪音" in frame.locator("#scanIncludeGithubHint").inner_text()
            frame.locator("#scanIncludeGithubCb").check()
            page.wait_for_timeout(60)
            assert "仅收录干净的" in frame.locator("#scanIncludeGithubHint").inner_text()
            frame.locator("#runBatchScanBtn").click()
            page.wait_for_timeout(180)
            assert "新增 3 链接" in frame.locator("#scanBatchResult").inner_text()
            frame.locator("#closeScanModalBtn").click()
            page.wait_for_timeout(80)
            restored_id = inner_frame.evaluate("() => document.activeElement && document.activeElement.id")
            assert restored_id == "scanProjectBtn", f"expected focus restored to scanProjectBtn, got {restored_id}"

            # Test blind box self-check modal
            frame.locator("#openBlindBoxBtn").click()
            frame.locator("#runBlindBoxBtn").click()
            page.wait_for_timeout(180)
            assert "4 / 4 项校验通过" in frame.locator("#blindBoxResult").inner_text()
            frame.locator("#closeBlindBoxBtn").click()

            # Test inline delete confirmation (no native confirm)
            frame.get_by_role("button", name="删除", exact=True).click()
            frame.get_by_role("button", name="确认删除", exact=True).click()
            page.wait_for_timeout(150)
            del_calls = page.evaluate("() => window.__LOG__.toolCalls.filter(c => c.name === 'app_delete_source').length")
            assert del_calls == 1
        finally:
            ctx.close()

        # 2. global view capability gating + narrow aux pane overflow check
        ctx2, page2, frame2, cerr2, perr2, ext2 = load_host("global", "dark", 390, 720, "apollo")
        try:
            assert len(cerr2) == 0 and len(perr2) == 0 and len(ext2) == 0
            assert frame2.get_by_role("button", name="引用到对话").count() == 0, "cite button must be hidden in global view"
            assert frame2.get_by_role("button", name="追问这段").count() == 0, "ask button must be hidden in global view"
            overflow_narrow = page2.frames[1].evaluate("() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1")
            assert not overflow_narrow, "horizontal overflow on narrow viewport"
            if shots_dir:
                page2.screenshot(path=os.path.join(shots_dir, "apollo-dark-narrow.png"))
        finally:
            ctx2.close()
        # 3. Verify NO right-edge button clipping across critical split/stack widths
        for w in [740, 860, 1024]:
            ctxw, pagew, framew, cerrw, perrw, extw = load_host("aux_pane", "light", w, 720, "mint")
            try:
                assert len(cerrw) == 0 and len(perrw) == 0 and len(extw) == 0
                clip_info = pagew.frames[1].evaluate("""() => {
                  const vw = document.documentElement.clientWidth;
                  const ids = ['#openGuideBtn', '#openBlindBoxBtn', '#refreshBtn'];
                  const clipped = [];
                  for (const sel of ids) {
                    const el = document.querySelector(sel);
                    if (el && el.getBoundingClientRect().right > vw + 1) {
                      clipped.push({ sel, right: el.getBoundingClientRect().right, vw });
                    }
                  }
                  const tab = document.querySelector('.pill-tab:last-child');
                  if (tab && tab.getBoundingClientRect().right > vw + 1) {
                    clipped.push({ sel: '.pill-tab:last-child', right: tab.getBoundingClientRect().right, vw });
                  }
                  return { vw, scrollW: document.documentElement.scrollWidth, clipped };
                }""")
                assert clip_info["scrollW"] <= clip_info["vw"] + 1, f"width {w} overflows horizontally: {clip_info}"
                assert len(clip_info["clipped"]) == 0, f"width {w} clips buttons on right: {clip_info}"
            finally:
                ctxw.close()
        # 4. First-time visitor auto-opens spotlight tour, walks all 5 steps, and persists tourCompleted=True
        ctxt, paget, framet, cerrt, perrt, extt = load_host("aux_pane", "light", 1024, 720, "mint", tour_done=False)
        try:
            assert len(cerrt) == 0 and len(perrt) == 0 and len(extt) == 0
            framet.locator("#tourPopover.is-open").wait_for(state="visible", timeout=2000)
            for step_num in range(1, 6):
                assert f"{step_num} / 5" in framet.locator("#tourStepPill").inner_text()
                pop_box = paget.frames[1].evaluate("""() => {
                  const r = document.querySelector('#tourPopover').getBoundingClientRect();
                  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight };
                }""")
                assert pop_box["left"] >= 0 and pop_box["top"] >= 0, f"tour step {step_num} out top-left: {pop_box}"
                assert pop_box["right"] <= pop_box["vw"] + 1 and pop_box["bottom"] <= pop_box["vh"] + 1, f"tour step {step_num} clipped: {pop_box}"
                if shots_dir and step_num == 4:
                    paget.screenshot(path=os.path.join(shots_dir, "tour-5step-4.png"))
                framet.locator("#tourNextBtn").click()
                paget.wait_for_timeout(120)
            assert not framet.locator("#tourPopover.is-open").is_visible()
            assert paget.evaluate("() => window.__LOG__.prefs.tourCompleted") is True
        finally:
            ctxt.close()
    finally:
        browser.close()

print("UI_REGRESSION_OK")
`;

  fs.writeFileSync(scriptPath, pyScript, 'utf8');
  try {
    const out = execFileSync('python3', [scriptPath, APP_HTML_PATH, screenshotsDir], {
      encoding: 'utf8',
      timeout: 14000,
    });
    assert.match(out, /UI_REGRESSION_OK/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
