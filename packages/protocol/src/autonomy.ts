import type {
  AgentIdentity,
  AutonomyLevel,
  Member,
  ProjectTrack,
  RiskFlag,
  WorkNode,
} from "./types.ts";

const AUTONOMY_RANK: Record<AutonomyLevel, number> = {
  L1_STRICT_DRAFT: 1,
  L2_SEMI_AUTO: 2,
  L3_AUTONOMOUS: 3,
};

export function defaultAutonomyForTrack(track: ProjectTrack): AutonomyLevel {
  return track === "general" ? "L3_AUTONOMOUS" : "L2_SEMI_AUTO";
}

function minAutonomy(a: AutonomyLevel, b: AutonomyLevel): AutonomyLevel {
  return AUTONOMY_RANK[a] <= AUTONOMY_RANK[b] ? a : b;
}

export function resolveEffectiveAutonomy(
  node: Pick<WorkNode, "track" | "autonomyOverride">,
  member: Pick<Member, "defaultAutonomy">,
  agent: Pick<AgentIdentity, "autonomyCap">,
): AutonomyLevel {
  const base = node.autonomyOverride ?? defaultAutonomyForTrack(node.track);
  // Node explicit override allows elevating general/dev nodes if agent cap allows;
  // otherwise respect both track default and member/agent safety ceilings.
  const memberBound = node.autonomyOverride
    ? base
    : minAutonomy(base, member.defaultAutonomy);
  return minAutonomy(memberBound, agent.autonomyCap);
}

export interface ActionGateInput {
  node: Pick<WorkNode, "track" | "autonomyOverride" | "threadVersion">;
  member: Pick<Member, "defaultAutonomy">;
  agent: Pick<AgentIdentity, "autonomyCap">;
  actionType: "progress_signal" | "reply" | "request" | "reply_and_request";
  marksNodeComplete?: boolean;
  confidence: number;
  questionsForOwner: string[];
  riskFlags: RiskFlag[];
  baseThreadVersion: number;
  chainDepth: number;
  maxAutoHops?: number;
}

export interface ActionGateDecision {
  effectiveAutonomy: AutonomyLevel;
  outcome: "auto_publish" | "require_owner_preflight" | "reject_stale_context";
  reasons: string[];
}

/**
 * Dual-Track Autonomy Gatekeeper + Loop Guard + Stale Context Protection.
 *
 * - Non-dev (`general`) nodes default to L3_AUTONOMOUS: high-confidence, low-risk
 *   replies and downstream requests publish directly without nagging humans.
 * - Engineering (`engineering`) nodes default to L2_SEMI_AUTO: progress heartbeats
 *   publish automatically, while final replies and cross-member requests pass through
 *   the owner's Private Pre-Flight confirmation first.
 * - Any risk flag, owner question, low confidence, or agent-to-agent loop overflow
 *   always escalates to Private Pre-Flight regardless of track.
 */
export function evaluateActionGate(input: ActionGateInput): ActionGateDecision {
  const {
    node,
    member,
    agent,
    actionType,
    marksNodeComplete = false,
    confidence,
    questionsForOwner,
    riskFlags,
    baseThreadVersion,
    chainDepth,
    maxAutoHops = 2,
  } = input;

  const effectiveAutonomy = resolveEffectiveAutonomy(node, member, agent);

  // Guard 0 (S11): non-finite numeric inputs must never silently bypass gates
  // (`NaN < x` is always false). Treat a non-finite base version as stale context.
  // Guard 1: Stale thread context check (someone posted new comments while Agent was drafting).
  if (!Number.isFinite(baseThreadVersion) || baseThreadVersion < node.threadVersion) {
    return {
      effectiveAutonomy,
      outcome: "reject_stale_context",
      reasons: [
        `线程已有新评论更新（草稿基于版本 v${baseThreadVersion}，当前最新为 v${node.threadVersion}），请先读取增量评论再提交`,
      ],
    };
  }

  const escalationReasons: string[] = [];

  // Guard 1b (S11): a non-finite confidence (NaN / Infinity) always escalates to the owner.
  if (!Number.isFinite(confidence)) {
    escalationReasons.push("置信度不是有效数值，需由本人确认");
  }
  // Guard 1c (S11): a non-finite chainDepth must not bypass the loop guard.
  if (!Number.isFinite(chainDepth) && actionType !== "progress_signal") {
    escalationReasons.push("自动接力深度不是有效数值，需人类确认");
  }

  // Guard 2: Loop Guard — stop unbounded Agent -> Agent cascades.
  if (chainDepth >= maxAutoHops && actionType !== "progress_signal") {
    escalationReasons.push(
      `触发防死循环熔断（当前自动接力深度 ${chainDepth} >= 上限 ${maxAutoHops}），需人类确认`,
    );
  }

  // Guard 3: Explicit questions for owner.
  if (questionsForOwner.length > 0) {
    escalationReasons.push(`Agent 有 ${questionsForOwner.length} 个问题需先向本人确认`);
  }

  // Guard 4: Risk red lines (even in L3_AUTONOMOUS).
  if (riskFlags.length > 0) {
    escalationReasons.push(`命中高风险红线标签：${riskFlags.join(", ")}`);
  }

  if (escalationReasons.length > 0) {
    return {
      effectiveAutonomy,
      outcome: "require_owner_preflight",
      reasons: escalationReasons,
    };
  }

  // Pure progress telemetry can auto-publish in L2 and L3.
  if (actionType === "progress_signal") {
    if (effectiveAutonomy === "L1_STRICT_DRAFT") {
      return {
        effectiveAutonomy,
        outcome: "require_owner_preflight",
        reasons: ["当前节点/成员设置为 L1 严格草稿模式"],
      };
    }
    return {
      effectiveAutonomy,
      outcome: "auto_publish",
      reasons: ["进度心跳属于低风险遥测信号，允许静默自动同步"],
    };
  }

  // L1 always requires owner sign-off.
  if (effectiveAutonomy === "L1_STRICT_DRAFT") {
    return {
      effectiveAutonomy,
      outcome: "require_owner_preflight",
      reasons: ["当前处于 L1 严格草稿模式，公开 Reply 与下游 Request 必须先经本人确认"],
    };
  }

  // L2 (Engineering default): allow low-stakes interim replies if confidence >= 0.90,
  // but require owner pre-flight for node completion sign-off or spawning new requests to teammates.
  if (effectiveAutonomy === "L2_SEMI_AUTO") {
    if (actionType === "request" || actionType === "reply_and_request") {
      return {
        effectiveAutonomy,
        outcome: "require_owner_preflight",
        reasons: ["L2 半自动模式下，向同事发起新的 Request 需先由本人确认"],
      };
    }
    if (marksNodeComplete) {
      return {
        effectiveAutonomy,
        outcome: "require_owner_preflight",
        reasons: ["L2 半自动模式下，标记节点完工的最终 Reply 需先由本人确认"],
      };
    }
    if (confidence < 0.9) {
      return {
        effectiveAutonomy,
        outcome: "require_owner_preflight",
        reasons: [`L2 半自动模式下回复置信度（${Math.round(confidence * 100)}%）低于 90%，转私密预检`],
      };
    }
    return {
      effectiveAutonomy,
      outcome: "auto_publish",
      reasons: ["L2 半自动模式下的高置信过程性 Reply，允许自动发布"],
    };
  }

  // L3_AUTONOMOUS (Non-dev / General Track default): minimize human interruption!
  const requiredConfidence =
    actionType === "request" || actionType === "reply_and_request" ? 0.85 : 0.8;

  if (confidence < requiredConfidence) {
    return {
      effectiveAutonomy,
      outcome: "require_owner_preflight",
      reasons: [
        `置信度（${Math.round(confidence * 100)}%）低于 L3 自动发布阈值（${Math.round(requiredConfidence * 100)}%），先由本人确认`,
      ],
    };
  }

  return {
    effectiveAutonomy,
    outcome: "auto_publish",
    reasons: ["L3 高自主模式下满足高置信且无风险红线，直接自动发布并推进流程"],
  };
}
