import json

import pytest

from app.services import feeds

CSV = """SKU,Product Name,Price,Category,Stock,Description
 abc-1 ,  Blue   Widget ,"$1,299.50",Home & Garden,10,  nice   thing
ABC-2,Red Widget,12.5,Home & Garden,0,
abc-1,Duplicate,5,Home,1,
bad sku!,Bad,5,x,1,
ABC-3,X,10,x,1,
ABC-4,Negative,-5,x,1,
ABC-5,Junk Price,abc,x,1,
ABC-6,Bad Stock,5,x,-2,
ABC-7,Round Half,0.125,Books,3,
"""


def test_csv_normalization_and_row_level_errors():
    r = feeds.process_csv(CSV)
    assert r.total_rows == 9
    by = {i.sku: i for i in r.items}
    assert set(by) == {"ABC-1", "ABC-2", "ABC-7"}
    assert by["ABC-1"].price_cents == 129950
    assert by["ABC-1"].title == "Blue Widget"
    assert by["ABC-1"].category == "home-garden"
    assert by["ABC-1"].description == "nice thing"
    assert by["ABC-2"].price_cents == 1250
    assert by["ABC-7"].price_cents == 13  # 12.5 cents rounds half up
    bad_fields = {(e.row, e.field) for e in r.errors}
    assert (3, "sku") in bad_fields      # duplicate
    assert (4, "sku") in bad_fields      # invalid chars
    assert (5, "title") in bad_fields    # too short
    assert (6, "price") in bad_fields    # negative
    assert (7, "price") in bad_fields    # junk
    assert (8, "stock") in bad_fields
    assert r.valid_count == 3 and r.error_count == len(r.errors)


def test_output_is_deterministic_and_order_independent():
    # duplicates: first row wins, so order matters by design -> exclude the duplicate row here
    lines = [ln for ln in CSV.strip().splitlines() if not ln.startswith("abc-1,Duplicate")]
    shuffled = "\n".join([lines[0]] + list(reversed(lines[1:])))
    a, b = feeds.process_csv("\n".join(lines)), feeds.process_csv(shuffled)
    assert [i.model_dump() for i in a.items] == [i.model_dump() for i in b.items]
    assert feeds.process_csv(CSV) == feeds.process_csv(CSV)


def test_json_formats_and_aliases():
    data = [{"id": "J-1", "name": "Json Item", "unit_price": "$9.99", "qty": "4"}]
    for payload in (json.dumps(data), json.dumps({"items": data})):
        r = feeds.process_json(payload)
        assert r.valid_count == 1 and r.items[0].price_cents == 999 and r.items[0].stock == 4
        assert r.items[0].category == "uncategorized"


@pytest.mark.parametrize("text", ["", "not json", '"str"', "[1,2]", '{"x":1}'])
def test_invalid_json_feed_raises_value_error(text):
    with pytest.raises(ValueError):
        feeds.process_json(text)


def test_csv_missing_columns_and_delimiters():
    with pytest.raises(ValueError, match="missing required"):
        feeds.process_csv("sku,title\nA1,Thing\n")
    r = feeds.process_csv("sku;title;price\nAA1;Semi Item;3,50\n")  # european decimal comma is NOT accepted silently
    assert r.valid_count == 0 and r.errors[0].field == "price"
    ok = feeds.process_csv("sku;title;price\nAA1;Semi Item;3.50\n")
    assert ok.items[0].price_cents == 350


def test_price_change_warning_for_imports():
    r = feeds.process_csv("sku,title,price\nAA1,Item One,20.00\n", current_prices={"AA1": 1000})
    assert r.valid_count == 1 and any("more than 50%" in w for w in r.warnings)
    quiet = feeds.process_csv("sku,title,price\nAA1,Item One,10.50\n", current_prices={"AA1": 1000})
    assert quiet.warnings == []


@pytest.mark.parametrize("raw,cents", [("0", 0), ("1", 100), ("$1,000", 100000), ("19.999", 2000), (5, 500), (0.1, 10), ("0.005", 1)])
def test_parse_price_cents(raw, cents):
    assert feeds.parse_price_cents(raw) == cents


@pytest.mark.parametrize("raw", ["-1", "(5)", "1e3", "NaN", "", "12,5", "1,23,456", True, "9999999999"])
def test_parse_price_rejects(raw):
    with pytest.raises(ValueError):
        feeds.parse_price_cents(raw)


def test_row_cap_is_enforced():
    rows = "\n".join(f"S{i:05d},Item {i},1.00" for i in range(feeds.MAX_ROWS + 5))
    r = feeds.process_csv("sku,title,price\n" + rows)
    assert r.valid_count == feeds.MAX_ROWS
    assert any("exceeds" in e.message for e in r.errors)


def test_http_endpoint(client):
    ok = client.post("/v1/feeds/process", json={"format": "csv", "content": "sku,title,price\nHT-1,Http Item,2.00\n"})
    assert ok.status_code == 200 and ok.json()["items"][0]["price_cents"] == 200
    bad = client.post("/v1/feeds/process", json={"format": "csv", "content": "sku,title\nx,y\n"})
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "INVALID_FEED"
    assert client.post("/v1/feeds/process", json={"format": "xml", "content": "<a/>"}).status_code == 422
    assert client.post("/v1/feeds/process", json={"format": "csv", "content": ""}).status_code == 422
