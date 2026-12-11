from langchain_core.messages import AIMessage, HumanMessage

from app.graph.build_graph import reply_graph
from app.graph.order_details import find_order_details, looks_like_order_status_question
from app.prompts.captain import ORDER_REQUEST_BOTH, ORDER_REQUEST_EMAIL, ORDER_REQUEST_NUMBER
from app.schemas.reply import Outcome
from app.vector.local_store import LocalVectorStore


def _state(message: str, history: list[dict] | None = None, review_on: bool = False) -> dict:
    history = history if history is not None else []
    return {
        "run_id": "run-order-1",
        "store": {"id": "store-1", "name": "ABC Fashion"},
        "assistant": {"name": "Captain", "instructions": "", "guidelines": [], "guardrails": [], "scenarios": [], "tools": [], "review_on": review_on},
        "ticket": {"id": "ticket-1", "channel": "email", "status": "open", "labels": []},
        "contact": {"name": "Sara"},
        "message": message,
        "history": [*history, {"from": "customer", "text": message}],
        "tool_calls_count": 0,
        "tools_used": [],
        "output_retries": 0,
        "input_tokens": 0,
        "output_tokens": 0,
    }


def _run(state: dict, tmp_path) -> dict:
    return reply_graph.invoke(state, config={"configurable": {"vector_store": LocalVectorStore(data_dir=tmp_path)}})


# ---------- finding the order number and the email ----------

def test_finds_both_in_the_current_message():
    found = find_order_details([HumanMessage(content="Where is my order #1042? My email is Sara@Example.com")])
    assert (found.order_number, found.email, found.missing) == ("1042", "sara@example.com", [])


def test_finds_them_in_the_earlier_conversation():
    messages = [
        HumanMessage(content="my email is sara@example.com"),
        AIMessage(content="Hello!"),
        HumanMessage(content="and my order number is 1042, where is it?"),
    ]
    assert find_order_details(messages).missing == []


def test_a_lone_number_counts_only_after_we_asked():
    plain = [HumanMessage(content="I paid 3500 for it")]
    assert find_order_details(plain).order_number == ""  # a price, not an order number

    answering = [HumanMessage(content="where is my order"), AIMessage(content=ORDER_REQUEST_BOTH), HumanMessage(content="1042 sara@example.com")]
    found = find_order_details(answering)
    assert (found.order_number, found.email) == ("1042", "sara@example.com")


def test_quantities_and_emails_are_not_order_numbers():
    assert find_order_details([HumanMessage(content="I want to order 200 hoodies")]).order_number == ""
    assert find_order_details([HumanMessage(content="write to ali1042@example.com")]).order_number == ""


def test_which_questions_are_order_status_questions():
    for text in ["Where is my order?", "where's my package", "Track my order please", "My order hasn't arrived", "Check order #1042 status", "mera order kahan hai", "order kab ayega"]:
        assert looks_like_order_status_question(text), text
    for text in ["How long does shipping take?", "What is your return policy?", "I want to order 200 hoodies", "Do you deliver to Lahore?"]:
        assert not looks_like_order_status_question(text), text


# ---------- the graph ----------

def test_nothing_known_asks_for_both_in_one_message(tmp_path):
    result = _run(_state("Where is my order?"), tmp_path)
    assert result["intent"] == "order_status"
    assert result["order_details_missing"] == ["order_number", "email"]
    assert result["outcome"] == Outcome.REPLIED.value
    assert result["final_text"] == ORDER_REQUEST_BOTH
    assert result["tools_used"] == []  # no tool and no LLM call


def test_only_the_missing_part_is_asked(tmp_path):
    no_email = _run(_state("Where is my order #1042?"), tmp_path)
    assert no_email["final_text"] == ORDER_REQUEST_EMAIL

    no_number = _run(_state("where is my order, my email is sara@example.com"), tmp_path)
    assert no_number["final_text"] == ORDER_REQUEST_NUMBER


def test_the_request_waits_for_review_when_review_mode_is_on(tmp_path):
    result = _run(_state("Where is my order?", review_on=True), tmp_path)
    assert result["outcome"] == Outcome.DRAFTED.value
    assert result["final_text"] == ORDER_REQUEST_BOTH


def test_the_answer_to_our_question_goes_on_without_asking_again(tmp_path):
    history = [
        {"from": "customer", "text": "Where is my order?"},
        {"from": "agent", "text": ORDER_REQUEST_BOTH},
    ]
    result = _run(_state("1042 sara@example.com", history), tmp_path)
    assert result["intent"] == "order_status"
    assert (result["order_number"], result["customer_email"], result["order_details_missing"]) == ("1042", "sara@example.com", [])
    assert result["final_text"] not in (ORDER_REQUEST_BOTH, ORDER_REQUEST_NUMBER, ORDER_REQUEST_EMAIL)


def test_details_given_earlier_in_the_chat_are_used(tmp_path):
    history = [{"from": "customer", "text": "hi, this is sara@example.com"}, {"from": "agent", "text": "Hello Sara!"}]
    result = _run(_state("where is my order #1042", history), tmp_path)
    assert result["order_details_missing"] == []
    assert result["final_text"] not in (ORDER_REQUEST_BOTH, ORDER_REQUEST_NUMBER, ORDER_REQUEST_EMAIL)


def test_a_shipping_question_is_not_an_order_status_question(tmp_path):
    result = _run(_state("How long does shipping take?"), tmp_path)
    assert result["intent"] != "order_status"
    assert "order_details_missing" not in result
