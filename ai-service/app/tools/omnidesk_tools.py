from dataclasses import dataclass
import json
from langchain_core.tools import BaseTool, tool
from pydantic import BaseModel, Field

from app.tools.nest_client import NestClient


@dataclass(frozen=True)
class ToolRunContext:
    store_id: str
    ticket_id: str
    contact_id: str = ""
    playground: bool = False  # Playground test: write tools only pretend, and there may be no test customer


class GetOrderInput(BaseModel):
    order_number: str = Field(default="", description="Optional order number or ID, e.g. '1042'.")


class GetContactInput(BaseModel):
    pass


class AddLabelInput(BaseModel):
    label: str = Field(min_length=1, max_length=64, description="Label name to add to the ticket.")


class HandoffInput(BaseModel):
    reason: str = Field(min_length=1, max_length=300, description="Short reason for handing off to a human agent.")


NO_TEST_CUSTOMER = json.dumps({"note": "Playground: no test customer was chosen, so there is no real order or contact data."})


def build_omnidesk_tools(context: ToolRunContext, client: NestClient) -> list[BaseTool]:
    # store_id, ticket_id and contact_id come from context, never from LLM arguments.
    @tool("get_order_status", args_schema=GetOrderInput)
    def get_order_status(order_number: str = "") -> str:
        """Look up order details and fulfillment status for this customer."""
        if context.playground and not context.ticket_id:
            return NO_TEST_CUSTOMER
        data = client.get_order(context.store_id, context.ticket_id, context.contact_id, order_number)
        return json.dumps(data, ensure_ascii=False)

    @tool("get_contact_details", args_schema=GetContactInput)
    def get_contact_details() -> str:
        """Get the current customer's contact details for this ticket."""
        if context.playground and not context.ticket_id:
            return NO_TEST_CUSTOMER
        data = client.get_contact(context.store_id, context.ticket_id, context.contact_id)
        return json.dumps(data, ensure_ascii=False)

    @tool("add_ticket_label", args_schema=AddLabelInput)
    def add_ticket_label(label: str) -> str:
        """Add a descriptive label to the current ticket."""
        if context.playground:  # a test never changes a real ticket
            return json.dumps({"ok": True, "playground": True, "note": f"Test only: the label '{label}' would be added."})
        data = client.add_label(context.store_id, context.ticket_id, label)
        return json.dumps(data, ensure_ascii=False)

    @tool("handoff_to_human", args_schema=HandoffInput)
    def handoff_to_human(reason: str) -> str:
        """Hand the conversation over to a human support agent."""
        if context.playground:
            return json.dumps({"ok": True, "playground": True, "note": f"Test only: the chat would be handed to a person ({reason})."})
        data = client.handoff(context.store_id, context.ticket_id, reason)
        return json.dumps(data, ensure_ascii=False)

    return [get_order_status, get_contact_details, add_ticket_label, handoff_to_human]
