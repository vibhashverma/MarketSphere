from app.data.synthetic import generate
from app.services.recommend import Store


def small_store():
    products = [{"id": f"p{i}", "title": f"Item {i}", "category": "a" if i < 4 else "b", "seller_id": "s"} for i in range(1, 7)]
    events = [
        {"user_id": "u1", "product_id": "p1", "type": "purchase"},
        {"user_id": "u1", "product_id": "p2", "type": "view"},
        {"user_id": "u2", "product_id": "p1", "type": "view"},
        {"user_id": "u2", "product_id": "p2", "type": "purchase"},
        {"user_id": "u2", "product_id": "p3", "type": "purchase"},
        {"user_id": "u3", "product_id": "p5", "type": "purchase"},
        {"user_id": "u3", "product_id": "p6", "type": "view"},
    ]
    s = Store()
    s.load(products, events)
    return s


def test_personalised_recs_exclude_purchased_and_explain():
    s = small_store()
    r = s.recommend("u1", 5)
    ids = [i["product_id"] for i in r["items"]]
    assert "p1" not in ids  # already purchased
    assert "p3" in ids  # co-occurs with p1/p2 via u2
    top = next(i for i in r["items"] if i["product_id"] == "p3")
    assert top["strategy"] == "co_occurrence" and top["reason"].startswith("Because you")


def test_cold_start_falls_back_to_popular_with_explanation():
    s = small_store()
    r = s.recommend("brand-new", 3)
    assert r["strategy"] == "cold_start_popular"
    assert all("No history" in i["reason"] for i in r["items"])
    assert [i["product_id"] for i in r["items"]][:1] == ["p2"] or r["items"][0]["score"] >= r["items"][-1]["score"]
    cat = s.recommend("brand-new", 3, category="b")
    assert {i["category"] for i in cat["items"]} == {"b"}


def test_sparse_history_is_topped_up_not_empty():
    s = small_store()
    r = s.recommend("u3", 5)  # u3 only co-occurs with itself
    assert len(r["items"]) == 5
    assert r["strategy"] in {"history_fallback_popular", "co_occurrence_with_fallback"}
    assert not {"p5"} & {i["product_id"] for i in r["items"]}


def test_related_and_unknown_product():
    s = small_store()
    rel = s.related("p1", 3)
    assert rel[0]["product_id"] == "p2" and "together" in rel[0]["reason"]
    assert s.related("nope", 3) is None
    iso = s.related("p4", 3)  # never co-occurs -> category fallback
    assert iso and iso[0]["strategy"] == "category_popular_fallback"


def test_determinism_on_synthetic_dataset():
    products, events = generate(seed=7)
    a, b = Store(), Store()
    a.load(products, events)
    b.load(products, events)
    assert a.recommend("u005", 10) == b.recommend("u005", 10)
    assert generate(seed=7) == generate(seed=7)
    assert generate(seed=7) != generate(seed=8)


def test_incremental_ingest_changes_results():
    s = small_store()
    before = s.recommend("fresh", 2)["strategy"]
    assert before == "cold_start_popular"
    s.ingest([{"user_id": "fresh", "product_id": "p5", "type": "purchase"}])
    after = s.recommend("fresh", 2)
    assert after["strategy"] != "cold_start_popular"
    assert s.ingest([{"user_id": "fresh", "product_id": "unknown", "type": "view"}]) == 0


def test_http_endpoints(client):
    r = client.get("/v1/recommendations/u001?limit=5")
    assert r.status_code == 200 and len(r.json()["items"]) == 5
    cold = client.get("/v1/recommendations/never-seen?limit=3").json()
    assert cold["strategy"] == "cold_start_popular" and len(cold["items"]) == 3
    assert client.get("/v1/popular?limit=4&category=books").json()["items"][0]["category"] == "books"
    assert client.get("/v1/products/p001/related").status_code == 200
    assert client.get("/v1/products/zzz/related").status_code == 404
    assert client.get("/v1/categories/books/discover").status_code == 200
    assert client.get("/v1/categories/nope/discover").status_code == 404


def test_http_validation_and_safe_errors(client):
    assert client.get("/v1/recommendations/u001?limit=0").status_code == 422
    assert client.get("/v1/recommendations/u001?limit=999").status_code == 422
    assert client.get("/v1/recommendations/bad%20id%21").status_code == 422
    assert client.get("/v1/popular?category=DROP TABLE").status_code == 422
    bad = client.post("/v1/events", json={"events": [{"user_id": "u", "product_id": "p001", "type": "hack"}]})
    assert bad.status_code == 422 and "traceback" not in bad.text.lower()
    assert client.post("/v1/events", json={"events": []}).status_code == 422
    ok = client.post("/v1/events", json={"events": [{"user_id": "newbie", "product_id": "p001", "type": "purchase"}]})
    assert ok.status_code == 202 and ok.json()["accepted"] == 1
    assert client.get("/v1/recommendations/newbie").json()["strategy"] != "cold_start_popular"


def test_internal_key_required_when_configured(client, monkeypatch):
    monkeypatch.setenv("INTERNAL_API_KEY", "abc")
    assert client.get("/v1/popular").status_code == 401
    assert client.get("/v1/popular", headers={"X-Internal-Key": "abc"}).status_code == 200
    assert client.get("/readyz").status_code == 200
