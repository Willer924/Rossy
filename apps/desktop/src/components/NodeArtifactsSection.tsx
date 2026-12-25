import {
  ArrowDownToLine,
  Check,
  Copy,
  CornerDownLeft,
  ExternalLink,
  Eye,
  FileDiff,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Link2,
  MessageSquarePlus,
  Paperclip,
  RefreshCw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { nativeBridge, rossyApi } from "../api";
import type { ArtifactProvider, ArtifactRef, EnrichedWorkNode } from "../types";
import { copyTextToClipboard } from "../utils/clipboard";
import { computeLineDiff } from "../utils/textDiff";
import {
  buildAgentReadArtifactPrompt,
  selectLatestActiveArtifacts,
  type UpstreamHandoffEntry,
} from "../utils/handoff";
import { AgentBrandIcon, FeishuIcon } from "./BrandIcons";
import { ConfirmDialog } from "./ui/Dialog";

const PROVIDER_LABELS: Record<ArtifactProvider, string> = {
  feishu: "飞书文档",
  notion: "Notion",
  gdocs: "Google Docs",
  figma: "Figma",
  yuque: "语雀",
  local: "文档",
  web: "文档链接",
};

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"' && normalized[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows.slice(0, 60);
}

function isCsvArtifact(art: ArtifactRef): boolean {
  return (
    art.mimeType?.includes("csv") ||
    art.title.toLowerCase().endsWith(".csv") ||
    art.uri.toLowerCase().endsWith(".csv")
  );
}

function isImageArtifact(art: ArtifactRef): boolean {
  return Boolean(
    art.mimeType?.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(art.title),
  );
}

function isPdfArtifact(art: ArtifactRef): boolean {
  return Boolean(art.mimeType === "application/pdf" || art.title.toLowerCase().endsWith(".pdf"));
}

function isTextArtifact(art: ArtifactRef): boolean {
  return Boolean(
    art.previewText !== undefined ||
      art.mimeType?.startsWith("text/") ||
      art.mimeType?.includes("json") ||
      /\.(md|txt|csv|json)$/i.test(art.title),
  );
}

function isExternalLink(art: ArtifactRef): boolean {
  return art.uri.startsWith("http://") || art.uri.startsWith("https://");
}

function isServerContentUri(art: ArtifactRef): boolean {
  return art.uri.startsWith("/api/v1/artifacts/");
}

function canPreviewInline(art: ArtifactRef): boolean {
  return (
    art.previewText !== undefined ||
    (isServerContentUri(art) && (isTextArtifact(art) || isImageArtifact(art) || isPdfArtifact(art)))
  );
}

function iconForArtifact(art: ArtifactRef) {
  if (art.provider === "feishu") {
    return <FeishuIcon className="h-3.5 w-3.5 shrink-0" />;
  }
  if (isCsvArtifact(art) || art.kind === "sheet") {
    return <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-ink-2" />;
  }
  if (isImageArtifact(art)) {
    return <ImageIcon className="h-3.5 w-3.5 shrink-0 text-ink-2" />;
  }
  if (isExternalLink(art)) {
    return <Link2 className="h-3.5 w-3.5 shrink-0 text-ink-2" />;
  }
  return <FileText className="h-3.5 w-3.5 shrink-0 text-ink-2" />;
}

async function triggerArtifactDownload(art: ArtifactRef, onToast: (msg: string) => void) {
  try {
    if (isServerContentUri(art)) {
      const { blob } = await rossyApi.fetchArtifactBlob(art.uri);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = art.title || "deliverable.md";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onToast(`已下载 ${art.title}`);
      return;
    }
    if (art.previewText !== undefined) {
      const blob = new Blob([art.previewText], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = art.title.endsWith(".md") ? art.title : `${art.title}.md`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onToast(`已下载 ${art.title}`);
    }
  } catch (err) {
    onToast(err instanceof Error ? err.message : String(err));
  }
}

function renderInlineMarkdown(text: string) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return (
        <code
          key={i}
          className="rounded-tag bg-sunken px-1 py-0.5 font-mono text-caption text-ink"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      return (
        <strong key={i} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function parseTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const cells = parseTableCells(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function MarkdownPreview({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: Array<
    | { type: "code"; lang: string; content: string }
    | { type: "table"; header: string[]; rows: string[][] }
    | { type: "line"; text: string }
  > = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        buf.push(lines[i]!);
        i += 1;
      }
      blocks.push({ type: "code", lang, content: buf.join("\n") });
      continue;
    }

    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1]!)
    ) {
      const header = parseTableCells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim().includes("|") && lines[i]!.trim().length > 0) {
        rows.push(parseTableCells(lines[i]!));
        i += 1;
      }
      i -= 1;
      blocks.push({ type: "table", header, rows });
      continue;
    }

    blocks.push({ type: "line", text: line });
  }

  return (
    <div className="max-w-[68ch] space-y-2 text-body leading-relaxed text-ink">
      {blocks.map((block, idx) => {
        if (block.type === "code") {
          return (
            <pre
              key={idx}
              className="overflow-x-auto rounded-tag border border-rule bg-sunken p-2.5 font-mono text-caption text-ink"
            >
              <code>{block.content}</code>
            </pre>
          );
        }
        if (block.type === "table") {
          return (
            <div key={idx} className="overflow-x-auto rounded-tag border border-rule bg-surface">
              <table className="w-full border-collapse text-left text-caption">
                <thead className="bg-sunken">
                  <tr>
                    {block.header.map((col, ci) => (
                      <th
                        key={ci}
                        className="whitespace-nowrap border-b border-rule px-2.5 py-1.5 font-semibold text-ink"
                      >
                        {renderInlineMarkdown(col)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule">
                  {block.rows.map((r, ri) => (
                    <tr key={ri} className="hover:bg-paper">
                      {block.header.map((_, ci) => (
                        <td key={ci} className="px-2.5 py-1.5 text-ink-2">
                          {renderInlineMarkdown(r[ci] ?? "")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        const trimmed = block.text.trim();
        if (!trimmed) return <div key={idx} className="h-1" />;
        if (trimmed.startsWith("### ")) {
          return (
            <div key={idx} className="pt-1 text-body font-semibold text-ink">
              {renderInlineMarkdown(trimmed.slice(4))}
            </div>
          );
        }
        if (trimmed.startsWith("## ")) {
          return (
            <div key={idx} className="pt-1.5 text-section font-semibold text-ink">
              {renderInlineMarkdown(trimmed.slice(3))}
            </div>
          );
        }
        if (trimmed.startsWith("# ")) {
          return (
            <div key={idx} className="text-section font-semibold text-ink">
              {renderInlineMarkdown(trimmed.slice(2))}
            </div>
          );
        }
        if (trimmed.startsWith("> ")) {
          return (
            <div key={idx} className="rounded-tag bg-sunken px-2.5 py-1.5 text-caption text-ink-2">
              {renderInlineMarkdown(trimmed.slice(2))}
            </div>
          );
        }
        if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
          return (
            <div key={idx} className="pl-2 text-body text-ink-2">
              {renderInlineMarkdown(trimmed)}
            </div>
          );
        }
        return (
          <p key={idx} className="whitespace-pre-wrap text-body text-ink-2">
            {renderInlineMarkdown(block.text)}
          </p>
        );
      })}
    </div>
  );
}

function CsvTablePreview({ text }: { text: string }) {
  const rows = parseCsvRows(text);
  if (rows.length === 0) {
    return <p className="text-caption text-ink-3">表格内容为空</p>;
  }
  const [header, ...body] = rows;
  return (
    <div className="max-h-64 overflow-auto rounded-tag border border-rule bg-surface">
      <table className="w-full border-collapse text-left text-caption">
        <thead className="sticky top-0 bg-sunken">
          <tr>
            {header.map((col, i) => (
              <th
                key={i}
                className="whitespace-nowrap border-b border-rule px-2.5 py-1.5 font-semibold text-ink"
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {body.map((r, ri) => (
            <tr key={ri} className="hover:bg-paper">
              {header.map((_, ci) => (
                <td key={ci} className="whitespace-nowrap px-2.5 py-1.5 text-ink-2 tabular-nums">
                  {r[ci] ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function useArtifactPreviewLoader(activePreview: ArtifactRef | null) {
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let createdBlobUrl: string | null = null;
    setPreviewLoading(false);
    setPreviewError(null);
    setPreviewText(null);
    setPreviewBlobUrl(null);

    if (!activePreview) return;

    if (
      activePreview.previewText !== undefined &&
      !isImageArtifact(activePreview) &&
      !isPdfArtifact(activePreview) &&
      !isServerContentUri(activePreview)
    ) {
      setPreviewText(activePreview.previewText);
      return;
    }

    if (!isServerContentUri(activePreview)) {
      if (activePreview.previewText !== undefined) {
        setPreviewText(activePreview.previewText);
      }
      return;
    }

    setPreviewLoading(true);
    void rossyApi
      .fetchArtifactBlob(activePreview.uri)
      .then(async ({ blob }) => {
        if (cancelled) return;
        if (isImageArtifact(activePreview) || isPdfArtifact(activePreview)) {
          createdBlobUrl = URL.createObjectURL(blob);
          setPreviewBlobUrl(createdBlobUrl);
        } else {
          const text = await blob.text();
          if (!cancelled) setPreviewText(text);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          if (activePreview.previewText !== undefined) {
            setPreviewText(activePreview.previewText);
          } else {
            setPreviewError(err instanceof Error ? err.message : String(err));
          }
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });

    return () => {
      cancelled = true;
      if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
    };
  }, [activePreview]);

  return { previewLoading, previewError, previewText, previewBlobUrl };
}

function InlineArtifactPreviewCard({
  artifact,
  allSiblingArtifacts = [],
  targetNodeId,
  currentMemberId,
  onRefresh,
  onToast,
  onClose,
}: {
  artifact: ArtifactRef;
  allSiblingArtifacts?: ArtifactRef[];
  targetNodeId?: string;
  currentMemberId?: string;
  onRefresh?: () => void;
  onToast?: (msg: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { previewLoading, previewError, previewText, previewBlobUrl } =
    useArtifactPreviewLoader(artifact);

  const olderVersions = useMemo(() => {
    const key = (artifact.logicalKey ?? artifact.title).trim().toLowerCase();
    return allSiblingArtifacts
      .filter((candidate) => {
        if (candidate.id === artifact.id) return false;
        if (!isTextArtifact(candidate)) return false;
        const cKey = (candidate.logicalKey ?? candidate.title).trim().toLowerCase();
        return cKey === key;
      })
      .sort((a, b) => (b.version ?? 1) - (a.version ?? 1));
  }, [allSiblingArtifacts, artifact]);

  const [viewMode, setViewMode] = useState<"preview" | "diff">("preview");
  const [baseVersionId, setBaseVersionId] = useState<string | null>(null);
  const [selectedQuote, setSelectedQuote] = useState<string>("");
  const [selectedLineLabel, setSelectedLineLabel] = useState<string>("");
  const [annotationNote, setAnnotationNote] = useState<string>("");
  const [sendingAnnotation, setSendingAnnotation] = useState(false);

  useEffect(() => {
    setViewMode("preview");
    setBaseVersionId(olderVersions[0]?.id ?? null);
    setSelectedQuote("");
    setSelectedLineLabel("");
    setAnnotationNote("");
  }, [artifact.id, olderVersions]);

  const baseArtifact = useMemo(
    () =>
      viewMode === "diff"
        ? olderVersions.find((v) => v.id === baseVersionId) ?? olderVersions[0] ?? null
        : null,
    [viewMode, olderVersions, baseVersionId],
  );

  const { previewLoading: baseLoading, previewText: baseText } =
    useArtifactPreviewLoader(baseArtifact);

  const diffResult = useMemo(() => {
    if (viewMode !== "diff" || baseText === null || previewText === null) return null;
    return computeLineDiff(baseText, previewText);
  }, [viewMode, baseText, previewText]);

  function handleCaptureSelection() {
    if (typeof window === "undefined") return;
    const sel = window.getSelection()?.toString().trim() ?? "";
    if (sel.length >= 2) {
      setSelectedQuote(sel.slice(0, 420));
      setSelectedLineLabel(t("划词片段", "Selection"));
    }
  }

  async function handlePushAnnotationToAgent() {
    if (!targetNodeId || !annotationNote.trim()) return;
    setSendingAnnotation(true);
    try {
      const quoteLabel = selectedLineLabel
        ? `${selectedLineLabel}: ${selectedQuote}`
        : selectedQuote;
      await rossyApi.createSteeringDirective(targetNodeId, {
        body: `[文档 ${artifact.title} v${artifact.version ?? 1}] ${annotationNote.trim()}`,
        priority: "urgent",
        artifactId: artifact.id,
        artifactVersion: artifact.version ?? 1,
        ...(quoteLabel ? { quote: quoteLabel.slice(0, 560) } : {}),
      });
      setAnnotationNote("");
      setSelectedQuote("");
      setSelectedLineLabel("");
      onToast?.(
        t(
          "已将文档批注作为高优先级中途纠偏直推 Agent",
          "Pushed artifact annotation directly to Agent as urgent steering",
        ),
      );
      onRefresh?.();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingAnnotation(false);
    }
  }

  async function handleCreateAnnotationRequest() {
    if (!targetNodeId || !currentMemberId || !annotationNote.trim()) return;
    setSendingAnnotation(true);
    try {
      const header = `针对文档 ${artifact.title} (v${artifact.version ?? 1}${selectedLineLabel ? ` · ${selectedLineLabel}` : ""})`;
      const quoted = selectedQuote ? `\n> ${selectedQuote.replace(/\n/g, "\n> ")}` : "";
      await rossyApi.createRequest({
        nodeId: targetNodeId,
        authorMemberId: currentMemberId,
        body: `${header}${quoted}\n\n${annotationNote.trim()}`,
        targetMemberIds: [],
        priority: "P2",
        blocking: false,
        acceptanceCriteria: [],
      });
      setAnnotationNote("");
      setSelectedQuote("");
      setSelectedLineLabel("");
      onToast?.(t("已基于文档批注发起协作请求", "Created collaboration request from annotation"));
      onRefresh?.();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingAnnotation(false);
    }
  }

  return (
    <div className="mt-3 border-y border-rule bg-elevated px-3.5 py-3.5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-rule pb-2.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-body font-semibold text-ink">
          {iconForArtifact(artifact)}
          <span className="truncate">
            {viewMode === "diff" ? t("版本对比：", "Diff: ") : t("预览：", "Preview: ")}
            {artifact.title}
          </span>
          {artifact.version && (
            <span className="shrink-0 rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption font-medium text-ink-2 tabular-nums">
              v{artifact.version}
            </span>
          )}
        </span>
        <div className="flex items-center gap-1.5">
          {olderVersions.length > 0 && isTextArtifact(artifact) && (
            <>
              <div className="inline-flex rounded-btn border border-rule bg-paper p-0.5 text-caption">
                <button
                  type="button"
                  onClick={() => setViewMode("preview")}
                  className={`rounded-tag px-2 py-0.5 font-medium ${
                    viewMode === "preview"
                      ? "bg-ink text-ink-fg"
                      : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {t("预览", "Preview")}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("diff")}
                  className={`inline-flex items-center gap-1 rounded-tag px-2 py-0.5 font-medium ${
                    viewMode === "diff"
                      ? "bg-ink text-ink-fg"
                      : "text-ink-2 hover:text-ink"
                  }`}
                >
                  <FileDiff className="h-3 w-3" />
                  {t("版本对比", "Diff")}
                </button>
              </div>
              {viewMode === "diff" && (
                <select
                  value={baseArtifact?.id ?? ""}
                  onChange={(e) => setBaseVersionId(e.target.value)}
                  className="h-7 rounded-btn border border-rule bg-paper px-1.5 font-mono text-caption text-ink tabular-nums"
                >
                  {olderVersions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.version ?? 1} → v{artifact.version ?? 1}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t("关闭预览", "Close preview")}
            className="rounded-btn p-1 text-ink-2 hover:bg-sunken hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {previewLoading && <p className="text-caption text-ink-3">{t("正在加载预览…", "Loading preview...")}</p>}
      {previewError && <p className="text-caption text-collide">{previewError}</p>}

      {!previewLoading && !previewError && previewBlobUrl && isImageArtifact(artifact) && (
        <img
          src={previewBlobUrl}
          alt={artifact.title}
          className="max-h-80 w-full rounded-tag border border-rule object-contain"
        />
      )}
      {!previewLoading && !previewError && previewBlobUrl && isPdfArtifact(artifact) && (
        <iframe
          src={previewBlobUrl}
          title={artifact.title}
          className="h-96 w-full rounded-tag border border-rule"
        />
      )}

      {!previewLoading && !previewError && previewText !== null && viewMode === "preview" && (
        <div onMouseUp={handleCaptureSelection}>
          {isCsvArtifact(artifact) ? (
            <CsvTablePreview text={previewText} />
          ) : (
            <div className="max-h-[420px] overflow-y-auto pr-1">
              <MarkdownPreview text={previewText} />
            </div>
          )}
          {targetNodeId && !selectedQuote && (
            <div className="mt-2.5 flex items-center justify-between border-t border-rule pt-2 text-caption text-ink-3">
              <span>
                {t(
                  "提示：在上方划选任意文本即可行内批注并直推 Agent",
                  "Tip: highlight any text above to annotate & push directly to Agent",
                )}
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedQuote(previewText.slice(0, 180).trim());
                  setSelectedLineLabel(t("全文摘要", "Document"));
                }}
                className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 font-medium text-ink-2 hover:border-rule-strong hover:text-ink"
              >
                <MessageSquarePlus className="h-3 w-3" />
                {t("批注并推给 Agent", "Annotate")}
              </button>
            </div>
          )}
        </div>
      )}

      {!previewLoading && !previewError && viewMode === "diff" && (
        <div className="space-y-2.5">
          {baseLoading && (
            <p className="text-caption text-ink-3">{t("正在加载历史版本进行对比…", "Loading base version...")}</p>
          )}
          {!baseLoading && diffResult && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                <div className="flex items-center gap-2 font-mono tabular-nums">
                  {baseArtifact && (
                    <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-ink-2">
                      v{baseArtifact.version ?? 1} → v{artifact.version ?? 1}
                    </span>
                  )}
                  <span className="rounded-tag bg-done-soft px-1.5 py-0.5 font-semibold text-done">
                    +{diffResult.added}
                  </span>
                  <span className="rounded-tag bg-collide-soft px-1.5 py-0.5 font-semibold text-collide">
                    -{diffResult.removed}
                  </span>
                </div>
                <span className="text-ink-3">
                  {t("点击任意差异行即可批注并直推 Agent", "Click any line to annotate & steer Agent")}
                </span>
              </div>
              <div className="max-h-[420px] overflow-auto rounded-tag border border-rule bg-paper font-mono text-caption tabular-nums">
                {diffResult.lines.map((line, idx) => {
                  const prefix = line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ";
                  const lineNo = line.newLine ?? line.oldLine ?? idx + 1;
                  const rowCls =
                    line.kind === "add"
                      ? "bg-done-soft/75 text-done hover:bg-done-soft"
                      : line.kind === "remove"
                        ? "bg-collide-soft/75 text-collide hover:bg-collide-soft"
                        : "text-ink-2 hover:bg-sunken/70";
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setSelectedQuote(line.text || "(空行)");
                        setSelectedLineLabel(`L${lineNo} (${prefix.trim() || "="})`);
                      }}
                      className={`flex w-full items-start gap-2 px-2 py-0.5 text-left transition-colors ${rowCls}`}
                    >
                      <span className="w-7 shrink-0 select-none text-right text-ink-3">
                        {line.oldLine ?? ""}
                      </span>
                      <span className="w-7 shrink-0 select-none border-r border-rule/70 pr-2 text-right text-ink-3">
                        {line.newLine ?? ""}
                      </span>
                      <span className="w-3 shrink-0 select-none font-bold">{prefix}</span>
                      <span
                        className={`min-w-0 flex-1 whitespace-pre-wrap break-all ${
                          line.kind === "remove" ? "line-through" : ""
                        }`}
                      >
                        {line.text || " "}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {targetNodeId && selectedQuote && (
        <div className="mt-2.5 space-y-2 rounded-btn border border-rule-strong bg-paper p-2.5 text-caption">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-ink">
                {t("行内批注引用", "Inline Annotation")} · {selectedLineLabel}
              </div>
              <div className="mt-0.5 line-clamp-2 rounded border border-rule bg-surface px-2 py-1 font-mono text-ink-2">
                {selectedQuote}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedQuote("");
                setSelectedLineLabel("");
              }}
              className="text-ink-3 hover:text-ink"
              aria-label={t("取消批注", "Cancel annotation")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="text"
              value={annotationNote}
              onChange={(e) => setAnnotationNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handlePushAnnotationToAgent();
                }
              }}
              placeholder={t(
                "输入修改要求或补充说明，直推给当前节点 Agent...",
                "Write revision instruction to push directly to Agent...",
              )}
              className="h-8 flex-1 min-w-[200px] rounded-btn border border-rule bg-surface px-2.5 text-caption text-ink focus:border-ink focus:outline-none"
            />
            <button
              type="button"
              disabled={sendingAnnotation || !annotationNote.trim()}
              onClick={() => void handlePushAnnotationToAgent()}
              className="inline-flex h-8 items-center gap-1 rounded-btn bg-ink px-2.5 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              <Send className="h-3 w-3" />
              {t("直推 Agent", "Push to Agent")}
            </button>
            {currentMemberId && (
              <button
                type="button"
                disabled={sendingAnnotation || !annotationNote.trim()}
                onClick={() => void handleCreateAnnotationRequest()}
                className="inline-flex h-8 items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 font-medium text-ink-2 hover:text-ink disabled:opacity-50"
              >
                <MessageSquarePlus className="h-3 w-3" />
                {t("发为请求", "As Request")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function UpstreamHandoffsSection({
  node,
  currentMemberId,
  entries,
  memberName,
  agentName,
  onSelectNode,
  onRefresh,
  onToast,
}: {
  node: EnrichedWorkNode;
  currentMemberId?: string;
  entries: UpstreamHandoffEntry[];
  memberName: (id: string) => string;
  agentName?: (id: string) => string;
  onSelectNode: (nodeId: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const { t, trError } = useI18n();
  const [previewArtifactId, setPreviewArtifactId] = useState<string | null>(null);
  const [ackingId, setAckingId] = useState<string | null>(null);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);

  useEffect(() => {
    setPreviewArtifactId(null);
  }, [node.id]);

  if (entries.length === 0) return null;

  const activePreview =
    entries.find((e) => e.artifact.id === previewArtifactId)?.artifact ?? null;
  const unackedCount = entries.filter((e) => !e.acknowledgedByMe && !e.agentReadByMe).length;

  async function handleAck(entry: UpstreamHandoffEntry) {
    setAckingId(entry.artifact.id);
    try {
      await rossyApi.acknowledgeNodeArtifact(entry.sourceNode.id, entry.artifact.id);
      onToast(
        t(
          `已签收 ${entry.artifact.title}（v${entry.version}）`,
          `Acknowledged ${entry.artifact.title} (v${entry.version})`,
        ),
      );
      onRefresh();
    } catch (err) {
      onToast(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setAckingId(null);
    }
  }

  async function handleConsentAndPushToAgent(entry: UpstreamHandoffEntry) {
    setDispatchingId(entry.artifact.id);
    try {
      await rossyApi.dispatchArtifactToAgent(entry.sourceNode.id, entry.artifact.id, node.id);
      onToast(
        t(
          `已同意并推给个人 Agent（Antigravity / Codex / WorkBuddy 插件将在下次对话自动直读 ${entry.artifact.title}）`,
          `Approved & pushed to your agent (${entry.artifact.title} will load automatically on your next prompt)`,
        ),
      );
      onRefresh();
    } catch (err) {
      onToast(trError(err instanceof Error ? err.message : String(err)));
    } finally {
      setDispatchingId(null);
    }
  }

  async function handleCopyFallbackPrompt(entry: UpstreamHandoffEntry) {
    const prompt = buildAgentReadArtifactPrompt({
      sourceNodeTitle: entry.sourceNode.title,
      targetNodeTitle: node.title,
      artifact: entry.artifact,
    });
    const ok = await copyTextToClipboard(prompt);
    onToast(
      ok
        ? t("已复制备用读取指令（给未装插件的 Agent 使用）", "Copied fallback read prompt")
        : t("复制失败，请手动复制", "Copy failed — please copy manually"),
    );
  }

  return (
    <section
      data-testid="upstream-handoffs-section"
      className="max-w-[68ch] space-y-3 py-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-section font-semibold tracking-tight text-ink">
            {t("上游交接文档", "Upstream Handoffs")}
          </h3>
          <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-2 tabular-nums">
            {entries.length}
          </span>
          {unackedCount > 0 && (
            <span className="rounded-tag bg-accent-soft px-2 py-0.5 text-caption font-medium text-accent">
              {t(`${unackedCount} 份待批准直读`, `${unackedCount} awaiting consent`)}
            </span>
          )}
        </div>
        <span className="text-caption text-ink-3">
          {t("自动来自前置节点", "From upstream nodes")}
        </span>
      </div>

      <div className="divide-y divide-rule border-t border-rule">
        {entries.map((entry) => {
          const {
            artifact,
            sourceNode,
            version,
            acknowledgedByMe,
            priorAckVersion,
            hasNewerVersionSinceAck,
            agentReadByMe,
            dispatchStatus,
            consumedByAgentName,
          } = entry;
          const isOpen = previewArtifactId === artifact.id;
          const previewable = canPreviewInline(artifact);
          const extLink = isExternalLink(artifact);
          const downloadable = isServerContentUri(artifact) || artifact.previewText !== undefined;
          const authorLabel = artifact.uploadedByMemberId
            ? memberName(artifact.uploadedByMemberId)
            : "";
          const viaAgent =
            artifact.uploadedByAgentId && agentName ? agentName(artifact.uploadedByAgentId) : "";
          const isReadByAgent = Boolean(agentReadByMe || dispatchStatus === "consumed_by_agent");
          const isApprovedQueued = !isReadByAgent && dispatchStatus === "approved_for_agent";

          return (
            <div
              key={artifact.id}
              data-testid={`upstream-handoff-${artifact.id}`}
              className={`py-3 transition-colors ${isOpen ? "bg-paper/60 -mx-2 px-2 rounded-tag" : ""}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2.5">
                  <span className="pt-0.5">{iconForArtifact(artifact)}</span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-body font-semibold text-ink">
                        {artifact.title}
                      </span>
                      <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-2 tabular-nums">
                        v{version}
                      </span>
                      {hasNewerVersionSinceAck && priorAckVersion !== null && (
                        <span className="rounded-tag bg-wait-soft px-1.5 py-0.5 text-caption font-medium text-wait">
                          已更新（上次签收 v{priorAckVersion}）
                        </span>
                      )}
                      {isReadByAgent ? (
                        <span
                          data-testid={`agent-read-badge-${artifact.id}`}
                          className="inline-flex items-center gap-1 rounded-tag border border-done/30 bg-done-soft px-2 py-0.5 font-mono text-caption font-medium text-done"
                        >
                          <AgentBrandIcon
                            kind={consumedByAgentName || "codex"}
                            className="h-3.5 w-3.5 shrink-0"
                          />
                          <Check className="h-3 w-3 shrink-0" />
                          <span>
                            {t(
                              `${consumedByAgentName || "个人 Agent"} 已直读`,
                              `Read by ${consumedByAgentName || "Agent"}`,
                            )}
                          </span>
                        </span>
                      ) : isApprovedQueued ? (
                        <span
                          data-testid={`agent-queued-badge-${artifact.id}`}
                          className="inline-flex items-center gap-1 rounded-tag border border-wait/30 bg-wait-soft px-2 py-0.5 text-caption font-medium text-wait"
                        >
                          <AgentBrandIcon
                            kind={viaAgent || "codex"}
                            className="h-3.5 w-3.5 shrink-0"
                          />
                          <span>{t("已同意 · 待 Agent 下次直读", "Approved · Queued for Hook")}</span>
                        </span>
                      ) : acknowledgedByMe ? (
                        <span className="inline-flex items-center gap-1 rounded-tag bg-done-soft px-1.5 py-0.5 text-caption font-medium text-done">
                          <Check className="h-3 w-3" />
                          {t("已签收", "Acknowledged")}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-caption text-ink-3">
                      <button
                        type="button"
                        onClick={() => onSelectNode(sourceNode.id)}
                        className="truncate text-ink-2 hover:text-ink hover:underline"
                      >
                        来自 {sourceNode.title}
                      </button>
                      {authorLabel && (
                        <span className="inline-flex items-center gap-1">
                          <span>{authorLabel}</span>
                          {viaAgent && (
                            <span className="inline-flex items-center gap-1 text-ink-2">
                              <span>·</span>
                              <AgentBrandIcon kind={viaAgent} className="h-3 w-3 shrink-0" />
                              <span>{viaAgent}</span>
                            </span>
                          )}
                        </span>
                      )}
                    </div>
                    {artifact.summary && (
                      <p className="mt-1.5 line-clamp-2 text-caption leading-relaxed text-ink-2">
                        {artifact.summary}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {previewable && (
                  <button
                    type="button"
                    onClick={() => setPreviewArtifactId(isOpen ? null : artifact.id)}
                    className={`inline-flex items-center gap-1 rounded-btn border px-2 py-1 text-caption font-medium transition-colors ${
                      isOpen
                        ? "border-ink bg-ink text-ink-fg"
                        : "border-rule bg-surface text-ink hover:border-rule-strong hover:bg-sunken"
                    }`}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {isOpen ? t("收起", "Hide") : t("预览 / Diff", "Preview / Diff")}
                  </button>
                )}
                {downloadable && (
                  <button
                    type="button"
                    onClick={() => void triggerArtifactDownload(artifact, onToast)}
                    className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-1 text-caption font-medium text-ink hover:border-rule-strong hover:bg-sunken"
                  >
                    <ArrowDownToLine className="h-3.5 w-3.5" />
                    {t("下载", "Download")}
                  </button>
                )}
                {extLink && (
                  <button
                    type="button"
                    onClick={() => void nativeBridge.openExternalUrl(artifact.uri)}
                    className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-1 text-caption font-medium text-ink hover:border-rule-strong hover:bg-sunken"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {t("打开", "Open")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopyFallbackPrompt(entry)}
                  title={t("备用：复制读取指令给未安装插件的 Agent", "Fallback: copy read prompt")}
                  aria-label={t("复制备用读取指令", "Copy fallback prompt")}
                  className="inline-flex items-center rounded-btn border border-rule bg-surface p-1.5 text-ink-3 hover:border-rule-strong hover:bg-sunken hover:text-ink"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <div className="ml-auto flex items-center gap-1.5">
                  {!acknowledgedByMe && !isReadByAgent && !isApprovedQueued && (
                    <button
                      type="button"
                      disabled={ackingId === artifact.id}
                      onClick={() => void handleAck(entry)}
                      className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-1 text-caption font-medium text-ink-2 hover:border-rule-strong hover:bg-sunken hover:text-ink disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {ackingId === artifact.id ? t("签收中…", "Saving…") : t("仅签收", "Ack Only")}
                    </button>
                  )}
                  {!isReadByAgent && !isApprovedQueued && (
                    <button
                      type="button"
                      data-testid={`consent-push-agent-${artifact.id}`}
                      disabled={dispatchingId === artifact.id}
                      onClick={() => void handleConsentAndPushToAgent(entry)}
                      className="inline-flex items-center gap-1.5 rounded-btn bg-accent px-2.5 py-1 text-caption font-semibold text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
                    >
                      <span className="inline-flex h-4 w-4 items-center justify-center rounded-tag bg-surface text-accent">
                        <CornerDownLeft className="h-2.5 w-2.5" />
                      </span>
                      <span>
                        {dispatchingId === artifact.id
                          ? t("推送中…", "Pushing…")
                          : t("同意并推给 Agent", "Approve & Push to Agent")}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {activePreview && (
        <InlineArtifactPreviewCard
          artifact={activePreview}
          allSiblingArtifacts={
            entries.find((e) => e.artifact.id === activePreview.id)?.sourceNode.artifactRefs ?? []
          }
          targetNodeId={node.id}
          {...(currentMemberId ? { currentMemberId } : {})}
          onRefresh={onRefresh}
          onToast={onToast}
          onClose={() => setPreviewArtifactId(null)}
        />
      )}
    </section>
  );
}

export function NodeArtifactsSection({
  node,
  currentMemberId,
  memberName,
  agentName,
  hasFeishuCloudDocSync = false,
  onRefresh,
  onToast,
}: {
  node: EnrichedWorkNode;
  currentMemberId: string;
  memberName: (id: string) => string;
  agentName?: (id: string) => string;
  hasFeishuCloudDocSync?: boolean;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [composerMode, setComposerMode] = useState<"closed" | "link" | "markdown">("closed");
  const [linkTitle, setLinkTitle] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkSummary, setLinkSummary] = useState("");
  const [syncFeishuSnapshot, setSyncFeishuSnapshot] = useState(true);
  const [resyncingArtId, setResyncingArtId] = useState<string | null>(null);
  const [mdTitle, setMdTitle] = useState("");
  const [mdSummary, setMdSummary] = useState("");
  const [mdBody, setMdBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const [previewArtifactId, setPreviewArtifactId] = useState<string | null>(null);
  const [pendingDeleteArt, setPendingDeleteArt] = useState<ArtifactRef | null>(null);

  const latestActiveArtifacts = useMemo(
    () => selectLatestActiveArtifacts(node.artifactRefs),
    [node.artifactRefs],
  );
  const supersededArtifacts = useMemo(
    () =>
      node.artifactRefs
        .filter((a) => a.status === "superseded")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [node.artifactRefs],
  );
  const visibleArtifacts = showHistory
    ? [...latestActiveArtifacts, ...supersededArtifacts]
    : latestActiveArtifacts;

  const activePreview = node.artifactRefs.find((a) => a.id === previewArtifactId) ?? null;

  // Reset preview cleanly when switching nodes.
  useEffect(() => {
    setPreviewArtifactId(null);
    setComposerMode("closed");
    setShowHistory(false);
  }, [node.id]);

  async function uploadFile(file: File) {
    if (file.size > 10 * 1024 * 1024) {
      onToast("单个文件不能超过 10 MB，大文件请改贴云文档链接");
      return;
    }
    setBusy(true);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      const contentBase64 = btoa(binary);
      const res = await rossyApi.addNodeArtifact(node.id, {
        mode: "file",
        title: file.name,
        fileName: file.name,
        mimeType: file.type || undefined,
        contentBase64,
        role: "handoff",
        uploadedByMemberId: currentMemberId,
      });
      onToast(`已交付 ${res.artifact.title}（v${res.artifact.version ?? 1}）`);
      setPreviewArtifactId(res.artifact.id);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const isFeishuCloudDocUrl = (raw: string) =>
    /https?:\/\/[a-zA-Z0-9.-]+\.(?:feishu\.cn|larksuite\.com|larkoffice\.com)\/(?:docx|wiki)\//i.test(
      raw.trim(),
    );

  async function handleAddLink() {
    if (!linkUrl.trim()) return;
    setBusy(true);
    try {
      const shouldSyncDoc =
        hasFeishuCloudDocSync && syncFeishuSnapshot && isFeishuCloudDocUrl(linkUrl);
      const res = await rossyApi.addNodeArtifact(node.id, {
        mode: "link",
        title: linkTitle.trim() || linkUrl.trim(),
        uri: linkUrl.trim(),
        ...(linkSummary.trim() ? { summary: linkSummary.trim() } : {}),
        ...(shouldSyncDoc ? { syncCloudDoc: true } : {}),
        role: "handoff",
        uploadedByMemberId: currentMemberId,
      });
      setLinkTitle("");
      setLinkUrl("");
      setLinkSummary("");
      setComposerMode("closed");
      if (res.cloudDocSynced) {
        setPreviewArtifactId(res.artifact.id);
        onToast(`已从飞书拉取正文为交接快照 ${res.artifact.title}（v${res.artifact.version ?? 1}）`);
      } else if (res.cloudDocSyncError) {
        onToast(`已关联链接（正文未拉取：${res.cloudDocSyncError}）`);
      } else {
        onToast(`已关联 ${res.artifact.title}`);
      }
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleResyncFeishuDoc(art: ArtifactRef) {
    setResyncingArtId(art.id);
    try {
      const res = await rossyApi.resyncFeishuDocArtifact(node.id, art.id);
      setPreviewArtifactId(res.artifact.id);
      onToast(
        `已同步飞书最新正文为 v${res.artifact.version ?? 1}（${res.syncedChars} 字符），下游可一键查看 Diff 并推给 Agent`,
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setResyncingArtId(null);
    }
  }

  async function handleAddMarkdown() {
    if (!mdTitle.trim() || !mdBody.trim()) return;
    setBusy(true);
    try {
      const res = await rossyApi.addNodeArtifact(node.id, {
        mode: "markdown",
        title: mdTitle.trim(),
        content: mdBody,
        ...(mdSummary.trim() ? { summary: mdSummary.trim() } : {}),
        role: "handoff",
        uploadedByMemberId: currentMemberId,
      });
      setMdTitle("");
      setMdSummary("");
      setMdBody("");
      setComposerMode("closed");
      setPreviewArtifactId(res.artifact.id);
      onToast(`已交付 ${res.artifact.title}（v${res.artifact.version ?? 1}）`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove(artifactId: string) {
    setBusy(true);
    try {
      await rossyApi.removeNodeArtifact(node.id, artifactId);
      if (previewArtifactId === artifactId) setPreviewArtifactId(null);
      onToast("已移除");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className={`max-w-[68ch] py-5 ${dragActive ? "rounded-card bg-sunken/70 px-2" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void uploadFile(file);
      }}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-section font-semibold tracking-tight text-ink">
            本节点交付文档
          </h3>
          <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-2 tabular-nums">
            {latestActiveArtifacts.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".md,.txt,.csv,.json,.png,.jpg,.jpeg,.webp,.pdf"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void uploadFile(file);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => setComposerMode((m) => (m === "markdown" ? "closed" : "markdown"))}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-1 text-caption font-medium text-ink hover:border-rule-strong hover:bg-sunken disabled:opacity-50"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            写交接稿
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-1 text-caption font-medium text-ink hover:border-rule-strong hover:bg-sunken disabled:opacity-50"
          >
            <Paperclip className="h-3.5 w-3.5" />
            上传文件
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setComposerMode((m) => (m === "link" ? "closed" : "link"))}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-1 text-caption font-medium text-ink hover:border-rule-strong hover:bg-sunken disabled:opacity-50"
          >
            <Link2 className="h-3.5 w-3.5" />
            云文档链接
          </button>
        </div>
      </div>

      {composerMode === "markdown" && (
        <div className="mb-3 space-y-2 border-y border-rule bg-paper/60 py-3">
          <input
            value={mdTitle}
            onChange={(e) => setMdTitle(e.target.value)}
            placeholder="文档标题（例如：登录错误码规范.md；同名再发自动升版本号）"
            className="w-full rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <input
            value={mdSummary}
            onChange={(e) => setMdSummary(e.target.value)}
            placeholder="交接摘要（可选，2 句话概括核心结论或本次变更）"
            className="w-full rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <textarea
            value={mdBody}
            onChange={(e) => setMdBody(e.target.value)}
            rows={5}
            placeholder="粘贴或输入 Markdown 正文（支持表格与代码块，下游成员与个人 Agent 可直接读取）"
            className="w-full rounded-btn border border-rule bg-surface px-2.5 py-1.5 font-mono text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setComposerMode("closed")}
              className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink-2 hover:bg-sunken"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy || !mdTitle.trim() || !mdBody.trim()}
              onClick={() => void handleAddMarkdown()}
              className="rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              保存并交付下游
            </button>
          </div>
        </div>
      )}

      {composerMode === "link" && (
        <div className="mb-3 space-y-2 border-y border-rule bg-paper/60 py-3">
          <input
            value={linkTitle}
            onChange={(e) => setLinkTitle(e.target.value)}
            placeholder="文档名称（例如：Q1 宣发排期表）"
            className="w-full rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <input
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="粘贴飞书 / Notion / Google Docs / Figma / 语雀链接（https://...）"
            className="w-full rounded-btn border border-rule bg-surface px-2.5 py-1.5 font-mono text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <input
            value={linkSummary}
            onChange={(e) => setLinkSummary(e.target.value)}
            placeholder="交接摘要（推荐填写关键结论，方便下游成员和 Agent 不跳外链也能对齐）"
            className="w-full rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          {hasFeishuCloudDocSync && isFeishuCloudDocUrl(linkUrl) && (
            <label className="flex cursor-pointer items-center gap-2 rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink">
              <input
                type="checkbox"
                checked={syncFeishuSnapshot}
                onChange={(e) => setSyncFeishuSnapshot(e.target.checked)}
                className="accent-ink"
              />
              <span>自动通过飞书应用拉取完整正文为 Markdown 快照（下游 Agent 可零复制直读）</span>
            </label>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setComposerMode("closed")}
              className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink-2 hover:bg-sunken"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy || !linkUrl.trim()}
              onClick={() => void handleAddLink()}
              className="rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              保存链接
            </button>
          </div>
        </div>
      )}

      {visibleArtifacts.length === 0 ? (
        <p className="text-caption leading-relaxed text-ink-3">
          还没有交付文档。拖入 .md / .csv / 图片 / .pdf 文件、写交接稿，或由个人 Agent 通过 MCP 直接交接；下游依赖节点会自动收到。
        </p>
      ) : (
        <div className="divide-y divide-rule border-t border-rule">
          {visibleArtifacts.map((art) => {
            const previewable = canPreviewInline(art);
            const extLink = isExternalLink(art);
            const downloadable = isServerContentUri(art) || art.previewText !== undefined;
            const isOpen = previewArtifactId === art.id;
            const isSuperseded = art.status === "superseded";
            const providerLabel = art.provider ? PROVIDER_LABELS[art.provider] : undefined;
            const sizeLabel = formatBytes(art.sizeBytes);
            const ackCount = Object.keys(art.acknowledgedBy ?? {}).length;
            const agentReaders = Object.values(art.agentReadBy ?? {});
            const viaAgent =
              art.uploadedByAgentId && agentName ? agentName(art.uploadedByAgentId) : "";

            return (
              <div
                key={art.id}
                className={`py-3 transition-colors ${
                  isOpen ? "rounded-tag bg-paper/70 -mx-2 px-2" : ""
                } ${isSuperseded ? "opacity-65" : ""}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span className="pt-0.5">{iconForArtifact(art)}</span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-body font-semibold text-ink">{art.title}</span>
                        {art.version && (
                          <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-2 tabular-nums">
                            v{art.version}
                          </span>
                        )}
                        {isSuperseded && (
                          <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-caption text-ink-3">
                            历史版本
                          </span>
                        )}
                        {!isSuperseded &&
                          agentReaders.slice(0, 2).map((reader) => (
                            <span
                              key={`${art.id}:${reader.agentId}`}
                              className="inline-flex items-center gap-1 rounded-tag border border-done/30 bg-done-soft px-1.5 py-0.5 font-mono text-caption font-medium text-done"
                            >
                              <AgentBrandIcon
                                kind={reader.agentName}
                                className="h-3 w-3 shrink-0"
                              />
                              <Check className="h-3 w-3 shrink-0" />
                              <span>{reader.agentName} 已直读</span>
                            </span>
                          ))}
                        {!isSuperseded && agentReaders.length === 0 && ackCount > 0 && (
                          <span className="rounded-tag bg-done-soft px-1.5 py-0.5 text-caption text-done">
                            {ackCount} 人已签收
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-caption text-ink-3">
                        {providerLabel && <span>{providerLabel}</span>}
                        {sizeLabel && <span className="font-mono tabular-nums">{sizeLabel}</span>}
                        {art.uploadedByMemberId && (
                          <span className="inline-flex items-center gap-1">
                            <span>{memberName(art.uploadedByMemberId)}</span>
                            {viaAgent && (
                              <span className="inline-flex items-center gap-1 text-ink-2">
                                <span>·</span>
                                <AgentBrandIcon kind={viaAgent} className="h-3 w-3 shrink-0" />
                                <span>{viaAgent}</span>
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                      {art.summary && (
                        <p className="mt-1.5 line-clamp-2 text-caption leading-relaxed text-ink-2">
                          {art.summary}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {previewable && (
                      <button
                        type="button"
                        onClick={() => setPreviewArtifactId(isOpen ? null : art.id)}
                        className={`inline-flex items-center gap-1 rounded-btn border px-2 py-0.5 text-caption font-medium ${
                          isOpen
                            ? "border-ink bg-ink text-ink-fg"
                            : "border-rule bg-surface text-ink hover:border-rule-strong hover:bg-sunken"
                        }`}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        {isOpen ? "收起" : "预览"}
                      </button>
                    )}
                    {downloadable && (
                      <button
                        type="button"
                        title="下载文档"
                        aria-label="下载文档"
                        onClick={() => void triggerArtifactDownload(art, onToast)}
                        className="rounded-btn border border-rule bg-surface p-1 text-ink-2 hover:border-rule-strong hover:bg-sunken hover:text-ink"
                      >
                        <ArrowDownToLine className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {extLink && (
                      <button
                        type="button"
                        onClick={() => void nativeBridge.openExternalUrl(art.uri)}
                        className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink hover:border-rule-strong hover:bg-sunken"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        打开
                      </button>
                    )}
                    {!extLink && art.sourceUrl && (
                      <button
                        type="button"
                        title="打开源云文档"
                        onClick={() => void nativeBridge.openExternalUrl(art.sourceUrl!)}
                        className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink hover:border-rule-strong hover:bg-sunken"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        源文档
                      </button>
                    )}
                    {hasFeishuCloudDocSync &&
                      !isSuperseded &&
                      (isFeishuCloudDocUrl(art.sourceUrl ?? "") ||
                        isFeishuCloudDocUrl(art.uri)) && (
                        <button
                          type="button"
                          disabled={resyncingArtId === art.id}
                          onClick={() => void handleResyncFeishuDoc(art)}
                          title="从飞书拉取最新正文并生成新版本交接快照"
                          className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink hover:border-rule-strong hover:bg-sunken disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${
                              resyncingArtId === art.id ? "animate-spin" : ""
                            }`}
                          />
                          {resyncingArtId === art.id ? "同步中..." : "同步新版"}
                        </button>
                      )}
                    <button
                      type="button"
                      disabled={busy}
                      title="移除交付物"
                      aria-label="移除交付物"
                      onClick={() => setPendingDeleteArt(art)}
                      className="rounded-btn p-1 text-ink-3 hover:bg-sunken hover:text-collide disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          {supersededArtifacts.length > 0 && (
            <div className="pt-2.5">
              <button
                type="button"
                onClick={() => setShowHistory((v) => !v)}
                className="text-caption text-ink-3 hover:text-ink hover:underline"
              >
                {showHistory
                  ? "收起历史版本"
                  : `显示历史版本（${supersededArtifacts.length}）`}
              </button>
            </div>
          )}
        </div>
      )}

      {activePreview && (
        <InlineArtifactPreviewCard
          artifact={activePreview}
          allSiblingArtifacts={node.artifactRefs}
          targetNodeId={node.id}
          currentMemberId={currentMemberId}
          onRefresh={onRefresh}
          onToast={onToast}
          onClose={() => setPreviewArtifactId(null)}
        />
      )}

      <ConfirmDialog
        open={Boolean(pendingDeleteArt)}
        title="移除交付物"
        description={`确认移除 ${pendingDeleteArt?.title ?? "该交付物"} 吗？移除后无法恢复。`}
        confirmLabel="确认移除"
        danger
        busy={busy}
        onCancel={() => setPendingDeleteArt(null)}
        onConfirm={async () => {
          if (!pendingDeleteArt) return;
          const id = pendingDeleteArt.id;
          setPendingDeleteArt(null);
          await handleRemove(id);
        }}
      />
    </section>
  );
}
