<div align="center">
  <img src="./assets/logo.svg" width="84" height="84" alt="Seen It Logo" />
  <h1>Seen It</h1>
  <p><strong>Zero-dependency, local-first media memory MCP server &amp; native Antigravity plugin.</strong></p>
  <p><em>Deduplicate YouTube, Bilibili, X, Xiaohongshu, Douyin &amp; GitHub links, track watched video gaps, share public memory across projects &amp; agents, and save tokens.</em></p>

  <p>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22.13-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 22.13" />
    <img src="https://img.shields.io/badge/Dependencies-0-D79C3B?style=flat-square" alt="Zero Dependencies" />
    <img src="https://img.shields.io/badge/Storage-SQLite%20FTS5%20%2B%20Markdown-2D6E96?style=flat-square" alt="SQLite FTS5 + Markdown" />
    <img src="https://img.shields.io/badge/License-MIT-4F8C7C?style=flat-square" alt="MIT License" />
  </p>

  <p><a href="./README.md">简体中文</a> | <strong>English</strong></p>
</div>

<p align="center">
  <img src="./docs/screenshots/theme-sky.png" alt="Seen It — Sky Cabinet theme (English UI)" width="100%" />
  <br />
  <sub><em>Sky Cabinet theme with native English UI: live token-savings strip on top, dual-gap video coverage timeline (blue = remembered, orange-red = missing) on the right.</em></sub>
</p>

---

## Why Seen It?

When AI coding agents research tutorials, videos, and reference docs, two hidden wastes eat tokens and time: **re-fetching the same links/transcripts across sessions** and **wandering through hundreds of local notes when you ask a natural-language recall question**.

| Scenario | Without Seen It | With Seen It (silent background) |
| --- | --- | --- |
| Re-pasting the same video/article with different tracking params | Treated as brand-new; re-fetches full text/transcript | Matched in `<100ms` to one canonical `sourceId`; reuses notes |
| Watched `00:00–04:00` yesterday, asking for `03:00–10:00` today | Re-processes the whole video from `00:00` | Computes exact gap and **inspects only `04:00–10:00`** |
| Asking "what did that rendering video say?" across hundreds of notes | Lists dirs → multiple searches → reads full docs (3–6 turns) | Instant SQLite FTS5 + CJK `LIKE` hit returning concise slices |
| Public video watched in Project A, needed in Project B or Codex/Claude Code | Memory siloed; fetched and scanned again | **Read-only cross-project sharing** for public URLs + zero re-scan across agents |

---

## Key Highlights

1. **Cross-Agent Shared Local Memory (Zero Re-scan)**
   Archives live in the host-agnostic directory `~/.local/share/media-memory-mcp/`. **Antigravity, Codex, Claude Code, and Cursor** on the same machine read and write the exact same store. Sync across devices simply by pointing `MEDIA_MEMORY_HOME` to a synced folder.
2. **Public URL Reuse Across Projects · Strict Local Isolation**
   Public links watched in one project can be reused read-only in another (whitelisted hosts only: YouTube, Bilibili, Xiaohongshu, Douyin, X, GitHub, Zhihu, Juejin, Medium, Substack, arXiv). **Local `file://` files, local-note imports (`archivedFromDoc`), private/IP/unknown hosts, and all writes remain strictly isolated per project.**
3. **Second-Level Video Gap Tracking**
   `src/intervals.mjs` filters invalid ranges and merges watched timestamps within a 1-second tolerance (while keeping distinct Bilibili parts `?p=2` separate). Follow-ups fetch only the remaining red gaps.
4. **Zero-Token Passive `PreInvocation` Hook**
   Normal chats and empty projects pay zero overhead. Only when a message contains a known URL or a recall intent (and is not negated like "don't search other projects") does the hook inject a 1–2 line nudge.
5. **Zero External Dependencies · SQLite FTS5 + Markdown**
   Pure Node.js `>= 22.13` built-in modules (`node:sqlite`, `node:crypto`, `node:fs`, `node:test`). No Docker, no cloud vector DB, no `npm install`. Every record writes both WAL `index.sqlite` and a readable YAML-frontmatter Markdown archive.

---

## Theme Gallery (All Screenshots Use Synthetic Demo Data)

Single-file inline HTML UI (zero CDN, strict CSP `default-src 'none'`) with **live EN / 中文 switching**, **5-step spotlight tour**, **multi-project batch scanner**, **self-check tool**, and **4 server-persisted themes**.

| Apollo Console (Chinese UI) | Mint Sage (Chinese UI) |
| --- | --- |
| ![Apollo Console Theme](./docs/screenshots/theme-apollo.png) | ![Mint Sage Theme](./docs/screenshots/theme-mint.png) |

> Also includes a 4th **Follow System** theme that maps host variables for automatic light/dark adaptation.

---

## Quick Install

### Antigravity Native Plugin (Recommended)

Requires Node.js `>= 22.13.0`.

```bash
git clone https://github.com/sptang2027/seen-it.git
cd seen-it
npm run install:plugin
```

Open and enable `Seen It` in Antigravity (`rules/AGENTS.md` and `hooks.json` activate silently in the background).

### Standard MCP stdio Client (Codex / Claude Code / Cursor)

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

---

## How It Compares

| Project | Focus | Storage / Deps | Difference vs. Seen It |
| --- | --- | --- | --- |
| `supermemoryai/antigravity-supermemory` | General cross-session memory plugin | Cloud API + SDK | General preferences/context; Seen It focuses on **local media deduplication & video gaps** |
| `mem0` | General agent memory SDK | Vector/graph DB + deps | App framework; Seen It is zero-dependency with **deterministic URL keys & timestamps** |
| `MemLoom` | Local cross-tool memory engine | Embedded DB + deps | Conversation memory; Seen It treats **media sources & time slices** as first-class objects |
| `u2n4/video-url-analyzer-mcp` | Video fetching & transcription MCP | External backends | Fetches videos; Seen It **prevents re-fetching watched ranges** (complementary) |
| `guimatheus92/mcp-video-analyzer` | Video frame extraction & OCR | Python / media deps | Heavy single-run analysis; Seen It caches results cleanly across sessions |
| `@putervision/vision-memory-mcp` | Screenshot visual cache | Perceptual hash / CLIP | UI screenshot dedupe; Seen It tracks **video intervals, social posts, repos & Markdown** |
| `thoroc/context-radar` | Context-saving tool directory | Curated catalog | A map of tools; Seen It is a concrete **zero-dependency media memory layer** |

---

## Verification & Eval

```bash
npm run check   # Syntax check across src / hooks / tests / evals / scripts
npm test        # Unit, cross-project security, MCP protocol & Chromium UI regression tests
npm run eval    # Offline golden eval suite (all 6 metrics at 100%)
```

## License

[MIT](./LICENSE)

---

If **Seen It** saved you tokens or time, would you mind dropping a Star on this repo? (Totally optional — feel free to ignore!)
