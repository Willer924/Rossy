import { AlertTriangle, Copy, Layers } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { isTauriRuntime, nativeBridge, rossyApi } from "../api";
import { GROUP_COLOR_TOKENS } from "../tokens";
import { copyTextToClipboard } from "../utils/clipboard";
import type {
  DeviceSettingsV2,
  GraphOp,
  NodeGroupVisibility,
  PriorityLevel,
  ProjectSnapshot,
  ProjectTrack,
} from "../types";
import {
  extractMentionedMemberIds,
  findSimilarNodesLocal,
  isSubNode,
  parseTextToGraphOpsOffline,
  suggestPredecessorNodes,
  type PredecessorSuggestion,
} from "../utils/workflow";
import { GroupSwatch } from "./Identity";
import { MentionTextarea } from "./MentionTextarea";
import { PredecessorPicker } from "./PredecessorPicker";
import { Dialog } from "./ui/Dialog";

export interface NodeCreatePreset {
  parentId?: string;
  dependsOn?: string[];
  groupIds?: string[];
  track?: ProjectTrack;
  priority?: PriorityLevel;
  title?: string;
  description?: string;
  groundedInEventIds?: string[];
  posX?: number;
  posY?: number;
  initialMode?: "single" | "draft_graph";
}

/**
 * Single unified node creation dialog hoisted to App level (B-4 fix: works in BOTH
 * Canvas and List modes, and from Inbox/Detail/Shortcuts). Supports single-node creation
 * (with Phase 1 + optional Tier-1 semantic predecessor hints) and "一段话生成草图"
 * (local Tier-1 LLM or zero-key offline splitter -> GraphChangeSet ghost preview).
 */
export function NodeCreateDialog({
  open,
  preset,
  snapshot,
  currentMemberId,
  activeGroupId,
  deviceSettings,
  onClose,
  onCreated,
  onGraphChangeSetProposed,
  onToast,
}: {
  open: boolean;
  preset: NodeCreatePreset | null;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  activeGroupId: string | null;
  deviceSettings?: DeviceSettingsV2;
  onClose: () => void;
  onCreated: (nodeId?: string) => void;
  onGraphChangeSetProposed?: (changeSetId: string) => void;
  onToast: (msg: string) => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"single" | "draft_graph">("single");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [draftText, setDraftText] = useState("");
  const [track, setTrack] = useState<ProjectTrack>(snapshot.project.defaultTrack);
  const [priority, setPriority] = useState<PriorityLevel>("P2");
  const [ownerId, setOwnerId] = useState("");
  const [parentId, setParentId] = useState("");
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [groupVis, setGroupVis] = useState<NodeGroupVisibility>("project");
  const [manualDepIds, setManualDepIds] = useState<string[]>([]);
  const [dismissedAutoDepIds, setDismissedAutoDepIds] = useState<string[]>([]);
  const [mentionTargets, setMentionTargets] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [parsingDraft, setParsingDraft] = useState(false);
  const [semanticSuggestions, setSemanticSuggestions] = useState<PredecessorSuggestion[]>([]);
  const [semanticLoading, setSemanticLoading] = useState(false);
  const parseRequestIdRef = useRef<string | null>(null);

  const tier1Ready = Boolean(
    isTauriRuntime() &&
      deviceSettings?.tier1Enabled &&
      deviceSettings.tier1ApiBase.trim() &&
      deviceSettings.tier1Model.trim(),
  );

  // Reset all fields ONLY when the modal transitions to open (never while open on SSE refresh!)
  useEffect(() => {
    if (!open) return;
    setMode(preset?.initialMode ?? "single");
    setTitle(preset?.title ?? "");
    setDescription(preset?.description ?? "");
    setDraftText("");
    setTrack(preset?.track ?? snapshot.project.defaultTrack);
    setPriority(preset?.priority ?? "P2");
    setOwnerId("");
    setParentId(preset?.parentId ?? "");
    const initialGroups =
      preset?.groupIds !== undefined
        ? preset.groupIds
        : activeGroupId
          ? [activeGroupId]
          : [];
    setGroupIds(initialGroups);
    setGroupVis("project");
    setManualDepIds(preset?.dependsOn ?? []);
    setDismissedAutoDepIds([]);
    setMentionTargets([]);
    setCreating(false);
    setParsingDraft(false);
    setSemanticSuggestions([]);
    setSemanticLoading(false);
    parseRequestIdRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const activeGroups = useMemo(
    () => snapshot.groups.filter((g) => !g.archivedAt),
    [snapshot.groups],
  );

  const primaryGroupId = groupIds[0] ?? activeGroupId;
  const draftCombined = `${title} ${description}`.trim();

  const heuristicSuggestions = useMemo(
    () =>
      suggestPredecessorNodes(snapshot.nodes, draftCombined, {
        activeGroupId: primaryGroupId,
      }),
    [snapshot.nodes, draftCombined, primaryGroupId],
  );

  // Stage 2: 600ms debounced Tier-1 semantic predecessor inference (never auto-selects!)
  useEffect(() => {
    if (!open || mode !== "single" || !tier1Ready || draftCombined.length < 6 || snapshot.nodes.length === 0) {
      setSemanticSuggestions([]);
      setSemanticLoading(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setSemanticLoading(true);
      const candidates = snapshot.nodes
        .slice(0, 24)
        .map((n) => ({
          id: n.id,
          title: n.title,
          status: n.derivedState.status,
          groups: n.groupIds ?? [],
        }));
      void nativeBridge
        .inferSemanticPredecessorsTier1({
          draftText: draftCombined,
          candidateNodesJson: JSON.stringify(candidates),
          apiBaseUrl: deviceSettings!.tier1ApiBase.trim(),
          model: deviceSettings!.tier1Model.trim(),
        })
        .then((items) => {
          if (cancelled || !Array.isArray(items)) return;
          const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
          const mapped: PredecessorSuggestion[] = [];
          for (const it of items) {
            const target = nodeById.get(it.nodeId);
            if (!target) continue;
            mapped.push({
              nodeId: target.id,
              title: target.title,
              confidence: it.confidence === "high" ? "high" : "medium",
              score: it.score,
              reason: `语义建议：${it.reason}`,
              sameGroup: Boolean(primaryGroupId && (target.groupIds ?? []).includes(primaryGroupId)),
              autoSelect: false,
              source: "semantic",
            });
          }
          setSemanticSuggestions(mapped);
        })
        .catch(() => {
          if (!cancelled) setSemanticSuggestions([]);
        })
        .finally(() => {
          if (!cancelled) setSemanticLoading(false);
        });
    }, 600);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    open,
    mode,
    tier1Ready,
    draftCombined,
    snapshot.nodes,
    primaryGroupId,
    deviceSettings?.tier1ApiBase,
    deviceSettings?.tier1Model,
  ]);

  const suggestions = useMemo(() => {
    const seen = new Set(heuristicSuggestions.map((s) => s.nodeId));
    const merged = [...heuristicSuggestions];
    for (const sem of semanticSuggestions) {
      if (!seen.has(sem.nodeId)) {
        merged.push(sem);
        seen.add(sem.nodeId);
      }
    }
    return merged.slice(0, 4);
  }, [heuristicSuggestions, semanticSuggestions]);

  const autoDepIds = useMemo(
    () =>
      suggestions
        .filter(
          (s) =>
            s.autoSelect &&
            !dismissedAutoDepIds.includes(s.nodeId) &&
            !manualDepIds.includes(s.nodeId),
        )
        .map((s) => s.nodeId),
    [suggestions, dismissedAutoDepIds, manualDepIds],
  );

  const effectiveDepIds = useMemo(
    () => Array.from(new Set([...manualDepIds, ...autoDepIds])),
    [manualDepIds, autoDepIds],
  );

  const similarMatches = useMemo(
    () => (draftCombined.length >= 4 ? findSimilarNodesLocal(snapshot.nodes, draftCombined) : []),
    [snapshot.nodes, draftCombined],
  );

  async function handleCreate() {
    const cleanTitle = title.trim();
    if (!cleanTitle || creating) return;
    if (groupVis === "group_only" && groupIds.length === 0) {
      onToast("勾选仅小组可见时，请至少选择一个小组");
      return;
    }
    setCreating(true);
    try {
      const textMentioned = extractMentionedMemberIds(
        `${cleanTitle} ${description}`,
        snapshot.members,
        snapshot.groups,
      );
      const targetIds = Array.from(
        new Set([
          ...(ownerId ? [ownerId] : []),
          ...mentionTargets,
          ...textMentioned,
        ]),
      );
      const res = await rossyApi.createNode({
        projectId: snapshot.project.id,
        title: cleanTitle,
        description: description.trim() || cleanTitle,
        track,
        priority,
        ...(parentId ? { parentId } : {}),
        dependsOn: effectiveDepIds,
        ownerMemberIds: ownerId ? [ownerId] : [],
        groupIds,
        groupVisibility: groupIds.length > 0 ? groupVis : "project",
        ...(preset?.groundedInEventIds?.length
          ? { groundedInEventIds: preset.groundedInEventIds }
          : {}),
        ...(preset?.posX !== undefined ? { posX: preset.posX } : {}),
        ...(preset?.posY !== undefined ? { posY: preset.posY } : {}),
        initialRequest: {
          authorMemberId: currentMemberId,
          body: description.trim() || cleanTitle,
          targetMemberIds: targetIds,
          blocking: false,
          acceptanceCriteria: [],
        },
      });
      onToast(
        effectiveDepIds.length > 0
          ? `已创建 ${cleanTitle}，关联 ${effectiveDepIds.length} 个前置`
          : `已创建 ${cleanTitle}`,
      );
      onClose();
      onCreated(res.node?.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  async function handleGenerateGraphDraft() {
    const clean = draftText.trim();
    if (!clean || parsingDraft) return;
    setParsingDraft(true);
    const reqId = `gparse_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    parseRequestIdRef.current = reqId;
    try {
      let summary = "";
      let ops: GraphOp[] = [];
      let perOpConfidence: number[] = [];

      if (tier1Ready && deviceSettings) {
        const existingNodesJson = JSON.stringify(
          snapshot.nodes.slice(0, 40).map((n) => ({
            id: n.id,
            title: n.title,
            track: n.track,
            status: n.derivedState.status,
            ownerMemberIds: n.ownerMemberIds,
            groupIds: n.groupIds ?? [],
          })),
        );
        const membersJson = JSON.stringify(
          snapshot.members.map((m) => ({
            id: m.id,
            displayName: m.displayName,
            roles: m.manifest.roles,
            keywords: m.manifest.keywords,
          })),
        );
        try {
          const llmRes = await nativeBridge.parseWorkflowGraphTier1({
            requestId: reqId,
            sourceText: clean,
            existingNodesJson,
            membersJson,
            apiBaseUrl: deviceSettings.tier1ApiBase.trim(),
            model: deviceSettings.tier1Model.trim(),
          });
          if (parseRequestIdRef.current !== reqId) return;
          if (llmRes && Array.isArray(llmRes.ops) && llmRes.ops.length > 0) {
            summary = llmRes.summary;
            ops = llmRes.ops.map((op) =>
              op.op === "add_node" && groupIds.length > 0 && !(op.groupIds?.length)
                ? { ...op, groupIds }
                : op,
            );
            perOpConfidence = llmRes.perOpConfidence;
            if (llmRes.truncated) {
              onToast(`原文共 ${llmRes.originalLength} 字，已截取前 ${llmRes.usedLength} 字生成草图`);
            }
          }
        } catch (llmErr) {
          if (parseRequestIdRef.current !== reqId) return;
          const msg = llmErr instanceof Error ? llmErr.message : String(llmErr);
          if (msg.includes("取消")) {
            onToast("已取消草图生成");
            return;
          }
          onToast(`外部模型解析失败，已切换本机离线拆图：${msg}`);
        }
      }

      if (ops.length === 0) {
        const offline = parseTextToGraphOpsOffline(clean, snapshot, {
          defaultTrack: track,
          groupIds,
        });
        summary = offline.summary;
        ops = offline.ops;
        perOpConfidence = offline.perOpConfidence;
      }

      if (ops.length === 0) {
        onToast("未能拆出有效节点，请补充更具体的步骤描述");
        return;
      }

      const res = await rossyApi.proposeGraphChangeSet(snapshot.project.id, {
        source: "doc_plan_local",
        summary: summary || "从文本生成的工作流草图",
        ops,
        perOpConfidence,
        baseGraphVersion: snapshot.project.graphVersion,
      });

      onToast(`已生成建图预览（${ops.length} 项变更），确认后才会落图`);
      onClose();
      onGraphChangeSetProposed?.(res.changeSetId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      if (parseRequestIdRef.current === reqId) {
        parseRequestIdRef.current = null;
      }
      setParsingDraft(false);
    }
  }

  async function handleCancelDraftParse() {
    const reqId = parseRequestIdRef.current;
    parseRequestIdRef.current = null;
    setParsingDraft(false);
    if (reqId && isTauriRuntime()) {
      await nativeBridge.cancelWorkflowGraphParse(reqId);
    }
    onToast("已取消生成");
  }

  async function handleCopyForPrivateAgent() {
    const clean = draftText.trim();
    const prompt = [
      `请通过 Rossy MCP 为项目 ${snapshot.project.name}（projectId: ${snapshot.project.id}）执行文档建图：`,
      `1. 先调用 rossy_get_graph_context 读取现有节点、依赖和成员职责，避免重复建卡；`,
      `2. 将下方需求拆成节点与连线（仅明确先后阻塞用 blocks，其余参考用 related），再调用 rossy_propose_graph_changes 提交待确认预览；`,
      `3. 不要直接修改现有负责人，交由我在 Rossy 画布预览确认。`,
      ``,
      `需求原文：`,
      clean || "（请在此粘贴会议纪要或需求段落）",
    ].join("\n");
    const ok = await copyTextToClipboard(prompt);
    if (ok) {
      onToast("已复制给私人 Agent 的建图指令，直接粘贴到 Codex / Claude / Antigravity 即可");
    } else {
      onToast("复制失败，请手动复制文本内容");
    }
  }

  const showModeTabs = !preset?.parentId && !preset?.dependsOn?.length;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={
        preset?.parentId
          ? t("新建子项", "New Subtask")
          : preset?.dependsOn?.length
            ? t("新建后续节点", "New Follow-up Node")
            : mode === "draft_graph"
              ? t("一段话生成工作流草图", "Generate Workflow Draft from Text")
              : t("新建节点", "New Node")
      }
      subtitle={
        mode === "draft_graph"
          ? t(
              "粘贴一段需求或会议纪要，先在画布上以虚线预览，确认后才会正式落图",
              "Paste a spec or meeting notes to preview dashed AI draft nodes on canvas before confirming",
            )
          : t(
              "研发与非研发节点可在同一张工作流中共同推进",
              "Coordinate engineering branches and general deliverables on the same workflow canvas",
            )
      }
      maxWidth="max-w-lg"
      footer={
        mode === "draft_graph" ? (
          <>
            <button
              type="button"
              onClick={() => void handleCopyForPrivateAgent()}
              className="mr-auto inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
            >
              <Copy className="h-3.5 w-3.5" />
              {t("复制给私人 Agent", "Copy Prompt for Agent")}
            </button>
            {parsingDraft ? (
              <button
                type="button"
                onClick={() => void handleCancelDraftParse()}
                className="rounded-btn border border-collide/40 bg-surface px-3 py-1 text-body font-medium text-collide hover:bg-collide-soft"
              >
                {t("取消生成", "Cancel")}
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
              >
                {t("取消", "Cancel")}
              </button>
            )}
            <button
              type="button"
              disabled={parsingDraft || !draftText.trim()}
              onClick={() => void handleGenerateGraphDraft()}
              data-testid="generate-graph-draft-btn"
              className="inline-flex items-center gap-1 rounded-btn bg-accent px-3.5 py-1 text-body font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
            >
              <Layers className="h-3.5 w-3.5" />
              {parsingDraft ? t("正在生成草图…", "Generating…") : t("生成预览", "Preview Draft")}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={onClose}
              className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
            >
              {t("取消", "Cancel")}
            </button>
            <button
              type="button"
              disabled={creating || !title.trim()}
              onClick={() => void handleCreate()}
              className="rounded-btn bg-ink px-3.5 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {creating ? t("正在创建…", "Creating…") : t("创建", "Create")}
            </button>
          </>
        )
      }
    >
      <div className="space-y-3.5 text-body">
        {showModeTabs && (
          <div
            role="tablist"
            className="grid grid-cols-2 gap-1 rounded-tag border border-rule bg-paper p-0.5 text-caption"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "single"}
              onClick={() => setMode("single")}
              className={`rounded-tag py-1 font-medium ${
                mode === "single"
                  ? "bg-surface text-ink ring-1 ring-rule"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              {t("新建单个节点", "Single Node")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "draft_graph"}
              data-testid="tab-draft-graph"
              onClick={() => setMode("draft_graph")}
              className={`inline-flex items-center justify-center gap-1 rounded-tag py-1 font-medium ${
                mode === "draft_graph"
                  ? "bg-surface text-ink ring-1 ring-rule"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              {t("一段话生成草图", "Text to Graph Draft")}
            </button>
          </div>
        )}

        {mode === "draft_graph" ? (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-caption font-medium text-ink-2">
                输入需求、步骤清单或会议纪要
              </label>
              <textarea
                autoFocus
                rows={6}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && draftText.trim() && !parsingDraft) {
                    e.preventDefault();
                    void handleGenerateGraphDraft();
                  }
                }}
                data-testid="draft-graph-textarea"
                placeholder={"例如：\n1. 产品先确认支付价格方案\n2. 价格方案确认后，后端提供下单和查询接口\n3. 接口就绪后前端完成支付弹窗联调\n4. 同步准备上线宣发文案"}
                className="w-full resize-none rounded-tag border border-rule bg-surface px-3 py-2 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
              />
            </div>

            <div className="rounded-tag border border-rule bg-paper px-3 py-2 text-caption text-ink-2">
              {tier1Ready && deviceSettings ? (
                <span>
                  内容将发送到你在本机设置中配置的模型服务（{deviceSettings.tier1Model}
                  ），生成虚线草图后由你逐项核对确认。
                </span>
              ) : (
                <span>
                  当前未配置外部模型，将用本机离线规则拆成草图并预览确认；需要更深语义理解时，可点左下角复制给你的私人
                  Agent。
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-caption font-medium text-ink-2">
                  默认轨道（可预览时逐项改）
                </label>
                <div className="grid grid-cols-2 gap-1 rounded-tag border border-rule bg-paper p-0.5 text-caption">
                  {(["engineering", "general"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTrack(t)}
                      className={`rounded-tag py-1 font-medium ${
                        track === t
                          ? "bg-surface text-ink ring-1 ring-rule"
                          : "text-ink-2 hover:text-ink"
                      }`}
                    >
                      {t === "engineering" ? "研发" : "非研发"}
                    </button>
                  ))}
                </div>
              </div>
              {activeGroups.length > 0 && (
                <div>
                  <label className="mb-1 block text-caption font-medium text-ink-2">
                    归属小组（可选）
                  </label>
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {activeGroups.map((g) => {
                      const checked = groupIds.includes(g.id);
                      const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                      return (
                        <button
                          key={g.id}
                          type="button"
                          aria-pressed={checked}
                          onClick={() =>
                            setGroupIds((prev) =>
                              prev.includes(g.id)
                                ? prev.filter((id) => id !== g.id)
                                : [...prev, g.id],
                            )
                          }
                          className={`inline-flex items-center gap-1 rounded-tag border px-2 py-0.5 text-caption font-medium ${
                            checked
                              ? "border-ink text-ink"
                              : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                          }`}
                        >
                          <GroupSwatch color={gt.spine} />
                          {g.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            <div>
              <label className="mb-1 block text-caption font-medium text-ink-2">
                {t("标题", "Title")}
              </label>
              <input
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && title.trim()) {
                    e.preventDefault();
                    void handleCreate();
                  }
                }}
                placeholder={t(
                  "例如：价格方案确认后，后端提供查询接口",
                  "e.g. Implement checkout webhook API after spec sign-off",
                )}
                className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
              />
            </div>

            <div>
              <label className="mb-1 block text-caption font-medium text-ink-2">
                {t("说明（输入 @ 指定成员，# 关联前置节点）", "Description (type @ for members, # for upstream nodes)")}
              </label>
              <MentionTextarea
                value={description}
                onChange={setDescription}
                members={snapshot.members}
                groups={snapshot.groups}
                nodes={snapshot.nodes}
                activeGroupId={primaryGroupId}
                onMentionMemberIds={(ids) =>
                  setMentionTargets((prev) => Array.from(new Set([...prev, ...ids])))
                }
                onReferenceNodeId={(nid) => {
                  setDismissedAutoDepIds((prev) => prev.filter((id) => id !== nid));
                  setManualDepIds((prev) => (prev.includes(nid) ? prev : [...prev, nid]));
                }}
                onSubmitShortcut={() => {
                  if (title.trim() && !creating) void handleCreate();
                }}
                rows={3}
                placeholder={t("补充目标、验收标准或交付要求", "Add goals, acceptance criteria, or deliverable details")}
                className="w-full resize-none rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
              />
            </div>

            {similarMatches.length > 0 && (
              <div className="rounded-tag border border-wait/40 bg-wait-soft/50 px-3 py-2 text-caption text-wait">
                <div className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  发现相似节点：{similarMatches[0]?.title}（相似度{" "}
                  {Math.round((similarMatches[0]?.score ?? 0) * 100)}%）
                </div>
                <div className="mt-1 text-ink-2">
                  避免重复建卡，可直接挂到已有节点下，或继续创建。
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-caption font-medium text-ink-2">
                  {t("类型", "Track")}
                </label>
                <div className="grid grid-cols-2 gap-1 rounded-tag border border-rule bg-paper p-0.5 text-caption">
                  {(["engineering", "general"] as const).map((tr) => (
                    <button
                      key={tr}
                      type="button"
                      onClick={() => setTrack(tr)}
                      className={`rounded-tag py-1 font-medium ${
                        track === tr
                          ? "bg-surface text-ink ring-1 ring-rule"
                          : "text-ink-2 hover:text-ink"
                      }`}
                    >
                      {tr === "engineering" ? t("研发", "Engineering") : t("非研发", "General")}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-caption font-medium text-ink-2">
                  {t("优先级", "Priority")}
                </label>
                <div className="grid grid-cols-4 gap-1 rounded-tag border border-rule bg-paper p-0.5 text-caption">
                  {(["P0", "P1", "P2", "P3"] as PriorityLevel[]).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPriority(p)}
                      className={`rounded-tag py-1 font-mono font-medium ${
                        priority === p
                          ? "bg-surface text-ink ring-1 ring-rule"
                          : "text-ink-2 hover:text-ink"
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-caption">
                <label className="font-medium text-ink-2">
                  前置节点（可选，支持先后顺序依赖）
                </label>
                {semanticLoading && <span className="text-ink-3">语义识别前置中…</span>}
              </div>
              <PredecessorPicker
                nodes={snapshot.nodes}
                groups={snapshot.groups}
                activeGroupId={primaryGroupId}
                selectedIds={effectiveDepIds}
                autoSelectedIds={autoDepIds}
                suggestions={suggestions}
                onAdd={(nid) => {
                  setDismissedAutoDepIds((prev) => prev.filter((id) => id !== nid));
                  setManualDepIds((prev) => (prev.includes(nid) ? prev : [...prev, nid]));
                }}
                onRemove={(nid) => {
                  setManualDepIds((prev) => prev.filter((id) => id !== nid));
                  setDismissedAutoDepIds((prev) =>
                    prev.includes(nid) ? prev : [...prev, nid],
                  );
                }}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-caption font-medium text-ink-2">
                  所属父节点（可选）
                </label>
                <select
                  value={parentId}
                  onChange={(e) => setParentId(e.target.value)}
                  className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none focus:border-ink"
                >
                  <option value="">作为主节点</option>
                  {snapshot.nodes
                    .filter((n) => !isSubNode(n))
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        挂在 {n.title} 下
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-caption font-medium text-ink-2">
                  负责人
                </label>
                <select
                  value={ownerId}
                  onChange={(e) => setOwnerId(e.target.value)}
                  className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none focus:border-ink"
                >
                  <option value="">暂不指定（由 Agent 研判）</option>
                  {snapshot.members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {activeGroups.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-caption">
                  <span className="font-medium text-ink-2">关联小组（可选）</span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
                    <input
                      type="checkbox"
                      checked={groupVis === "group_only"}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setGroupVis(checked ? "group_only" : "project");
                      }}
                      className="accent-ink"
                    />
                    仅小组成员和管理员可见
                  </label>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {activeGroups.map((g) => {
                    const checked = groupIds.includes(g.id);
                    const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        aria-pressed={checked}
                        onClick={() =>
                          setGroupIds((prev) =>
                            prev.includes(g.id)
                              ? prev.filter((id) => id !== g.id)
                              : [...prev, g.id],
                          )
                        }
                        className={`inline-flex items-center gap-1.5 rounded-tag border px-2 py-0.5 text-caption font-medium ${
                          checked
                            ? "border-ink text-ink"
                            : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                        }`}
                      >
                        <GroupSwatch color={gt.spine} />
                        {g.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
