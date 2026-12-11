import re
from typing import Optional

from app.graph.state import ReplyState, RouteTarget

_HANDOFF_INTENTS = frozenset({"human_handoff", "sensitive_topic"})


def _find_matching_scenario(text: str, scenarios: list[dict]) -> Optional[dict]:
    words = set(re.findall(r"[a-z0-9]{3,}", text.lower()))
    if not words:
        return None

    for scenario in scenarios:
        haystack = f"{scenario.get('title', '')} {scenario.get('description', '')}".lower()
        scenario_words = set(re.findall(r"[a-z0-9]{3,}", haystack))
        if len(words & scenario_words) >= 1 and scenario.get("instruction"):
            return scenario
    return None


def route_node(state: ReplyState) -> dict:
    intent = state.get("intent", "")
    sentiment = state.get("sentiment", "neutral")
    if intent in _HANDOFF_INTENTS or sentiment == "very_negative":
        return {"route_target": RouteTarget.HANDED_OFF.value}

    scenarios = (state.get("assistant") or {}).get("scenarios") or []
    matched = _find_matching_scenario(state.get("masked_message", ""), scenarios)
    if intent == "order_status":
        # First the order number and the email; a matching scenario is used after that
        return {"route_target": RouteTarget.ORDER_DETAILS.value, "matched_scenario": matched}
    if matched:
        return {"route_target": RouteTarget.SCENARIO.value, "matched_scenario": matched}

    return {"route_target": RouteTarget.RETRIEVE.value}
