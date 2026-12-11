"""Finds the order number and the email in what the customer wrote: this message and the earlier conversation."""
import re
from dataclasses import dataclass

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage

from app.prompts.captain import ORDER_REQUEST_BOTH, ORDER_REQUEST_EMAIL, ORDER_REQUEST_MESSAGES, ORDER_REQUEST_NUMBER

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")

# "order #1042", "order no. 1042", "order number is 1042", "#1042" (3+ digits, there is a label)  or  "order 1042" (4+ digits:
# "order 200 hoodies" is a quantity, not an order number)
_ORDER_NUMBER_RE = re.compile(
    r"(?:order\s*(?:no\.?|number|num|id|#)|#)\s*(?:is|:|=)?\s*#?\s*(\d{3,10})|\border\s+(?:is\s+)?#?(\d{4,10})\b",
    re.IGNORECASE,
)
# A bare number ("1042"): only trusted when we have just asked for the order number
_BARE_NUMBER_RE = re.compile(r"(?<![\w.])(\d{3,10})(?![\w.])")

_THING = r"(?:order|orders|parcel|package|shipment|delivery)"
# Questions about the status of THEIR order (English + Roman Urdu). "How long does shipping take?" is NOT one.
_ORDER_STATUS_RE = re.compile(
    "|".join(
        [
            rf"where(?:'s|\s+is|\s+are)?\s+(?:is\s+)?(?:my|the)\s+{_THING}",
            rf"(?:status|tracking|track|update)\s+(?:of|on|for)?\s*(?:my|the)?\s*{_THING}",
            rf"{_THING}\s*(?:status|tracking)",
            rf"(?:my|the)\s+{_THING}\s+(?:has\s*n[o']?t|hasn'?t|is\s+(?:late|delayed|lost|missing)|still|not|never|didn'?t|arrived|shipped|delivered)",
            rf"(?:has|have)\s+my\s+{_THING}\s+(?:been\s+)?(?:shipped|dispatched|arrived|delivered)",
            rf"when\s+(?:will|does|is)\s+my\s+{_THING}",
            rf"{_THING}\s*(?:#|no\.?|number|num|id)\s*:?\s*#?\s*\d{{3,10}}",
            r"#\d{3,10}",
            r"mera\s+(?:order|parcel|package)",
            rf"{_THING}\s+(?:kahan|kab|ka\s+status)",
        ]
    ),
    re.IGNORECASE,
)


@dataclass(frozen=True)
class OrderDetails:
    order_number: str = ""
    email: str = ""

    @property
    def missing(self) -> list[str]:
        return [name for name, value in (("order_number", self.order_number), ("email", self.email)) if not value]


def looks_like_order_status_question(text: str) -> bool:
    return bool(_ORDER_STATUS_RE.search(text or ""))


def we_asked_for_order_details(messages: list[BaseMessage]) -> bool:
    """True when the last thing we said was our request for the order number / email (so the next message answers it)."""
    for message in reversed(messages):
        if isinstance(message, AIMessage):
            return any(request in str(message.content) for request in ORDER_REQUEST_MESSAGES)
    return False


def find_order_details(messages: list[BaseMessage]) -> OrderDetails:
    """Looks through everything the customer wrote, newest message first."""
    customer_texts = [str(m.content) for m in reversed(messages) if isinstance(m, HumanMessage)]

    email = ""
    for text in customer_texts:
        found = _EMAIL_RE.search(text)
        if found:
            email = found.group(0).lower()
            break

    order_number = ""
    for text in customer_texts:
        found = _ORDER_NUMBER_RE.search(_EMAIL_RE.sub(" ", text))
        if found:
            order_number = found.group(1) or found.group(2)
            break

    # They are answering our question: a lone number in their latest message is the order number
    if not order_number and customer_texts and we_asked_for_order_details(messages):
        found = _BARE_NUMBER_RE.search(_EMAIL_RE.sub(" ", customer_texts[0]))
        if found:
            order_number = found.group(1)

    return OrderDetails(order_number=order_number, email=email)


def order_request_text(details: OrderDetails) -> str:
    """ONE message that asks for whatever is still missing"""
    if details.order_number:
        return ORDER_REQUEST_EMAIL
    if details.email:
        return ORDER_REQUEST_NUMBER
    return ORDER_REQUEST_BOTH
