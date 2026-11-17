import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import pytest


@pytest.fixture()
def env(tmp_path, monkeypatch):
    """Fresh data dir + mock extractor for every test."""
    monkeypatch.setenv("FOREST_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("FOREST_EXTRACTOR", "mock")
    monkeypatch.delenv("APP_PASSWORD", raising=False)
    import importlib

    from app import config

    importlib.reload(config)
    from app import extraction

    extraction.set_extractor(None)
    from app.db import connect, init_db

    init_db()
    conn = connect()
    yield conn
    conn.close()


@pytest.fixture()
def client(env):
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as c:
        yield c


def make_image(color=(200, 30, 30), size=(400, 600), text=None):
    import io

    from PIL import Image, ImageDraw

    img = Image.new("RGB", size, color)
    if text:
        ImageDraw.Draw(img).text((10, 10), text, fill="white")
    buf = io.BytesIO()
    img.save(buf, format="JPEG")
    return buf.getvalue()
