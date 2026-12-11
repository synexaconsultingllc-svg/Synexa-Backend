from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.vector import local_store as store_module

client = TestClient(app)
TOKEN = "test-knowledge-token"
HEADERS = {"x-service-token": TOKEN}


def _use_temp_store(tmp_path, monkeypatch):
    temp_store = store_module.LocalVectorStore(data_dir=tmp_path)
    monkeypatch.setattr(store_module, "local_store", temp_store)
    from app.api import knowledge as knowledge_api

    monkeypatch.setattr(knowledge_api, "local_store", temp_store)
    monkeypatch.setattr(
        knowledge_api,
        "query_knowledge",
        lambda store_id, question, top_k=4: store_module.search_knowledge(
            store_id=store_id, question=question, top_k=top_k, store=temp_store
        ),
    )
    monkeypatch.setattr(settings, "SERVICE_TOKEN", TOKEN)


def test_knowledge_requires_service_token(tmp_path, monkeypatch):
    _use_temp_store(tmp_path, monkeypatch)

    no_hdr = client.post(
        "/knowledge/index",
        json={"tenant_id": "store-1", "doc_id": "d1", "content": "Hello"},
    )
    assert no_hdr.status_code == 401

    bad_hdr = client.post(
        "/knowledge/search",
        headers={"x-service-token": "wrong-token"},
        json={"tenant_id": "store-1", "query": "Hello", "top_k": 3},
    )
    assert bad_hdr.status_code == 401

    bad_del = client.delete("/knowledge/d1", params={"tenant_id": "store-1"})
    assert bad_del.status_code == 401


def test_knowledge_index_search_and_delete(tmp_path, monkeypatch):
    _use_temp_store(tmp_path, monkeypatch)

    idx_resp = client.post(
        "/knowledge/index",
        headers=HEADERS,
        json={
            "tenant_id": "store-api",
            "doc_id": "doc-ship",
            "content": "Express delivery takes 2-4 business days.",
            "metadata": {"title": "Shipping Policy"},
        },
    )
    assert idx_resp.status_code == 200
    assert idx_resp.json()["chunks"] == 1

    search_resp = client.post(
        "/knowledge/search",
        headers=HEADERS,
        json={"tenant_id": "store-api", "query": "delivery days", "top_k": 3},
    )
    assert search_resp.status_code == 200
    results = search_resp.json()["results"]
    assert len(results) == 1
    assert results[0]["source_id"] == "doc-ship"

    del_resp = client.delete(
        "/knowledge/doc-ship",
        headers=HEADERS,
        params={"tenant_id": "store-api"},
    )
    assert del_resp.status_code == 200
    assert del_resp.json()["removed"] == 1


def test_delete_requires_tenant_id_and_is_store_isolated(tmp_path, monkeypatch):
    _use_temp_store(tmp_path, monkeypatch)

    client.post(
        "/knowledge/index",
        headers=HEADERS,
        json={"tenant_id": "store-a", "doc_id": "doc-shared-id", "content": "Store A warranty is 30 days."},
    )

    missing_tenant = client.delete("/knowledge/doc-shared-id", headers=HEADERS)
    assert missing_tenant.status_code == 422

    wrong_store_delete = client.delete(
        "/knowledge/doc-shared-id",
        headers=HEADERS,
        params={"tenant_id": "store-b"},
    )
    assert wrong_store_delete.status_code == 200
    assert wrong_store_delete.json()["removed"] == 0

    still_there = client.post(
        "/knowledge/search",
        headers=HEADERS,
        json={"tenant_id": "store-a", "query": "warranty", "top_k": 3},
    )
    assert len(still_there.json()["results"]) == 1
