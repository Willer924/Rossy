import { Sparkles, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { GROUP_COLOR_TOKENS } from "../tokens";
import type { EnrichedWorkNode, ProjectSnapshot } from "../types";
import { recommendMembersForNodeLocal } from "../utils/workflow";
import { Avatar, GroupSwatch } from "./Identity";

/**
 * Floating Assign Tray: appears smoothly at the bottom of the workflow canvas
 * ONLY while dragging a node card's assign grip, keeping the left sidebar uncluttered.
 * Isolated in its own component so it can be cleanly swapped or reverted anytime.
 */
export function FloatingAssignTray({
  snapshot,
  draggingNode,
  currentMemberId,
  onDropMember,
  onDropGroup,
  onDropTriage,
}: {
  snapshot: ProjectSnapshot;
  draggingNode: EnrichedWorkNode | null;
  currentMemberId: string;
  onDropMember: (memberId: string) => void;
  onDropGroup: (groupId: string) => void;
  onDropTriage: () => void;
}) {
  const [hoverTarget, setHoverTarget] = useState<string | null>(null);

  const recs = useMemo(() => {
    if (!draggingNode) return [];
    return recommendMembersForNodeLocal(snapshot, draggingNode);
  }, [snapshot, draggingNode]);

  const activeGroups = useMemo(
    () => snapshot.groups.filter((g) => !g.archivedAt),
    [snapshot.groups],
  );

  if (!draggingNode) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center px-4">
      <div className="pointer-events-auto w-full max-w-3xl rounded-modal border border-rule-strong bg-surface/95 p-3 shadow-modal backdrop-blur-sm">
        <div className="mb-2 flex items-center justify-between gap-2 text-caption">
          <span className="font-medium text-ink">
            拖放分配：{draggingNode.title}
          </span>
          <span className="text-ink-3">
            按职责与当前负载排序，松开即生效
          </span>
        </div>

        {/* Recommended Members */}
        <div className="flex flex-wrap gap-1.5">
          {recs.map((rec) => {
            const key = `member:${rec.memberId}`;
            const hovered = hoverTarget === key;
            const member = snapshot.members.find((m) => m.id === rec.memberId);
            if (!member) return null;
            return (
              <div
                key={rec.memberId}
                onDragOver={(e) => {
                  e.preventDefault();
                  setHoverTarget(key);
                }}
                onDragLeave={() => setHoverTarget(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setHoverTarget(null);
                  onDropMember(rec.memberId);
                }}
                className={`flex min-w-[138px] items-center gap-2 rounded-card border px-2.5 py-1.5 transition-colors ${
                  hovered
                    ? "border-ink bg-sunken"
                    : "border-rule bg-paper hover:border-rule-strong"
                }`}
              >
                <Avatar
                  memberId={member.id}
                  name={member.displayName}
                  isMe={member.id === currentMemberId}
                  size={22}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1 text-caption">
                    <span className="truncate font-medium text-ink">
                      {member.displayName}
                    </span>
                    <span className="shrink-0 font-mono text-ink-3">
                      {rec.score}%
                    </span>
                  </div>
                  <div className="flex items-center gap-1 truncate text-caption text-ink-3">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        rec.online ? "bg-done" : "bg-rule-strong"
                      }`}
                    />
                    <span className="truncate">
                      {rec.reasons[0] ?? (rec.agentName || "成员")}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Silent multi-agent triage dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setHoverTarget("triage");
            }}
            onDragLeave={() => setHoverTarget(null)}
            onDrop={(e) => {
              e.preventDefault();
              setHoverTarget(null);
              onDropTriage();
            }}
            className={`flex min-w-[138px] items-center gap-2 rounded-card border border-dashed px-2.5 py-1.5 transition-colors ${
              hoverTarget === "triage"
                ? "border-ink bg-sunken"
                : "border-rule-strong bg-paper"
            }`}
          >
            <Sparkles className="h-4 w-4 shrink-0 text-wait" />
            <div className="min-w-0">
              <div className="text-caption font-medium text-ink">交给 Agent 判断</div>
              <div className="text-caption text-ink-3">静默研判归属</div>
            </div>
          </div>
        </div>

        {/* Peer Groups drop row */}
        {activeGroups.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-rule pt-2 text-caption">
            <span className="inline-flex items-center gap-1 text-ink-3">
              <Users className="h-3.5 w-3.5" />
              加入小组
            </span>
            {activeGroups.map((g) => {
              const key = `group:${g.id}`;
              const hovered = hoverTarget === key;
              const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
              return (
                <div
                  key={g.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setHoverTarget(key);
                  }}
                  onDragLeave={() => setHoverTarget(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setHoverTarget(null);
                    onDropGroup(g.id);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-tag border px-2 py-0.5 font-medium transition-colors ${
                    hovered
                      ? "border-ink bg-sunken text-ink"
                      : "border-rule bg-paper text-ink-2"
                  }`}
                >
                  <GroupSwatch color={gt.spine} />
                  {g.name}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
