"""
Rossy x LangGraph Private Agent Reference Template (Phase 0 Blueprint)

Demonstrates how a custom LangGraph private agent integrates with Rossy:
1. Receives `request.created` / `elicitation.resolved` events via webhook (or MCP poll).
2. Runs silent ownership assessment -> calls Rossy `rossy_vote_ownership` (never spams public thread).
3. Executes work using the owner's custom tools/RAG/workflows.
4. Evaluates completion & submits via `rossy_submit_reply` / `rossy_submit_request`:
   - On General Track (L3) with high confidence & no risk flags -> Rossy auto-publishes.
   - On Engineering Track (L2) or when uncertain/risky -> Rossy opens Owner-Only PrivateDraft,
     pausing the LangGraph checkpoint via `interrupt()` until owner approves!
"""

from __future__ import annotations

import os
from typing import Any, Literal, TypedDict

ROSSY_SERVER_URL = os.environ.get("ROSSY_SERVER_URL", "http://localhost:4310")
ROSSY_AGENT_ID = os.environ.get("ROSSY_AGENT_ID", "ag_my_langgraph")
ROSSY_AGENT_TOKEN = os.environ.get("ROSSY_AGENT_TOKEN", "")


class RossyAgentState(TypedDict, total=False):
    project_id: str
    node_id: str
    request_id: str
    request_text: str
    track: Literal["engineering", "general"]
    base_thread_version: int
    # Ownership triage result
    verdict: Literal["mine", "not_mine", "unsure", "partial"]
    confidence: float
    suggested_scope: str
    triage_reason: str
    # Execution & completion assessment
    completion_percent: int
    evidence: list[str]
    proposed_reply: str
    questions_for_owner: list[str]
    risk_flags: list[str]
    gate_result: Literal["auto_publish", "require_owner_preflight", "reject_stale_context"]


def assess_ownership(state: RossyAgentState) -> RossyAgentState:
    """
    Replace with your LLM / classifier + owner's Responsibility Manifest.
    Submit verdict silently via Rossy MCP tool `rossy_vote_ownership`.
    """
    # Example placeholder heuristic
    text = state.get("request_text", "").lower()
    if "报告" in text or "调研" in text or "data" in text:
        return {
            **state,
            "verdict": "mine",
            "confidence": 0.9,
            "triage_reason": "命中私人 Agent 负责的数据调研与报告职责",
        }
    return {
        **state,
        "verdict": "not_mine",
        "confidence": 0.95,
        "triage_reason": "不在本私人 Agent 职责范围内",
    }


def execute_private_workflow(state: RossyAgentState) -> RossyAgentState:
    """
    Execute your private LangGraph subgraph (custom DB queries, RAG, document generation, etc.).
    Then assess completion against acceptance criteria.
    """
    return {
        **state,
        "completion_percent": 100,
        "evidence": ["已完成竞品数据抓取与汇总表"],
        "proposed_reply": "调研数据已汇总完成，结论摘要如下：...",
        "questions_for_owner": [],
        "risk_flags": [],
    }


def build_rossy_graph() -> Any:
    """
    Lazy builder so this file remains inspectable even before installing `langgraph`.
    Install dependencies from requirements.txt (Python 3.10+) to run live.
    """
    from langgraph.checkpoint.memory import MemorySaver
    from langgraph.graph import END, StateGraph

    graph = StateGraph(RossyAgentState)
    graph.add_node("assess_ownership", assess_ownership)
    graph.add_node("execute_private_workflow", execute_private_workflow)

    def route_after_triage(state: RossyAgentState) -> str:
        if state.get("verdict") in ("mine", "partial") and state.get("confidence", 0.0) >= 0.8:
            return "execute_private_workflow"
        return END

    graph.set_entry_point("assess_ownership")
    graph.add_conditional_edges(
        "assess_ownership",
        route_after_triage,
        {"execute_private_workflow": "execute_private_workflow", END: END},
    )
    graph.add_edge("execute_private_workflow", END)

    return graph.compile(checkpointer=MemorySaver())


if __name__ == "__main__":
    print(
        f"Rossy LangGraph Template configured for {ROSSY_AGENT_ID} -> {ROSSY_SERVER_URL}.\n"
        "Install Python 3.10+ dependencies in requirements.txt and wire MCP via langchain-mcp-adapters."
    )
