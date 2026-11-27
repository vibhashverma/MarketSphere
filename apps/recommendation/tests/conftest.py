import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.data.synthetic import generate
from app.services.recommend import store


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.delenv("INTERNAL_API_KEY", raising=False)
    products, events = generate(seed=42)
    store.load(products, events)  # reset to the deterministic synthetic dataset for every test
    return TestClient(app, raise_server_exceptions=False)
