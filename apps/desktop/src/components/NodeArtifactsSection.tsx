import {
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Link2,
  Paperclip,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { nativeBridge, rossyApi } from "../api";
import type { ArtifactProvider, ArtifactRef, EnrichedWorkNode } from "../types";
import { ConfirmDialog } from "./ui/Dialog";

const PROVIDER_LABELS: Record<ArtifactProvider, string> = {
  feishu: "飞书文档",
  notion: "Notion",
  gdocs: "Google Docs",
  figma: "Figma",
  yuque: "语雀",
  local: "附件",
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

function MarkdownPreview({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  return (
    <div className="space-y-1.5 text-body text-ink">
      {lines.map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={idx} className="h-1" />;
        if (trimmed.startsWith("### ")) {
          return (
            <div key={idx} className="pt-1 text-body font-semibold text-ink">
              {trimmed.slice(4)}
            </div>
          );
        }
        if (trimmed.startsWith("## ")) {
          return (
            <div key={idx} className="pt-1.5 text-section font-semibold text-ink">
              {trimmed.slice(3)}
            </div>
          );
        }
        if (trimmed.startsWith("# ")) {
          return (
            <div key={idx} className="text-section font-semibold text-ink">
              {trimmed.slice(2)}
            </div>
          );
        }
        if (trimmed.startsWith("> ")) {
          return (
            <div key={idx} className="rounded-tag bg-sunken px-2.5 py-1.5 text-caption text-ink-2">
              {trimmed.slice(2)}
            </div>
          );
        }
        if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
          return (
            <div key={idx} className="pl-2 text-body text-ink-2">
              {trimmed}
            </div>
          );
        }
        return (
          <p key={idx} className="whitespace-pre-wrap text-body text-ink-2">
            {line}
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

export function NodeArtifactsSection({
  node,
  currentMemberId,
  memberName,
  onRefresh,
  onToast,
}: {
  node: EnrichedWorkNode;
  currentMemberId: string;
  memberName: (id: string) => string;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [composerMode, setComposerMode] = useState<"closed" | "link">("closed");
  const [linkTitle, setLinkTitle] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [previewArtifactId, setPreviewArtifactId] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [pendingDeleteArt, setPendingDeleteArt] = useState<ArtifactRef | null>(null);

  const activePreview = node.artifactRefs.find((a) => a.id === previewArtifactId) ?? null;

  // Reset preview cleanly when switching nodes.
  useEffect(() => {
    setPreviewArtifactId(null);
    setComposerMode("closed");
  }, [node.id]);

  useEffect(() => {
    let cancelled = false;
    let createdBlobUrl: string | null = null;
    // B-13 fix: always reset previewLoading when switching artifacts
    setPreviewLoading(false);
    setPreviewError(null);
    setPreviewText(null);
    setPreviewBlobUrl(null);

    if (!activePreview) return;

    if (activePreview.previewText !== undefined && !isImageArtifact(activePreview) && !isPdfArtifact(activePreview)) {
      setPreviewText(activePreview.previewText);
      return;
    }

    if (!isServerContentUri(activePreview)) return;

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
          setPreviewError(err instanceof Error ? err.message : String(err));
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
        uploadedByMemberId: currentMemberId,
      });
      onToast(`已上传 ${res.artifact.title}`);
      setPreviewArtifactId(res.artifact.id);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleAddLink() {
    if (!linkUrl.trim()) return;
    setBusy(true);
    try {
      const res = await rossyApi.addNodeArtifact(node.id, {
        mode: "link",
        title: linkTitle.trim() || linkUrl.trim(),
        uri: linkUrl.trim(),
        uploadedByMemberId: currentMemberId,
      });
      setLinkTitle("");
      setLinkUrl("");
      setComposerMode("closed");
      onToast(`已关联 ${res.artifact.title}`);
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

  function iconFor(art: ArtifactRef) {
    if (isCsvArtifact(art) || art.kind === "sheet") return <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-ink-2" />;
    if (isImageArtifact(art)) return <ImageIcon className="h-3.5 w-3.5 shrink-0 text-ink-2" />;
    if (isExternalLink(art)) return <Link2 className="h-3.5 w-3.5 shrink-0 text-ink-2" />;
    return <FileText className="h-3.5 w-3.5 shrink-0 text-ink-2" />;
  }

  return (
    <section
      className={`py-5 ${dragActive ? "rounded-card bg-sunken px-2" : ""}`}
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
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="text-section font-semibold text-ink">
          交付物和文档（{node.artifactRefs.length}）
        </h3>
        <div className="flex items-center gap-1.5">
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
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
          >
            <Paperclip className="h-3.5 w-3.5" />
            上传文件
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setComposerMode((m) => (m === "link" ? "closed" : "link"))}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
          >
            <Link2 className="h-3.5 w-3.5" />
            云文档链接
          </button>
        </div>
      </div>

      {composerMode === "link" && (
        <div className="mb-3 space-y-2 rounded-card border border-rule bg-surface p-3">
          <input
            value={linkTitle}
            onChange={(e) => setLinkTitle(e.target.value)}
            placeholder="文档名称（例如：Q1 宣发排期表）"
            className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <input
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="粘贴飞书 / Notion / Google Docs / Figma / 语雀链接（https://...）"
            className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 font-mono text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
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
              disabled={busy || !linkUrl.trim()}
              onClick={() => void handleAddLink()}
              className="rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              保存链接
            </button>
          </div>
        </div>
      )}

      {node.artifactRefs.length === 0 ? (
        <p className="text-caption text-ink-3">
          还没有交付物。拖入 .md / .csv / 图片 / .pdf 文件，或贴入飞书 / Notion / Figma 链接即可在此预览。
        </p>
      ) : (
        <div className="space-y-2">
          {node.artifactRefs.map((art) => {
            const previewable = canPreviewInline(art);
            const extLink = isExternalLink(art);
            const isOpen = previewArtifactId === art.id;
            const providerLabel = art.provider ? PROVIDER_LABELS[art.provider] : undefined;
            const sizeLabel = formatBytes(art.sizeBytes);
            return (
              <div
                key={art.id}
                className={`rounded-card border bg-surface p-3 ${
                  isOpen ? "border-ink" : "border-rule"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <span className="pt-0.5">{iconFor(art)}</span>
                    <div className="min-w-0">
                      <div className="truncate text-body font-medium text-ink">{art.title}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-caption text-ink-3">
                        {providerLabel && <span>{providerLabel}</span>}
                        {sizeLabel && <span className="font-mono">{sizeLabel}</span>}
                        {art.uploadedByMemberId && <span>{memberName(art.uploadedByMemberId)}</span>}
                      </div>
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
                            : "border-rule bg-surface text-ink hover:bg-sunken"
                        }`}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        {isOpen ? "收起" : "预览"}
                      </button>
                    )}
                    {extLink && (
                      <button
                        type="button"
                        onClick={() => void nativeBridge.openExternalUrl(art.uri)}
                        className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink hover:bg-sunken"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        打开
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
        </div>
      )}

      {/* Inline native preview box inside the Right Inspector */}
      {activePreview && (
        <div className="mt-3 rounded-card border border-rule bg-surface p-3.5">
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-rule pb-2">
            <span className="truncate text-body font-semibold text-ink">
              预览：{activePreview.title}
            </span>
            <button
              type="button"
              onClick={() => setPreviewArtifactId(null)}
              aria-label="关闭预览"
              className="rounded-btn p-1 text-ink-2 hover:bg-sunken hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {previewLoading && <p className="text-caption text-ink-3">正在加载预览…</p>}
          {previewError && <p className="text-caption text-collide">{previewError}</p>}
          {!previewLoading && !previewError && previewBlobUrl && isImageArtifact(activePreview) && (
            <img
              src={previewBlobUrl}
              alt={activePreview.title}
              className="max-h-72 w-full rounded-tag border border-rule object-contain"
            />
          )}
          {!previewLoading && !previewError && previewBlobUrl && isPdfArtifact(activePreview) && (
            <iframe
              src={previewBlobUrl}
              title={activePreview.title}
              className="h-80 w-full rounded-tag border border-rule"
            />
          )}
          {!previewLoading && !previewError && previewText !== null && (
            isCsvArtifact(activePreview) ? (
              <CsvTablePreview text={previewText} />
            ) : (
              <div className="max-h-72 overflow-y-auto pr-1">
                <MarkdownPreview text={previewText} />
              </div>
            )
          )}
        </div>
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
