import { ArrowUpRight, CircleCheck, CircleDashed, Clock3, History, MailCheck } from "lucide-react";
import { useI18n } from "../../i18n";
import type { ProjectSnapshot } from "../../types";
import type { Delivery, ReceiptState } from "../../utils/overview";
import { DyadBadge } from "../DyadBadge";

export type Panel = "handoff" | "versions" | "acceptance" | "review";
export type Focus = { kind: Panel | "node"; id: string };
export interface OverviewContext {
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  onInspectNode: (id: string) => void;
  onRefresh: () => void;
  onToast: (message: string) => void;
}

export const panelTitles = {
  handoff: ["成果交接", "Handoffs"],
  versions: ["版本追踪", "Version tracking"],
  acceptance: ["成果验收", "Acceptance"],
  review: ["方案评审", "Proposal review"],
  node: ["节点概览", "Node overview"],
} as const;

export function person(snapshot: ProjectSnapshot, id: string) {
  return snapshot.members.find(m => m.id === id)?.displayName ?? id;
}

export function Person({ snapshot, id, compact = false }: {
  snapshot: ProjectSnapshot;
  id: string;
  compact?: boolean;
}) {
  const name = person(snapshot, id);
  const agents = snapshot.agents.filter(a => a.ownerMemberId === id && !a.revokedAt &&
    (!a.allowedProjectIds.length || a.allowedProjectIds.includes(snapshot.project.id)));
  const agent = agents.find(a => a.presence === "online") ?? agents[0];
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <DyadBadge memberId={id} memberName={name} agent={agent} size={compact ? "sm" : "md"} />
      <span className="min-w-0 truncate text-caption font-medium">{name}</span>
    </span>
  );
}

export const receiptTone: Record<ReceiptState, string> = {
  current: "text-done", older: "text-wait", queued: "text-wait", signed: "text-id-purple",
  pending: "text-accent", dismissed: "text-ink-3", unknown: "text-ink-2",
};

export function receiptText(item: Delivery, t: ReturnType<typeof useI18n>["t"]) {
  switch (item.status) {
    case "current": return t(`Agent 已读取 v${item.agentVersion}`, `Agent read v${item.agentVersion}`);
    case "older": return t(`Agent 仅读取 v${item.agentVersion}`, `Agent last read v${item.agentVersion}`);
    case "signed": return t(`本人已签收 v${item.signedVersion}`, `Signed v${item.signedVersion}`);
    case "queued": return t("已授权，等待回执", "Approved, awaiting receipt");
    case "pending": return t("待授权", "Awaiting consent");
    case "dismissed": return t("已忽略", "Dismissed");
    case "unknown": return t("暂无回执", "No receipt");
  }
}

export function Receipt({ item }: { item: Delivery }) {
  const { t } = useI18n();
  const Icon = item.status === "current" ? CircleCheck : item.status === "signed" ? MailCheck :
    item.status === "older" ? History : item.status === "unknown" ? CircleDashed : Clock3;
  return <span className={`inline-flex items-center gap-1 text-caption font-medium ${receiptTone[item.status]}`}>
    <Icon size={14} className="shrink-0" />{receiptText(item, t)}
  </span>;
}

export function InspectLink({ ctx, nodeId }: { ctx: OverviewContext; nodeId: string }) {
  const { t } = useI18n();
  const node = ctx.snapshot.nodes.find(n => n.id === nodeId);
  if (!node) return null;
  return <button type="button" className="ov-inspect" onClick={() => ctx.onInspectNode(node.id)}>
    <span className="truncate">{node.title}</span><ArrowUpRight size={14} />
    <span className="sr-only">{t("打开节点详情", "Open node details")}</span>
  </button>;
}
