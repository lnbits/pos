"""Call compiled peers through the LNbits WASM host against disposable SQLite."""

import asyncio
import hashlib
import hmac
import json
import os
import sys
from pathlib import Path
from shutil import copyfile, copytree
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

ROOT = Path(
    os.environ.get("POS_ARTIFACT_ROOT", Path(__file__).resolve().parents[1])
).resolve()
PEERS = Path(os.environ.get("POS_PEERS_PATH", ROOT.parent)).resolve()
CORE = Path(os.environ["LNBITS_CORE_PATH"]).resolve()
TARGETS = ("stockmanager", "opentabs", "orderdesk")


async def check():
    from lnbits.core.crud.db_versions import get_db_version
    from lnbits.core.crud.extensions import (
        create_installed_extension,
        create_user_extension,
        get_user_extension,
        update_user_extension,
    )
    from lnbits.core.crud.users import create_account
    from lnbits.core.crud.wallets import create_wallet, get_wallet
    from lnbits.core.db import core_app_extra
    from lnbits.core.helpers import migrate_databases
    from lnbits.core.models.extensions import InstallableExtension, UserExtension
    from lnbits.core.services.payments import (
        create_invoice,
        pay_invoice,
        update_wallet_balance,
    )
    from lnbits.core.wasm_ext.storage import migrate_wasm_extension_database
    from lnbits.core.wasm_ext.api.host import ExtensionHostAPI
    from lnbits.core.wasm_ext.api.models import StorageGetRequest, StorageSetRequest
    from lnbits.core.wasm_ext.wasm.component import warm_wasm_extension
    from lnbits.core.wasm_ext.wasm.invoke import invoke_wasm_extension_export as invoke
    from lnbits.core.wasm_ext.wasm.loader import load_wasm_extension
    from lnbits.helpers import create_access_token, sha256s
    from lnbits.settings import settings
    from lnbits.wallets import FakeWallet, get_funding_source

    assert isinstance(get_funding_source(), FakeWallet)
    settings.auth_secret_key = uuid4().hex
    await migrate_databases()
    owner, other = await create_account(), await create_account()
    wallet = await create_wallet(user_id=owner.id)
    buyer = await create_wallet(user_id=other.id)
    await update_wallet_balance(buyer, 1000)
    for name in ("pos", *TARGETS):
        ext = load_wasm_extension(name)
        installed = InstallableExtension(
            id=name,
            name=ext.name,
            version=ext.version,
            active=True,
            permissions=ext.config.permissions,
        )
        await create_installed_extension(installed)
        await migrate_wasm_extension_database(installed)
        if name == "pos":
            # Upgrade a version-one database containing an existing private row.
            version = await get_db_version(name)
            assert version and version.version == 1
            storage = ExtensionHostAPI(name, installed.permissions, user_id=owner.id)
            source = {"id": "legacy_tip_source", "wallet": wallet.id}
            await storage.storage_set(
                StorageSetRequest(table="tip_sources", data=source)
            )
            migrations = installed.wasm_ext_dir / "storage/migrations"
            for migration in (ROOT / "storage/migrations").glob("*.json"):
                if not (migrations / migration.name).exists():
                    (migrations / migration.name).symlink_to(migration)
            await migrate_wasm_extension_database(installed, version)
            assert (await get_db_version(name)).version == 2
            old = await storage.storage_get(
                StorageGetRequest(table="tip_sources", id=source["id"])
            )
            assert json.loads(old.data_json) == source
            print("PASS: existing version-one POS row preserved after upgrade")
        core_app_extra.wasm_extension_registry.register(ext)
        await asyncio.to_thread(warm_wasm_extension, ext)
        for user in (owner, other):
            await create_user_extension(
                UserExtension(user=user.id, extension=name, active=True)
            )

    def account(user):
        return dict(
            user=user, access_token=create_access_token({"sub": "", "usr": user.id})
        )

    public = dict(context="event", owner_id=sha256s(owner.id))
    routes = {
        route.export: route
        for route in core_app_extra.wasm_extension_registry.get("pos").config.api_routes
    }
    for export in (
        "configure-atm",
        "atm-history",
        "inventories",
        "catalog",
        "apply-stock",
        "requests",
        "tabs",
        "approve-tab",
        "sale-receipt",
    ):
        assert routes[export].auth == "user", export

    async def pos(export, data=None, *, auth=None, ok=True):
        result = await invoke(
            "pos",
            export,
            data,
            trigger_type="http",
            **(account(owner) if auth is None else auth)
        )
        assert result["ok"] is ok, result.get("error")
        return result.get("data")

    async def peer(name, export, data, *, user=owner, status=200):
        result = await invoke(name, export, data, trigger_type="http", **account(user))
        assert result["status"] == status, result.get("body", {}).get("detail")
        return result["body"]

    async def denied(auth):
        try:
            await pos("inventories", auth=auth)
        except (ValueError, PermissionError):
            return
        raise AssertionError("Unauthorized Stock Manager call")

    inv = await peer(
        "stockmanager", "new-inventory", {"name": "Bar", "currency": "sat"}
    )
    item = await peer(
        "stockmanager",
        "add-item",
        {
            "inventory_id": inv["id"],
            "name": "Tea",
            "price": 100,
            "quantity_in_stock": 5,
            "tags": ["Hot", "Drink"],
        },
    )
    await denied(public)
    await denied({"user": owner})
    entry = await get_user_extension(owner.id, "stockmanager")
    entry.active = False
    await update_user_extension(entry)
    await denied(account(owner))
    entry.active = True
    await update_user_extension(entry)
    assert await pos("inventories", auth=account(other)) == []
    assert (await pos("inventories"))[0]["id"] == inv["id"]
    terminal = await pos(
        "save-terminal",
        {"name": "Bar", "currency": "sat", "wallet": wallet.id, "tabs_enabled": True},
    )
    terminal_id = terminal["id"]
    products = (await pos("catalog", {"id": terminal_id, "inventory": inv["id"]}))[
        "products"
    ]
    assert products[0]["categories"] == ["Hot", "Drink"], products[0]["categories"]
    await pos(
        "save-terminal",
        {
            **terminal,
            "products": products,
            "stock": {"inventory": inv["id"], "ids": [item["id"]]},
        },
    )
    cart = {
        "link": terminal["cashier_link"],
        "items": [{"product_id": item["id"], "quantity": 2}],
        "action_id": uuid4().hex,
        "method": "lightning",
    }
    sale = await pos("create-checkout", cart, auth=public)
    receipt = {"checkout_id": sale["id"]}
    await pos("apply-stock", receipt, ok=False)
    await peer("orderdesk", "import-pos", {**receipt, "paid": True}, status=400)
    await pay_invoice(wallet_id=buyer.id, payment_request=sale["payment_request"])
    assert (await pos("reconcile", receipt))["status"] == "paid"
    await pos("apply-stock", receipt, auth=account(other), ok=False)
    await asyncio.gather(pos("apply-stock", receipt), pos("apply-stock", receipt))
    items = await peer("stockmanager", "items", {"inventory_id": inv["id"]})
    assert items["data"][0]["quantity_in_stock"] == 3
    print(
        "PASS: Stock Manager catalog, account token, enablement, ownership and concurrent deduction retries"
    )

    await peer("orderdesk", "import-pos", receipt, user=other, status=400)
    imported = await peer("orderdesk", "import-pos", receipt)
    assert imported["paid"] and imported["amount_msat"] == 200000
    assert imported["id"] == (await peer("orderdesk", "import-pos", receipt))["id"]
    print(
        "PASS: Orderdesk rejects unpaid and foreign receipts and imports one paid order"
    )

    tab = await peer(
        "opentabs", "create-tab", {"wallet": wallet.id, "name": "Customer"}, status=201
    )
    assert (await pos("tabs"))[0]["id"] == tab["id"]
    request = await pos("request-tab", cart, auth=public)
    assert request == await pos("request-tab", cart, auth=public)
    charge = {**request, "tab": tab["id"]}
    await pos("approve-tab", charge, auth=account(other), ok=False)
    assert (await peer("opentabs", "get-tab", {"tabId": tab["id"]}))["balance"] == 0
    assert (await pos("approve-tab", charge))["posted"]
    await pos("approve-tab", charge, ok=False)
    assert (await peer("opentabs", "get-tab", {"tabId": tab["id"]}))["balance"] == 200
    print("PASS: OpenTabs owner approval, account isolation and single charge")

    grant = await get_user_extension(owner.id, "pos")
    grant.permissions = {
        "wallet.pay_invoice_background": [
            {
                "id": uuid4().hex,
                "wallet_id": wallet.id,
                "enabled": True,
                "max_amount": 100,
                "destination_policy": "external_allowed",
            }
        ]
    }
    await update_user_extension(grant)
    await pos(
        "configure-atm",
        {
            "id": terminal_id,
            "origin": "https://shop.example",
            "credential": "a" * 64,
            "limit_sat": 100,
            "interval": 60,
        },
    )
    challenge = await pos("atm-challenge", {"link": cart["link"]}, auth=public)
    nonce = challenge["nonce"]
    digest = hashlib.sha256((challenge["salt"] + ":" + "a" * 64).encode()).digest()
    message = json.dumps(
        ["pos:atm:issue:v1", cart["link"], 75, nonce], separators=(",", ":")
    )
    proof = hmac.new(digest, message.encode(), "sha256").hexdigest()
    issuance = {"link": cart["link"], "nonce": nonce, "proof": proof, "amount": 75}
    vouchers = await asyncio.gather(
        *(invoke("pos", "issue-atm", issuance, **public) for _ in range(2))
    )
    assert sum(v["ok"] for v in vouchers) == 1
    voucher = next(v["data"] for v in vouchers if v["ok"])
    offer = (await invoke("pos", "offer", {"id": voucher["id"]}, **public))["body"]
    assert offer["minWithdrawable"] == offer["maxWithdrawable"] == 75000
    invoice = await create_invoice(
        wallet_id=buyer.id, amount=75, memo="Test withdrawal"
    )
    redeem = {"id": voucher["id"], "k1": offer["k1"], "pr": invoice.bolt11}
    replies = await asyncio.gather(
        *(invoke("pos", "redeem", redeem, **public) for _ in range(2))
    )
    assert sorted(r["body"]["status"] for r in replies) == ["ERROR", "OK"], [
        r["body"].get("reason") for r in replies
    ]
    assert (await get_wallet(buyer.id)).balance_msat == 875000
    print(
        "PASS: concurrent issuance and LNURL redemption debit exactly once with FakeWallet"
    )


def main():
    with TemporaryDirectory(prefix="pos-peers-") as directory:
        os.chdir(directory)
        data = Path(directory)
        extensions = data / "wasm_extensions"
        extensions.mkdir()
        pos = extensions / "pos"
        migrations = pos / "storage/migrations"
        migrations.mkdir(parents=True)
        copytree(ROOT / "wasm", pos / "wasm")
        for file in (
            "config.json",
            "storage/schema.json",
            "storage/migrations/0001_initial.json",
        ):
            copyfile(ROOT / file, pos / file)

        for name in TARGETS:
            (extensions / name).symlink_to(PEERS / name, target_is_directory=True)
        os.environ.update(
            LNBITS_DATA_FOLDER=directory,
            LNBITS_DATABASE_URL="",
            LNBITS_WASM_EXTENSIONS_PATH=str(extensions),
            LNBITS_BACKEND_WALLET_CLASS="FakeWallet",
            LNBITS_ADMIN_UI="false",
            LNBITS_EXTENSIONS_DEFAULT_INSTALL="[]",
        )
        sys.path.insert(0, str(CORE))
        # Keep fiat annotations deterministic without consulting exchange APIs.
        with patch(
            "lnbits.core.services.payments.satoshis_amount_as_fiat", return_value=1
        ):
            asyncio.run(check())


if __name__ == "__main__":
    main()
