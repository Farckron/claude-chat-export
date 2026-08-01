/**
 * claude-export-zip — export a Claude.ai conversation to a ZIP:
 *   conversation.md        Markdown with relative links to files/
 *   conversation.json      Raw API JSON (when available)
 *   files/...              Downloaded attachments: images, PDFs, docs, artifacts
 *
 * Paste into the browser console on a claude.ai chat page (/chat/<uuid>)
 * or a share page (/share/<uuid>). Uses your existing session; nothing
 * leaves the browser. No external libraries — includes a minimal
 * store-only ZIP writer (no compression, but images/PDFs are already
 * compressed anyway).
 *
 * Strategy:
 *   1. Try the internal JSON API (best fidelity: roles, attachments,
 *      artifacts, extracted text). Attachment URLs live in `files`
 *      (flat preview_url) and `files_v2` (nested under document_asset /
 *      preview_asset / thumbnail_asset). `attachments` entries carry
 *      extracted_content text.
 *   2. On share pages the endpoint isn't guessable, so we mine
 *      performance.getEntriesByType("resource") for the JSON the page
 *      itself already fetched, and re-request it.
 *   3. If no JSON can be obtained, fall back to DOM scraping (same
 *      converter as before) and grab <img> bytes from the page.
 *
 * Also usable as a library (the browser extension does this): the whole
 * exporter is exposed as `globalThis.claudeExportZip(options)` and auto-runs
 * only when `globalThis.__CLAUDE_EXPORT_NO_AUTORUN__` is not set.
 */
globalThis.claudeExportZip = async (options) => {
  "use strict";
  options = options || {};

  const MAX_FILE_MB = options.maxFileMb ?? 25;                       // skip single files bigger than this
  const INCLUDE_RAW_JSON = options.includeRawJson ?? true;           // put conversation.json into the zip
  const INCLUDE_ATTACHMENTS = options.includeAttachments ?? true;    // download files/ (attachments, artifacts, images)
  const INCLUDE_TOOL_ACTIVITY = options.includeToolActivity ?? true; // one-line markers for searches, files, bash
  const INCLUDE_CITATIONS = options.includeCitations ?? true;        // per-message "Sources" footer

  /* ================= minimal ZIP writer (store method) ================= */

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  const crc32 = (u8) => {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  class ZipWriter {
    constructor() { this.entries = []; }
    add(name, data) { // data: Uint8Array | string
      const u8 = typeof data === "string" ? new TextEncoder().encode(data) : data;
      this.entries.push({ name: new TextEncoder().encode(name), u8, crc: crc32(u8) });
    }
    build() {
      const d = new Date();
      const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
      const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
      const chunks = [], central = [];
      let offset = 0;
      const hdr = (sig, e, forCentral) => {
        const b = new Uint8Array(forCentral ? 46 : 30);
        const v = new DataView(b.buffer);
        let p = 0;
        v.setUint32(p, sig, true); p += 4;
        if (forCentral) { v.setUint16(p, 20, true); p += 2; } // version made by
        v.setUint16(p, 20, true); p += 2;      // version needed
        v.setUint16(p, 0x0800, true); p += 2;  // flags: UTF-8 names
        v.setUint16(p, 0, true); p += 2;       // method: store
        v.setUint16(p, dosTime, true); p += 2;
        v.setUint16(p, dosDate, true); p += 2;
        v.setUint32(p, e.crc, true); p += 4;
        v.setUint32(p, e.u8.length, true); p += 4; // compressed
        v.setUint32(p, e.u8.length, true); p += 4; // uncompressed
        v.setUint16(p, e.name.length, true); p += 2;
        v.setUint16(p, 0, true); p += 2;       // extra len
        if (forCentral) {
          v.setUint16(p, 0, true); p += 2;     // comment len
          v.setUint16(p, 0, true); p += 2;     // disk start
          v.setUint16(p, 0, true); p += 2;     // internal attrs
          v.setUint32(p, 0, true); p += 4;     // external attrs
          v.setUint32(p, e.offset, true); p += 4;
        }
        return b;
      };
      for (const e of this.entries) {
        e.offset = offset;
        const local = hdr(0x04034b50, e, false);
        chunks.push(local, e.name, e.u8);
        offset += local.length + e.name.length + e.u8.length;
      }
      let cdSize = 0;
      for (const e of this.entries) {
        const c = hdr(0x02014b50, e, true);
        central.push(c, e.name);
        cdSize += c.length + e.name.length;
      }
      const eocd = new Uint8Array(22);
      const v = new DataView(eocd.buffer);
      v.setUint32(0, 0x06054b50, true);
      v.setUint16(8, this.entries.length, true);
      v.setUint16(10, this.entries.length, true);
      v.setUint32(12, cdSize, true);
      v.setUint32(16, offset, true);
      return new Blob([...chunks, ...central, eocd], { type: "application/zip" });
    }
  }

  /* ========================= small utilities ========================= */

  const sanitize = (s, fallback = "file") =>
    (s || "").trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 120) || fallback;

  const slug = (s) =>
    sanitize(s, "claude-chat").toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")   // unicode-aware: keeps ā, ž, я, 中 ...
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "claude-chat";

  // Human-readable name for the zip and its top-level folder: keeps the chat
  // title as-is (spaces, capitals, unicode), only removing characters that are
  // illegal in filenames and trailing dots/spaces (Windows quirk).
  const zipBaseName = (s) =>
    sanitize(s, "Claude Chat").replace(/[\s.]+$/g, "").slice(0, 100) || "Claude Chat";

  const usedNames = new Set();
  const uniqueName = (name) => {
    let n = name, i = 1;
    while (usedNames.has(n.toLowerCase())) {
      const dot = name.lastIndexOf(".");
      n = dot > 0 ? `${name.slice(0, dot)}-${i}${name.slice(dot)}` : `${name}-${i}`;
      i++;
    }
    usedNames.add(n.toLowerCase());
    return n;
  };

  const EXT_BY_TYPE = {
    "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif",
    "image/webp": ".webp", "image/svg+xml": ".svg", "application/pdf": ".pdf",
    "text/plain": ".txt", "text/csv": ".csv", "application/json": ".json",
  };

  const fetchBytes = async (url) => {
    const abs = new URL(url, location.origin).href;
    const res = await fetch(abs, { credentials: "include" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = (res.headers.get("content-type") || "").split(";")[0].trim();
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > MAX_FILE_MB * 1024 * 1024)
      throw new Error(`exceeds ${MAX_FILE_MB} MB cap (${(buf.length / 1048576).toFixed(1)} MB)`);
    return { u8: buf, type };
  };

  const ensureExt = (name, type) => {
    if (/\.[a-z0-9]{1,5}$/i.test(name)) return name;
    return name + (EXT_BY_TYPE[type] || "");
  };

  /* ==================== conversation JSON acquisition ==================== */

  const looksLikeConversation = (j) =>
    j && (Array.isArray(j.chat_messages) || Array.isArray(j.messages));

  const getConversationJSON = async () => {
    const path = location.pathname;

    // --- logged-in chat page: /chat/<uuid> ---
    const chatMatch = path.match(/\/chat\/([0-9a-f-]{36})/i);
    if (chatMatch) {
      try {
        const orgs = await (await fetch("/api/organizations", { credentials: "include" })).json();
        for (const org of Array.isArray(orgs) ? orgs : []) {
          try {
            const url = `/api/organizations/${org.uuid}/chat_conversations/${chatMatch[1]}` +
                        `?tree=True&rendering_mode=messages&render_all_tools=true`;
            const j = await (await fetch(url, { credentials: "include" })).json();
            if (looksLikeConversation(j)) return j;
          } catch (_) { /* try next org */ }
        }
      } catch (e) { console.warn("[claude-export] org/conversation API failed:", e); }
    }

    // --- share page (or anything else): replay the page's own JSON fetch ---
    const idMatch = path.match(/\/(?:share|chat)\/([0-9a-f-]{36})/i);
    const id = idMatch ? idMatch[1] : null;
    const candidates = performance.getEntriesByType("resource")
      .map((r) => r.name)
      .filter((u) => u.startsWith(location.origin) && u.includes("/api/") &&
                     (!id || u.includes(id)));
    if (id) candidates.push(`${location.origin}/api/chat_snapshots/${id}`); // best guess
    for (const u of candidates) {
      try {
        const res = await fetch(u, { credentials: "include" });
        if (!res.ok || !(res.headers.get("content-type") || "").includes("json")) continue;
        const j = await res.json();
        if (looksLikeConversation(j)) return j;
        if (looksLikeConversation(j?.conversation)) return j.conversation;
        if (looksLikeConversation(j?.snapshot)) return j.snapshot;
      } catch (_) { /* next candidate */ }
    }
    return null;
  };

  /* ==================== asset collection from JSON ==================== */

  // files: flat  { file_name, file_kind, preview_url, thumbnail_url }
  // files_v2: nested under document_asset / preview_asset / thumbnail_asset
  const assetUrl = (f) =>
    f.document_asset?.url || f.preview_asset?.url || f.thumbnail_asset?.url ||
    f.preview_url || f.file_url || f.url || f.thumbnail_url || null;

  const collectAssets = (conv) => {
    const out = []; // { name, url? , text? , kind }
    const seen = new Set();
    const pushFile = (f, kind) => {
      const url = assetUrl(f);
      const name = sanitize(f.file_name || f.name || "attachment");
      const key = url || name + (f.uuid || "");
      if (!url || seen.has(key)) return;
      seen.add(key);
      out.push({ name, url, kind });
    };
    const pushExtracted = (a) => {
      if (!a.extracted_content) return;
      const base = sanitize(a.file_name || "attachment");
      out.push({ name: base.replace(/\.[^.]+$/, "") + ".extracted.txt",
                 text: a.extracted_content, kind: "extracted" });
    };
    const scan = (holder) => {
      (holder.files || []).forEach((f) => pushFile(f, f.file_kind || "file"));
      (holder.files_v2 || []).forEach((f) => pushFile(f, f.file_kind || "file"));
      (holder.attachments || []).forEach(pushExtracted);
    };
    scan(conv);
    (conv.chat_messages || conv.messages || []).forEach(scan);
    return out;
  };

  // Artifacts: tool_use blocks named "artifacts" carry content in input
  const collectArtifacts = (conv) => {
    const arts = new Map(); // id -> {title, language, content}
    for (const m of conv.chat_messages || conv.messages || []) {
      for (const b of m.content || []) {
        if (b.type === "tool_use" && /artifact/i.test(b.name || "") && b.input?.content) {
          const id = b.input.id || b.input.title || `artifact-${arts.size + 1}`;
          arts.set(id, { title: b.input.title || id,
                         language: b.input.language || "", content: b.input.content });
        }
      }
    }
    const LANG_EXT = { python: ".py", javascript: ".js", typescript: ".ts", html: ".html",
                       "text/html": ".html", css: ".css", rust: ".rs", markdown: ".md",
                       json: ".json", bash: ".sh", "application/vnd.ant.code": ".txt" };
    return [...arts.entries()].map(([id, a]) => ({
      name: sanitize(a.title || id) + (LANG_EXT[(a.language || "").toLowerCase()] || ".txt"),
      text: a.content, kind: "artifact",
    }));
  };

  /* ==================== markdown from JSON ==================== */

  const toolMarker = (b) => {
    const name = b.name || "tool";
    const inp = b.input || {};
    if (/web_search/i.test(name))  return `> 🔎 searched: \`${inp.query || "?"}\``;
    if (/web_fetch/i.test(name))   return `> 🌐 fetched: ${inp.url || "?"}`;
    if (/create_file/i.test(name)) return `> 📄 created file: \`${inp.path || inp.file_path || "?"}\``;
    if (/str_replace/i.test(name)) return `> ✏️ edited file: \`${inp.path || "?"}\``;
    if (/bash/i.test(name)) {
      const cmd = (inp.command || "").split("\n")[0].slice(0, 100);
      return `> 💻 ran: \`${cmd}${(inp.command || "").length > 100 ? "…" : ""}\``;
    }
    if (/present_files/i.test(name))
      return `> 📎 presented: \`${(inp.filepaths || []).join("`, `") || "?"}\``;
    if (/artifact/i.test(name)) return null; // handled separately
    return `> 🛠 ${name}`;
  };

  const mdFromJSON = (conv, fileLinks) => {
    const title = conv.name || conv.title || "Claude Chat";
    let md = `# ${title}\n\`exported ${new Date().toISOString().slice(0, 19).replace("T", " ")}\`\n\n`;
    for (const m of conv.chat_messages || conv.messages || []) {
      const role = (m.sender || m.role) === "human" || (m.sender || m.role) === "user"
        ? "Prompt" : "Claude";
      let body = "";
      const sources = new Map(); // url -> title
      // message-level attachments -> links at the top of the message
      for (const holder of [m.files || [], m.files_v2 || [], m.attachments || []]) {
        for (const f of holder) {
          const link = fileLinks.get(sanitize(f.file_name || f.name || ""));
          if (link) body += (f.file_kind === "image" ? `![${f.file_name}](${link})` :
                             `[📎 ${f.file_name || "attachment"}](${link})`) + "\n";
        }
      }
      for (const b of m.content || []) {
        if (b.type === "text" && b.text) {
          body += b.text.trim() + "\n\n";
          if (INCLUDE_CITATIONS)
            for (const c of b.citations || [])
              if (c.url) sources.set(c.url, c.title || c.url);
        } else if (b.type === "tool_use" && /artifact/i.test(b.name || "") && b.input?.title) {
          const link = fileLinks.get("artifact:" + (b.input.id || b.input.title));
          body += link ? `*Artifact: [${b.input.title}](${link})*\n\n`
                       : `*Artifact: ${b.input.title}*\n\n`;
        } else if (b.type === "tool_use" && INCLUDE_TOOL_ACTIVITY) {
          const marker = toolMarker(b);
          if (marker) body += marker + "\n\n";
        }
        // thinking / tool_result blocks intentionally skipped
      }
      if (!body.trim() && m.text) body = m.text.trim() + "\n"; // older shape
      if (sources.size) {
        body += "**Sources:** " +
          [...sources.entries()].map(([u, t]) => `[${t.replace(/[\[\]]/g, "")}](${u})`).join(" · ") +
          "\n";
      }
      if (body.trim()) md += `_${role}_:\n${body.trim()}\n\n---\n\n`;
    }
    return { md, title };
  };

  /* ==================== DOM fallback (previous converter) ==================== */

  const SKIP_TAGS = new Set(["BUTTON", "SVG", "STYLE", "SCRIPT", "NOSCRIPT", "SELECT"]);
  const inline = (node) => {
    let out = "";
    node.childNodes.forEach((c) => {
      if (c.nodeType === Node.TEXT_NODE) { out += c.textContent.replace(/\s+/g, " "); return; }
      if (c.nodeType !== Node.ELEMENT_NODE || SKIP_TAGS.has(c.tagName)) return;
      switch (c.tagName) {
        case "STRONG": case "B": out += `**${inline(c).trim()}**`; break;
        case "EM": case "I": out += `*${inline(c).trim()}*`; break;
        case "DEL": case "S": out += `~~${inline(c).trim()}~~`; break;
        case "CODE": out += `\`${c.textContent}\``; break;
        case "A": { const h = c.getAttribute("href") || "";
          out += h ? `[${inline(c).trim() || h}](${h})` : inline(c); break; }
        case "IMG": out += `![[IMG:${c.getAttribute("src") || ""}]]`; break; // placeholder
        case "BR": out += "  \n"; break;
        default: out += inline(c);
      }
    });
    return out;
  };
  const list = (el, depth, ordered) => {
    let out = "", idx = 1;
    [...el.children].forEach((li) => {
      if (li.tagName !== "LI") return;
      const indent = "  ".repeat(depth);
      let line = "", nested = "";
      li.childNodes.forEach((c) => {
        if (c.nodeType === Node.ELEMENT_NODE && /^(UL|OL)$/.test(c.tagName))
          nested += list(c, depth + 1, c.tagName === "OL");
        else if (c.nodeType === Node.TEXT_NODE) line += c.textContent.replace(/\s+/g, " ");
        else if (c.nodeType === Node.ELEMENT_NODE && !SKIP_TAGS.has(c.tagName)) line += inline(c);
      });
      out += `${indent}${ordered ? idx++ + "." : "-"} ${line.trim()}\n${nested}`;
    });
    return out;
  };
  const block = (node) => {
    let out = "";
    node.childNodes.forEach((c) => {
      if (c.nodeType === Node.TEXT_NODE) { const t = c.textContent.trim(); if (t) out += t + "\n\n"; return; }
      if (c.nodeType !== Node.ELEMENT_NODE || SKIP_TAGS.has(c.tagName)) return;
      const tag = c.tagName;
      if (tag === "P") { const t = inline(c).trim(); if (t) out += t + "\n\n"; }
      else if (/^H[1-6]$/.test(tag)) out += "#".repeat(+tag[1]) + " " + inline(c).trim() + "\n\n";
      else if (tag === "PRE") {
        const code = c.querySelector("code") || c;
        const lang = [...(code.classList || [])].find((x) => x.startsWith("language-"));
        const text = code.textContent.replace(/\n$/, "");
        const fence = text.includes("```") ? "````" : "```";
        out += `${fence}${lang ? lang.slice(9) : ""}\n${text}\n${fence}\n\n`;
      }
      else if (tag === "OL") out += list(c, 0, true) + "\n";
      else if (tag === "UL") out += list(c, 0, false) + "\n";
      else if (tag === "TABLE") {
        const rows = [...c.querySelectorAll("tr")]; let t = "";
        rows.forEach((tr, i) => {
          const cells = [...tr.children].filter((x) => /^(TD|TH)$/.test(x.tagName));
          if (!cells.length) return;
          t += "| " + cells.map((x) => inline(x).replace(/\|/g, "\\|").trim()).join(" | ") + " |\n";
          if (i === 0) t += "| " + cells.map(() => "---").join(" | ") + " |\n";
        });
        out += t + "\n";
      }
      else if (tag === "BLOCKQUOTE")
        out += block(c).trim().split("\n").map((l) => "> " + l).join("\n") + "\n\n";
      else if (tag === "HR") out += "---\n\n";
      else out += block(c);
    });
    return out;
  };

  const domExport = () => {
    let nodes = document.querySelectorAll(
      "div.font-claude-message, div.font-user-message, div.font-claude-response, div[data-testid='user-message']");
    if (!nodes.length)
      nodes = document.querySelectorAll("div[class*='claude-message'], div[class*='user-message']");
    if (!nodes.length) return null;
    const titleEl = document.querySelector("button[data-testid='chat-menu-trigger']");
    const title = titleEl?.textContent?.trim() ||
      (document.title || "").replace(/\s*[-|–]\s*Claude.*$/i, "").trim() || "Claude Chat";
    let md = `# ${title}\n\`exported ${new Date().toISOString().slice(0, 19).replace("T", " ")}\`\n\n`;
    const imgUrls = new Set();
    [...nodes].forEach((el, i) => {
      const assistant = /claude-(message|response)/.test(el.className || "");
      el.querySelectorAll("img").forEach((im) => im.src && imgUrls.add(im.src));
      const body = block(el).trim();
      if (body) md += `_${assistant ? "Claude" : "Prompt"}_:\n${body}\n\n---\n\n`;
    });
    return { md, title, imgUrls: [...imgUrls] };
  };

  /* ============================== main ============================== */

  const zip = new ZipWriter();
  const report = { ok: [], failed: [] };
  let md, title;

  const conv = await getConversationJSON();
  let root; // top-level folder inside the zip, e.g. "my-chat-title/"

  if (conv) {
    console.log("[claude-export] Using JSON API path.");
    root = zipBaseName(conv.name || conv.title || "") + "/";
    const assets = INCLUDE_ATTACHMENTS
      ? [...collectAssets(conv), ...collectArtifacts(conv)] : [];
    const fileLinks = new Map(); // original name / artifact id -> md-relative path
    for (const a of assets) {
      const relName = "files/" + uniqueName(a.name);
      try {
        if (a.text != null) {
          zip.add(root + relName, a.text);
        } else {
          const { u8, type } = await fetchBytes(a.url);
          const rel = "files/" + uniqueName(ensureExt(a.name, type));
          zip.add(root + rel, u8);
          fileLinks.set(sanitize(a.name), rel);
          report.ok.push(rel);
          continue;
        }
        fileLinks.set(a.kind === "artifact" ? "artifact:" + a.name : sanitize(a.name), relName);
        report.ok.push(relName);
      } catch (e) {
        report.failed.push(`${a.name} (${e.message})`);
      }
    }
    ({ md, title } = mdFromJSON(conv, fileLinks));
    if (INCLUDE_RAW_JSON) zip.add(root + "conversation.json", JSON.stringify(conv, null, 2));
  } else {
    console.warn("[claude-export] JSON API unavailable — falling back to DOM scraping.");
    const dom = domExport();
    if (!dom) {
      const error = "No conversation found via API or DOM. " +
        "Inspect a message bubble and update selectors in domExport().";
      console.error("[claude-export] " + error);
      return { ...report, error };
    }
    ({ md, title } = dom);
    root = zipBaseName(title) + "/";
    let n = 0;
    for (const src of INCLUDE_ATTACHMENTS ? dom.imgUrls : []) {
      try {
        const { u8, type } = await fetchBytes(src);
        const rel = "files/" + uniqueName(`image-${String(++n).padStart(3, "0")}${EXT_BY_TYPE[type] || ".png"}`);
        zip.add(root + rel, u8);
        md = md.split(`![[IMG:${src}]]`).join(`![image](${rel})`);
        report.ok.push(rel);
      } catch (e) { report.failed.push(`${src.slice(0, 60)}… (${e.message})`); }
    }
    md = md.replace(/!\[\[IMG:[^\]]*\]\]/g, "*[image unavailable]*");
  }

  if (report.failed.length)
    md += `\n\n> **Export note** — could not download: ${report.failed.join("; ")}\n`;

  zip.add(root + "conversation.md", md);
  const blob = zip.build();
  const a = document.createElement("a");
  a.download = `${zipBaseName(title)}.zip`;
  a.href = URL.createObjectURL(blob);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  console.log(`[claude-export] Done. ${report.ok.length} attachment(s) saved, ` +
              `${report.failed.length} failed.`, report);
  return { ...report, title };
};

// Console paste runs immediately; the extension sets this flag before
// injecting the file and calls claudeExportZip(options) itself.
if (!globalThis.__CLAUDE_EXPORT_NO_AUTORUN__) globalThis.claudeExportZip();
