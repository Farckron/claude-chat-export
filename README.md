# claude-chat-export

Download any Claude.ai conversation as a ZIP file: readable Markdown, raw JSON, and all attachments (images, PDFs, artifacts).

Two ways to use it: paste a single script into the browser console (no install at all), or load the small browser extension for a one-click button.

## How to use (console script)

You need a desktop browser (Chrome, Firefox, Edge, Safari); mobile browsers have no console.

1. Open the conversation on [claude.ai](https://claude.ai) (a `/chat/...` or `/share/...` page).
2. Open DevTools: press `F12` (or `Ctrl+Shift+J`, on Mac `Cmd+Option+J`) and select the **Console** tab.
3. Copy the entire contents of [`claude-export-zip.js`](claude-export-zip.js) (use the **Raw** view on GitHub so you do not copy line numbers) and paste it into the console, then press Enter.
   - Chrome asks you to type `allow pasting` first. Firefox may ask the same. This is a one-time safety check by the browser.
4. A ZIP file named after the chat downloads automatically.

Using it often? Save the script in DevTools under **Sources > Snippets** and run it with `Ctrl+Enter`; no re-pasting needed. Or use the extension below.

## How to use (browser extension)

A small Chrome extension (Manifest V3) with a popup: an **Export this chat** button and two checkboxes. Works in any Chromium browser (Chrome, Edge, Brave, Arc). You need [Node.js](https://nodejs.org) with npm to build it once from source:

```bash
cd extension
npm install
npm run build
```

Then load it in Chrome: open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `extension/dist` folder.

Usage: open a claude.ai conversation, click the extension icon. When a conversation is detected the button turns green with a soft glow; click it and the ZIP downloads. On any other page the button stays gray and disabled, with a hint telling you to open a claude.ai conversation. The two checkboxes control what goes into the ZIP:

- **Include raw JSON** — adds `conversation.json`
- **Include attachments** — downloads the `files/` folder (images, PDFs, artifacts)

Both are on by default, the Markdown transcript is always included, and your choices are remembered (synced via `chrome.storage.sync`).

## What you get

```
<Chat Title>.zip
└── <Chat Title>/
    ├── conversation.md      # readable transcript with links to the files
    ├── conversation.json    # raw conversation data from the API
    └── files/               # images, PDFs, artifacts, extracted text
```

## Is it safe?

Anything you paste into the console runs with full access to your claude.ai session, so a healthy dose of suspicion is correct. This script:

- talks only to `claude.ai` itself (no external servers),
- sends nothing anywhere; the ZIP is built locally in your browser,
- has zero dependencies, in one readable file.

Do not take this on faith: skim the script before pasting, and re-check after any update.

---

## Details (for the curious and for AI agents)

### Why a console script

Programmatic requests to `claude.ai/share/*` return 403; only a real browser session can read the data. A console script reuses your existing logged-in session, needs no extension permissions, and can be fully audited before each paste.

### How it works

1. **JSON API (primary).** On `/chat/` pages it calls `/api/organizations`, then fetches the conversation with `?tree=True&rendering_mode=messages&render_all_tools=true`. On `/share/` pages the endpoint is not guessable, so it mines `performance.getEntriesByType("resource")` for the JSON request the page itself already made and replays it with credentials.
2. **Attachments.** Collected from three shapes: `files` (flat `preview_url`), `files_v2` (URLs nested under `document_asset` / `preview_asset` / `thumbnail_asset`), and `attachments` (their `extracted_content` is saved as `<name>.extracted.txt`). Artifacts are recovered from `tool_use` blocks and saved with language-appropriate extensions.
3. **DOM fallback.** If neither path yields usable JSON (endpoints changed, replay rejected), it scrapes the rendered page with a recursive HTML-to-Markdown converter (bold, links, code, nested lists, tables, blockquotes) and downloads only `<img>` bytes.
4. **ZIP writer.** Minimal store-method (no compression) ZIP with CRC32, UTF-8 filenames (flag 0x0800), local headers, central directory, and EOCD. Verified against `unzip -t`, including binary payloads and Cyrillic filenames.

### Extension architecture

The extension does not fork the exporter. `claude-export-zip.js` exposes itself as `globalThis.claudeExportZip(options)` and auto-runs only when pasted into a console (the extension sets `__CLAUDE_EXPORT_NO_AUTORUN__` before injecting). The popup (React + shadcn/ui + Tailwind, built with Vite) runs a three-step `chrome.scripting.executeScript` sequence: set the no-autorun flag, inject the exact same file (registers the global), then call `claudeExportZip(options)`; the export report comes back as the injection result. The popup only passes `includeRawJson` and `includeAttachments`; the remaining options fall back to their in-script defaults. Checkbox state persists in `chrome.storage.sync`. Permissions: `scripting`, `storage`, and host access to `https://claude.ai/*` only. The build step copies the root `claude-export-zip.js` into `extension/dist/`, so the console script stays the single source of truth.

Options accepted by `claudeExportZip()`: `maxFileMb`, `includeRawJson`, `includeAttachments`, `includeToolActivity`, `includeCitations` (same defaults as the flags below).

### Configuration

Flags at the top of the script. Edit the values in your copied text before pasting:

| Flag | Default | Meaning |
|------|---------|---------|
| `MAX_FILE_MB` | `25` | Skip any single attachment larger than this |
| `INCLUDE_RAW_JSON` | `true` | Put `conversation.json` into the ZIP |
| `INCLUDE_TOOL_ACTIVITY` | `true` | One-line markers for searches, file edits, bash runs |
| `INCLUDE_CITATIONS` | `true` | Per-message "Sources" footer with deduped URLs |

### Limitations and troubleshooting

- **Missing text mid-turn in tool-heavy chats.** claude.ai's API sometimes returns cited text blocks replaced by empty `thinking` blocks. This is server-side data loss; the script exports faithfully what it receives.
- **DOM fallback cannot fetch PDFs or documents.** Attachment chips expose no download URLs; only images are recoverable in that mode.
- **Failed downloads listed in the Export note** (appended at the bottom of `conversation.md`). Signed attachment URLs expire. Reload the page and run the script again.
- **"No conversation found" error.** claude.ai changed its page markup; the CSS selectors in `domExport()` need updating.
- **Empty Markdown but valid `conversation.json`.** The API schema changed; `mdFromJSON()` needs updating against the new shape.

The API endpoints and JSON shapes used here are undocumented and can change without notice.

## License

MIT
