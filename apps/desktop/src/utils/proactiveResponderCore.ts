import type {
  CoordinationTicket,
  NegotiationActionKind,
  StructuredContractSpec,
} from "../types";

export interface ParsedReadonlyAssessment {
  verdict: "aligned" | "conflict" | "impacted" | "needs_human" | "abstain";
  confidence: number;
  summary: string;
  negotiationAction?: NegotiationActionKind;
  hardConstraints?: string[];
  flexibilities?: string[];
  proposedContract?: StructuredContractSpec;
  acceptedContractHash?: string;
  suggestedSteeringBody?: string;
  localFilesInspected?: string[];
  evidence?: Array<{ sourceKind?: string; sourceId?: string; label?: string; quote: string }>;
}

/**
 * Safely extracts a structured assessment JSON object from CLI stdout (tolerating markdown
 * code fences, Claude `--output-format json` wrapper, or leading explanatory prose).
 */
export function parseReadonlyEvalJson(rawOutput: string): ParsedReadonlyAssessment | null {
  const trimmed = rawOutput.trim();
  if (!trimmed) return null;

  const candidates: string[] = [];
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch?.[1]) candidates.push(fenceMatch[1].trim());
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  candidates.push(trimmed);

  const validVerdicts = new Set(["aligned", "conflict", "impacted", "needs_human", "abstain"]);
  const validActions = new Set([
    "position",
    "accept_counter",
    "counter_propose",
    "split_scope",
    "deadlock_escalate",
  ]);

  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand) as Record<string, unknown>;
      // Handle `claude --output-format json` wrapper where actual text is in `result`
      if (typeof parsed.result === "string" && !parsed.verdict) {
        const nested = parseReadonlyEvalJson(parsed.result);
        if (nested) return nested;
      }
      const verdict = String(parsed.verdict ?? "").trim();
      const summary = String(parsed.summary ?? "").trim();
      if (!validVerdicts.has(verdict) || summary.length < 4) continue;

      const rawAction = String(parsed.negotiationAction ?? "").trim();
      const rawContract = parsed.proposedContract as Record<string, unknown> | undefined;
      const proposedContract: StructuredContractSpec | undefined =
        rawContract &&
        typeof rawContract.title === "string" &&
        Array.isArray(rawContract.items) &&
        rawContract.items.length > 0
          ? {
              title: rawContract.title.trim().slice(0, 140),
              items: rawContract.items.map((x) => String(x).trim()).filter(Boolean).slice(0, 12),
              ...(typeof rawContract.compatibilityNote === "string" &&
              rawContract.compatibilityNote.trim()
                ? { compatibilityNote: rawContract.compatibilityNote.trim().slice(0, 240) }
                : {}),
            }
          : undefined;

      const rawEvidence = Array.isArray(parsed.evidence)
        ? (parsed.evidence as Array<Record<string, unknown>>)
            .filter((e) => e && typeof e.quote === "string" && e.quote.trim())
            .slice(0, 5)
            .map((e) => ({
              sourceKind: typeof e.sourceKind === "string" ? e.sourceKind : "local_code",
              sourceId: typeof e.sourceId === "string" ? e.sourceId : "local_repo",
              ...(typeof e.label === "string" ? { label: e.label } : {}),
              quote: String(e.quote).trim().slice(0, 360),
            }))
        : undefined;

      return {
        verdict: verdict as ParsedReadonlyAssessment["verdict"],
        confidence: Math.max(0.5, Math.min(1, Number(parsed.confidence ?? 0.85) || 0.85)),
        summary: summary.slice(0, 600),
        ...(validActions.has(rawAction)
          ? { negotiationAction: rawAction as NegotiationActionKind }
          : {}),
        ...(Array.isArray(parsed.hardConstraints)
          ? { hardConstraints: parsed.hardConstraints.map(String).filter(Boolean).slice(0, 6) }
          : {}),
        ...(Array.isArray(parsed.flexibilities)
          ? { flexibilities: parsed.flexibilities.map(String).filter(Boolean).slice(0, 6) }
          : {}),
        ...(proposedContract ? { proposedContract } : {}),
        ...(typeof parsed.acceptedContractHash === "string" && parsed.acceptedContractHash.trim()
          ? { acceptedContractHash: parsed.acceptedContractHash.trim() }
          : {}),
        ...(typeof parsed.suggestedSteeringBody === "string" && parsed.suggestedSteeringBody.trim()
          ? { suggestedSteeringBody: parsed.suggestedSteeringBody.trim().slice(0, 800) }
          : {}),
        ...(Array.isArray(parsed.localFilesInspected)
          ? { localFilesInspected: parsed.localFilesInspected.map(String).filter(Boolean).slice(0, 10) }
          : {}),
        ...(rawEvidence && rawEvidence.length > 0 ? { evidence: rawEvidence } : {}),
      };
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function buildReadonlyTicketEvalPrompt(
  ticket: CoordinationTicket,
  memberSummary: string,
): string {
  const round = ticket.round ?? 1;
  const maxRounds = ticket.maxRounds ?? 2;
  const roundRule =
    round >= 3
      ? "这是第 3 轮最终表决轮：禁止提出新方案，仅允许返回 negotiationAction='accept_counter'(带 acceptedContractHash) 或 'deadlock_escalate'。"
      : round === 2
        ? "这是第 2 轮交叉协商轮：请审阅上轮各方硬约束与契约哈希，尽量提出兼容折中方案 (counter_propose) 或接受可行方案 (accept_counter)。"
        : "这是第 1 轮独立代码核查：请只读检查本仓库相关代码，识别是否存在真实接口/文件冲突或漂移。";

  return [
    "你是 Rossy 本地只读协同评估助手。严禁修改、创建或删除任何文件，严禁执行写命令。",
    `当前成员职责背景：${memberSummary || "项目研发成员"}`,
    `协同工单：${ticket.id}（场景：${ticket.scenario}，第 ${round}/${maxRounds} 轮）`,
    `触发事件：${ticket.triggerSummary}`,
    roundRule,
    ticket.roundBriefText ? `\n--- 上轮协商简报 ---\n${ticket.roundBriefText}` : "",
    ticket.chainDossierText ? `\n--- 任务链路简报 ---\n${ticket.chainDossierText.slice(0, 1600)}` : "",
    "\n请仅输出一段严格合法的 JSON 对象（不要包含额外废话），格式如下：",
    '{"verdict":"aligned|conflict|impacted|needs_human|abstain","confidence":0.88,"summary":"一句话结论","negotiationAction":"position|accept_counter|counter_propose|split_scope|deadlock_escalate","hardConstraints":["硬约束"],"flexibilities":["可妥协点"],"proposedContract":{"title":"契约名称","items":["字段或约束"],"compatibilityNote":"兼容说明"},"acceptedContractHash":"ctr_xxx","suggestedSteeringBody":"若需调整请写给本人的建议","localFilesInspected":["src/example.ts"],"evidence":[{"sourceKind":"local_code","sourceId":"src/example.ts","quote":"关键代码或契约片段"}]}',
  ]
    .filter(Boolean)
    .join("\n");
}
