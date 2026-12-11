from app.graph.order_details import find_order_details, order_request_text
from app.graph.state import ReplyState


def collect_order_details_node(state: ReplyState) -> dict:
    """The customer asks about their order: look for the order number and the email in the whole conversation.
    Something missing → ask for it in ONE message (no LLM). Both found → the agent goes on and checks the order."""
    details = find_order_details(state.get("messages") or [])
    update: dict = {
        "order_number": details.order_number,
        "customer_email": details.email,
        "order_details_missing": details.missing,
    }
    if details.missing:
        update["draft_answer"] = order_request_text(details)
        update["output_guard_passed"] = True  # our own fixed text, nothing to check
        update["confidence"] = 0.9
    return update
