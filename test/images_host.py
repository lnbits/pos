"""Use the native Assets service, substituting only the external HTTPS transport."""

import asyncio
from contextlib import asynccontextmanager
from io import BytesIO
import os
from pathlib import Path
from unittest.mock import patch

import httpx
from PIL import Image


class Photos:
    def __init__(self, **kwargs):
        assert kwargs["apply_callback_rules"] is False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    @asynccontextmanager
    async def stream(self, method, url, **kwargs):
        assert method == "GET" and url.startswith("https://photos.example.org/")
        out = BytesIO()
        Image.new("RGB", (256, 200), "#a72d64").save(out, "PNG")
        data = out.getvalue()
        if url.endswith("/broken"):
            data = data[:20]
        mime = "image/png"
        if url.endswith("/truncated"):
            out = BytesIO()
            Image.new("RGB", (256, 200), "#a72d64").save(out, "JPEG")
            data = out.getvalue()[:-100]
            mime = "image/jpeg"
        yield httpx.Response(200, content=data, headers={"Content-Type": mime})


async def check_images(api, call, base, token, terminal):
    path = "/api/v1/ext/pos/images/import"
    photo = {"url": "https://photos.example.org/coffee.png"}
    with patch("lnbits.core.wasm_ext.client.http.SafeHttpClient", Photos):
        async with httpx.AsyncClient(base_url=base, trust_env=False) as guest:
            assert (await guest.post(path, json=photo)).status_code in (401, 403)
        for url in [
            "https://unapproved.example.org/x",
            "https://photos.example.org/broken",
            "https://photos.example.org/truncated",
        ]:
            result = await api.post(path, json={"url": url})
            assert result.is_error or result.json()["ok"] is False
        image = await call("/images/import", photo)
        assert len(image["asset_id"]) == 32
        item = dict(terminal["products"][0], **image)
        saved = await call("/terminals", dict(terminal, products=[item]))
        assert saved["products"][0]["asset_id"] == image["asset_id"]
        blocked = await api.post("/api/v1/ext/pos/images/delete", json=image)
        assert blocked.raise_for_status().json()["ok"] is False
        browser = await asyncio.create_subprocess_exec(
            "node",
            str(Path(__file__).with_name("images-browser.mjs")),
            env=dict(
                os.environ,
                BASE_URL=base,
                ADMIN_TOKEN=token,
                CASHIER=terminal["cashier_link"],
            ),
        )
        assert await browser.wait() == 0
        await call("/terminals", dict(terminal, products=[dict(item, asset_id=None)]))
        assert (await call("/images/delete", image))["deleted"]
    print("Verified approved HTTPS, native Assets and desktop/mobile catalogs")
