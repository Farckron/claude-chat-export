import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { CheckCircle2, Download, Loader2, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import "./index.css";

type Options = { includeRawJson: boolean; includeAttachments: boolean };
const DEFAULTS: Options = { includeRawJson: true, includeAttachments: true };

type ExportReport = { ok: string[]; failed: string[]; title?: string; error?: string };
type Status = "idle" | "working" | "done" | "error";

function Popup() {
  const [tab, setTab] = useState<chrome.tabs.Tab | null>(null);
  const [opts, setOpts] = useState<Options>(DEFAULTS);
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("");

  useEffect(() => {
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then(([t]) => setTab(t ?? null));
    chrome.storage.sync.get(DEFAULTS).then((v) => setOpts(v as Options));
  }, []);

  const setOpt = (key: keyof Options, value: boolean) => {
    const next = { ...opts, [key]: value };
    setOpts(next);
    void chrome.storage.sync.set(next);
  };

  const url = tab?.url ?? "";
  const onClaude = /^https:\/\/claude\.ai\//.test(url);
  const onConversation = /^https:\/\/claude\.ai\/(chat|share)\//.test(url);
  const ready = onConversation && status !== "working";

  const doExport = async () => {
    if (!tab?.id) return;
    setStatus("working");
    setMessage("");
    try {
      const target = { tabId: tab.id };
      await chrome.scripting.executeScript({
        target,
        func: () => {
          (globalThis as { __CLAUDE_EXPORT_NO_AUTORUN__?: boolean }).__CLAUDE_EXPORT_NO_AUTORUN__ = true;
        },
      });
      await chrome.scripting.executeScript({ target, files: ["claude-export-zip.js"] });
      const [{ result }] = await chrome.scripting.executeScript({
        target,
        func: (o: Options) =>
          (
            globalThis as unknown as {
              claudeExportZip: (o: Options) => Promise<ExportReport>;
            }
          ).claudeExportZip(o),
        args: [opts],
      });
      const report = result as ExportReport | null;
      if (!report || report.error) {
        setStatus("error");
        setMessage(report?.error ?? "Export failed. See the page console.");
        return;
      }
      setStatus("done");
      const failed = report.failed.length ? `, ${report.failed.length} failed` : "";
      setMessage(`ZIP downloaded. ${report.ok.length} attachment(s) saved${failed}.`);
    } catch (e) {
      setStatus("error");
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="w-80 bg-background p-4 text-foreground">
      <div className="mb-3 flex items-center gap-2">
        <Download className="size-4 text-muted-foreground" />
        <h1 className="text-sm font-semibold">Claude Chat Export</h1>
      </div>

      <div
        className={cn(
          "mb-3 flex items-center gap-2 rounded-md border px-3 py-2 text-xs",
          onConversation
            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
            : "border-border bg-muted text-muted-foreground"
        )}
      >
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            onConversation ? "animate-pulse bg-emerald-500" : "bg-muted-foreground/40"
          )}
        />
        {onConversation
          ? "claude.ai conversation detected"
          : onClaude
            ? "On claude.ai — open a conversation to export"
            : "Open a claude.ai chat or share page first"}
      </div>

      <div className="mb-4 space-y-3">
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox
            checked={opts.includeRawJson}
            onCheckedChange={(v) => setOpt("includeRawJson", v === true)}
          />
          Include raw JSON <span className="text-muted-foreground">(conversation.json)</span>
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox
            checked={opts.includeAttachments}
            onCheckedChange={(v) => setOpt("includeAttachments", v === true)}
          />
          Include attachments <span className="text-muted-foreground">(files/)</span>
        </label>
        <p className="text-xs text-muted-foreground">
          The Markdown transcript (conversation.md) is always included.
        </p>
      </div>

      <Button
        className={cn(
          "w-full",
          ready &&
            "animate-export-glow bg-emerald-600 text-white hover:bg-emerald-700"
        )}
        disabled={!ready}
        onClick={doExport}
      >
        {status === "working" ? (
          <>
            <Loader2 className="animate-spin" /> Exporting…
          </>
        ) : (
          <>
            <Download /> Export this chat
          </>
        )}
      </Button>

      {status === "done" && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="size-3.5 shrink-0" /> {message}
        </p>
      )}
      {status === "error" && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-destructive">
          <TriangleAlert className="size-3.5 shrink-0" /> {message}
        </p>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Popup />
  </StrictMode>
);
