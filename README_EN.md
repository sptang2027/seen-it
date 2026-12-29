<div align="center">
  <img src="./assets/logo.svg" width="84" height="84" alt="Seen It Logo" />
  <h1>Seen It</h1>
  <p><strong>Remember watched videos, articles, and repos for your AI agents — skip re-fetching, save tokens, and reuse memory across projects &amp; tools.</strong></p>
  <p><em>Automatic link deduplication, second-level video timestamp gap tracking, natural-language recall, and safe read-only cross-project sharing — all stored locally on your machine.</em></p>

  <p>
    <img src="https://img.shields.io/badge/Token%20Saving-Local%20Cache-D79C3B?style=flat-square" alt="Token Saving" />
    <img src="https://img.shields.io/badge/Cross--Agent-Shared%20Store-2D6E96?style=flat-square" alt="Cross-Agent Shared" />
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22.13-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 22.13" />
    <img src="https://img.shields.io/badge/License-MIT-4F8C7C?style=flat-square" alt="MIT License" />
  </p>

  <p><a href="./README.md">简体中文</a> | <strong>English</strong> | <a href="./AGENTS.md">AI Agent Install Guide (AGENTS.md)</a> | <a href="./llms.txt">llms.txt</a></p>
</div>

<p align="center">
  <img src="./docs/screenshots/theme-sky.png" alt="Seen It — Sky Cabinet theme (English UI)" width="100%" />
  <br />
  <sub><em>Sky Cabinet theme with native English UI: live token-savings strip on top, dual-gap video coverage timeline (blue = remembered, orange-red = missing) on the right.</em></sub>
</p>

---

## What Seen It Is & What It Does for You

**Seen It** ([`sptang2027/seen-it`](https://github.com/sptang2027/seen-it)) is a local-first media memory **MCP server (Model Context Protocol) and native Antigravity plugin** built for **Antigravity, Codex, Claude Code, and Cursor**. It supports YouTube, Bilibili, Xiaohongshu, Douyin, X/Twitter, GitHub, Zhihu, Juejin, Medium, Substack, arXiv, and local Markdown / PDF files.

When you use AI agents to watch tutorials, read long articles, and research repositories, three hidden wastes drain tokens and patience: **re-fetching the exact same URL in a new chat, re-processing the first half of a video you already watched yesterday, and watching your agent wander through hundreds of local files when you ask a casual recall question.**

**Seen It** runs quietly in the background — you rarely even need to open its panel — and speeds up four everyday workflows automatically:

| Everyday Scenario | Without Seen It | With Seen It (silent background) |
| --- | --- | --- |
| Re-pasting a video/article link with different share params | Treated as brand-new; re-fetches full content, burning thousands of tokens | Matched in `<100ms` to one canonical ID; reuses archived notes |
| Watched `00:00–04:00` yesterday, asking for `03:00–10:00` today | Re-processes the full video from `00:00` | Computes the exact gap and **inspects only `04:00–10:00`** |
| Asking "what did that rendering video say?" across hundreds of notes | Lists dirs → searches repeatedly → reads full files (3–6 turns) | Instant local search returning only the 2–3 most relevant slices |
| Public video watched in Project A, needed in Project B or another agent | Memory siloed; fetched and scanned from scratch | **Read-only cross-project reuse** for public URLs + shared store across agents |

---

## How It Saves Tokens & Time

The architecture follows three simple rules: **zero idle cost, nudge only on hits, and fetch only missing video segments.**

1. **Idle archives = 0 tokens**
   Every summary, slice, and timestamp stays on disk in SQLite + Markdown. Nothing is stuffed into your prompt at session startup.
2. **Passive `PreInvocation` hook = `<100ms` silent check**
   Normal chats and empty projects return immediately with zero overhead. Only when your prompt contains a known URL or expresses a recall intent (without negations like "don't search other projects") does the hook inject a 1–2 line reminder to check local memory first.
3. **Duplicate links = short slices instead of full re-fetches**
   When a URL shows up again, your agent calls `memory_get_segments` to read concise archived takeaways instead of hitting the web or re-transcribing the whole page/video.
4. **Long videos = exact interval merging & gap-only fetching**
   - **Monday · Chat A**: You summarize `00:00–04:00` of a 10-minute video → Seen It silently saves key notes and marks `[00:00, 04:00]` watched.
   - **Wednesday · Chat B / Project B**: You paste the same video with different tracking params (`?si=...`, `#t=180`) and ask about `03:00–10:00`.
   - **Gap check**: Seen It resolves both URLs to the same video ID, recognizes `[03:00, 04:00]` is already covered, and returns the single gap `[04:00, 10:00]`.
   - **Incremental update**: Your agent reuses old notes for `03:00–04:00`, fetches only `04:00–10:00`, and updates coverage to `[00:00, 10:00]`.

---

## How Search & History Indexing Work

### 1. Canonical URL Cleanup
Share links from YouTube, Bilibili, X, Xiaohongshu, Douyin, and web pages carry noisy query params (`utm_*`, `spm_id_from`, `vd_source`, `si`, `fbclid`, `#t=180`). `src/canonical.mjs` strips tracking clutter and playback offsets into one canonical `sourceId` while keeping meaningful Bilibili multi-part numbers (`?p=2`) separate.

### 2. Dual-Engine CJK & English Search
- Queries with tokens `>= 3` characters run through **SQLite FTS5 `trigram`** with BM25 ranking;
- Queries containing **1–2 character Chinese words** or short English terms (`AI`, `3D`) seamlessly fall back to parameterized **`LIKE`** matching so short keywords never come up empty.

### 3. One-Click Project History Scan (0 Tokens)
Already have a folder full of notes, PDFs, and collected links? Open **Scan Links**, check the folders you want, and index locally with zero token spend (skipping `node_modules`, caches, and image textures):
- **Dedicated Notes vs. Link Lists**: A note focused on 1–2 media links with substantial body text (`>= 160` chars) imports its real title, summary, and chapter slices for instant reuse; multi-link digest lists stay lightweight placeholders so they are never mistaken for "already watched".
- **Real Historical Dates**: Reads dates from Markdown headings and note text before falling back to file modification time.
- **Optional GitHub Repo Capture**: Off by default to avoid README badge/issue noise; enable it to capture clean `github.com/owner/repo` homepages only.

### 4. Cross-Project Public Reuse & Cross-Agent Sharing
- Data lives in `~/.local/share/media-memory-mcp/`, completely decoupled from any single IDE. **Antigravity, Codex, Claude Code, and Cursor** on the same machine share one unified store with zero re-scanning.
- Public media and open-source links are reused read-only across projects; local `file://` files, local-note imports (`archivedFromDoc`), private/IP/unknown hosts, and all writes remain strictly isolated per project.

> Powered purely by Node.js `>= 22.13` built-ins (`node:sqlite` + readable YAML-frontmatter Markdown) — no Docker, no cloud vector DB, no `npm install`, 100% local privacy.

---

## Theme Gallery (Synthetic Demo Data)

Single-file inline HTML panel (zero CDN, strict CSP `default-src 'none'`) with **live EN / 中文 switching**, **5-step spotlight tour**, **multi-project batch scanner**, **built-in self-check**, and **4 server-persisted themes**.

| Apollo Console (Chinese UI) | Mint Sage (Chinese UI) |
| --- | --- |
| ![Apollo Console Theme](./docs/screenshots/theme-apollo.png) | ![Mint Sage Theme](./docs/screenshots/theme-mint.png) |

> Also includes a 4th **Follow System** theme that adapts automatically to host light/dark mode.

---

## Quick Install

### Easiest Way: Ask Your AI Agent to Install It

This repo ships with [`AGENTS.md`](./AGENTS.md) and [`llms.txt`](./llms.txt) so any AI agent can recognize and configure it automatically. Just paste this prompt into Antigravity, Codex, Claude Code, or Cursor:

```text
Please install and set up https://github.com/sptang2027/seen-it for me.
```

Requires Node.js `>= 22.13.0`.

### Option 1: Antigravity Native Plugin (Recommended)

```bash
git clone https://github.com/sptang2027/seen-it.git
cd seen-it
npm run install:plugin
```

Open and enable `Seen It` in Antigravity (`rules/AGENTS.md` and `hooks.json` activate silently in the background).

### Option 2: Codex Native Plugin (Recommended, shares store with Antigravity)

```bash
git clone https://github.com/sptang2027/seen-it.git
cd seen-it
npm run install:codex
```

`Seen It` appears natively in Codex's **Plugins** page with auto-approved MCP tools, the bundled `seen-it` silent workflow skill, and a non-destructive `UserPromptSubmit` hook merged into `~/.codex/hooks.json`. Calling `open_memory_board` (or running `node src/cli.mjs --board`) launches the token-protected localhost visual board; run `npm run uninstall:codex` to uninstall cleanly.

### Option 3: Standard MCP stdio Client (Claude Code / Cursor)

```json
{
  "mcpServers": {
    "media-memory": {
      "command": "node",
      "args": ["/path/to/seen-it/src/cli.mjs"],
      "env": {
        "MEDIA_MEMORY_HOME": "/path/to/your-memory-store"
      }
    }
  }
}
```

> Point `MEDIA_MEMORY_HOME` to a synced folder if you want to share archives across devices.

---

## 30-Second Self-Check

1. Open the `Seen It` panel (or call `open_memory_board`).
2. Click **Self-Check** in the top-right corner and run the test with code `蓝鲸7742` (or any string you like).
3. It writes to an isolated `blindbox-self-check` project and verifies all 4 steps: local SQLite + Markdown write, tracked-URL deduplication & gap calculation, short `LIKE` + full `FTS5` search, and cross-project isolation.
4. Click **Clear demo records** when done — zero impact on real archives or token-savings stats.

---

## FAQ & Core Strengths

### 1. Do I need to open the panel every day?
No. Once enabled, the rules and background hook work silently during normal chats: known links are reused automatically, and newly analyzed content is saved automatically. The panel is just for inspecting timelines, editing tags, scanning existing folders, or checking cumulative savings.

### 2. Will storing hundreds of items bloat my context window?
No. Archives sit passively on disk at **0 idle tokens**. Only matching URLs or recall prompts inject a 1–2 line hint, and searches return only the top relevant slices.

### 3. Could cross-project sharing leak my private docs, resumes, or internal URLs?
No. Queries default to strict single-project scope. When cross-project read-only lookup runs, it enforces an explicit **public platform allowlist** (YouTube, Bilibili, Xiaohongshu, Douyin, X, GitHub, Zhihu, Juejin, Medium, Substack, arXiv). Local `file://` files, local-note imports (`archivedFromDoc`), private IPs, internal/unknown domains, and placeholders are always excluded. Explicit "don't search other projects" phrasing immediately disables cross-project lookup.

### 4. Will automated link collectors insert duplicates or trigger unwanted re-reads?
No. Scans and saves deduplicate by canonical `sourceId` (ignoring share params and timestamps). Multi-link digest lists are stored as lightweight placeholders (`isPlaceholder: true`) — never auto-fetched and never counted in token savings.

### 5. Can I keep my memory when switching agents or computers?
Yes. Point Codex, Claude Code, or Cursor to the same `src/cli.mjs` server on your machine to share one live store; copy `~/.local/share/media-memory-mcp/` (or set `MEDIA_MEMORY_HOME`) to move across machines.

### 6. What are Seen It's core strengths and who is it built for?

**Core Strengths**
- **Real token & time savings**: skips duplicate link fetches and tracks exact watched video intervals so follow-ups read only missing gaps.
- **Strong privacy & clear boundaries**: 100% local storage; public media reuses safely across projects while private files, internal hosts, and all writes stay isolated.
- **Fast bilingual retrieval**: SQLite FTS5 trigram + parameterized `LIKE` fallback catches both long phrases and 1–2 char CJK terms in milliseconds.
- **Human-readable & portable**: every entry mirrors to standard Markdown and works seamlessly across multiple AI agents.
- **Effortless setup**: no database daemon, Docker, or external packages required; includes a visual panel, 4 themes, live EN/ZH toggle, 5-step tour, and built-in self-check.

**Built For**
- Developers, researchers, and creators who frequently share videos, posts, docs, and GitHub repos with AI agents;
- Users working across Antigravity, Codex, Claude Code, or Cursor who want one unified local media memory;
- Privacy-conscious power users who want faster recall and lower token usage without uploading data to third-party clouds.

---

## Verification & Eval

```bash
npm run check   # Syntax check across src / hooks / tests / evals / scripts
npm test        # Unit, cross-project security, MCP protocol & Chromium UI regression tests
npm run eval    # Offline golden eval suite (all 6 metrics at 100%)
```

## Companion Tools (Modular · Use Independently)

Each tool is an independent repository that works standalone or combines into a seamless **Monitor → Find → Mark → Remember → Relay** workflow:

| Tool | What it solves |
| --- | --- |
| [**agy-region-unblock**](https://github.com/sptang2027/agy-region-unblock) | Region-check fix (`403`/`400`) and No-TUN smart proxy routing for Antigravity |
| [**agy-plus**](https://github.com/sptang2027/agy-plus) | **Monitor** — Antigravity quota &amp; context dual-ring HUD, API spend/budget tracker &amp; 75%/90% `/compact` reminders |
| [**agent-finder**](https://github.com/sptang2027/agent-finder) | **Find** — edge fisheye timeline &amp; cross-conversation full-text search across desktops |
| [**agent-mark**](https://github.com/sptang2027/agent-mark) | **Mark** — non-blocking inline, paragraph &amp; native voice annotations on desktop |
| **seen-it** *(this repo)* | **Remember** — local memory for watched videos, links, docs &amp; reference images to skip re-reads and save tokens |
| [**pass-on**](https://github.com/sptang2027/pass-on) | **Relay** — hot session handoff into fresh windows &amp; cross-project working memory; auto-attaches Seen It reference pointers |

## License

[MIT](./LICENSE)
