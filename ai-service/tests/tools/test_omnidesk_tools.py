import json
import httpx

from app.tools.nest_client import NestClient
from app.tools.omnidesk_tools import ToolRunContext, build_omnidesk_tools


def test_omnidesk_tools_take_ids_only_from_run_context():
    calls: list[tuple[str, str, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content.decode()) if request.content else dict(request.url.params)
        calls.append((request.method, request.url.path, payload))
        return httpx.Response(200, json={"ok": True, "path": request.url.path})

    client = NestClient(base_url="http://nest.internal", service_token="tok", transport=httpx.MockTransport(handler))
    ctx = ToolRunContext(store_id="store-9", ticket_id="ticket-9", contact_id="contact-9")
    tools = {t.name: t for t in build_omnidesk_tools(ctx, client)}

    for tool_obj in tools.values():
        fields = set(tool_obj.args_schema.model_fields.keys())
        assert not (fields & {"store_id", "ticket_id", "contact_id"})

    tools["get_order_status"].invoke({"order_number": "1042"})
    tools["get_contact_details"].invoke({})
    tools["add_ticket_label"].invoke({"label": "vip"})
    tools["handoff_to_human"].invoke({"reason": "Customer asked for manager"})

    assert [c[1] for c in calls] == [
        "/internal/ai/orders",
        "/internal/ai/contacts",
        "/internal/ai/labels",
        "/internal/ai/handoff",
    ]
    assert calls[0][2]["store_id"] == "store-9"
    assert calls[0][2]["ticket_id"] == "ticket-9"
    assert calls[0][2]["contact_id"] == "contact-9"
    assert calls[2][2] == {"store_id": "store-9", "ticket_id": "ticket-9", "label": "vip"}
