# claude-chat-export

Download any Claude.ai conversation as a ZIP file: readable Markdown, raw JSON, and all attachments (images, PDFs, artifacts).

No install, no extension, no CLI. It is a single script you paste into the browser console.

## How to use

You need a desktop browser (Chrome, Firefox, Edge, Safari); mobile browsers have no console.

1. Open the conversation on [claude.ai](https://claude.ai) (a `/chat/...` or `/share/...` page).
2. Open DevTools: press `F12` (or `Ctrl+Shift+J`, on Mac `Cmd+Option+J`) and select the **Console** tab.
3. Copy the entire contents of [`claude-export-zip.js`](claude-export-zip.js) (use the **Raw** view on GitHub so you do not copy line numbers) and paste it into the console, then press Enter.
   - Chrome asks you to type `allow pasting` first. Firefox may ask the same. This is a one-time safety check by the browser.
4. A ZIP file named after the chat downloads automatically.

Using it often? Save the script in DevTools under **Sources > Snippets** and run it with `Ctrl+Enter`; no re-pasting needed.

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
