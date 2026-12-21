"""Exercise the compiled extension's owner-only cash route and the real fiat ledger."""

import asyncio
import os
from pathlib import Path
import secrets
from unittest.mock import patch

import httpx

API = "/api/v1/ext/pos"
CASH = API + "/sales/cash"


async def _cash_rate(currency):
    return 1000.0, 100000.0


@patch("lnbits.core.wasm_ext.api.utils.get_fiat_rate_and_price_satoshis", _cash_rate)
@patch("lnbits.utils.exchange_rates.get_fiat_rate_satoshis", return_value=1000)
async def check_cash(api, call, base, token, wallet, fiat_rate):
    from lnbits.core.crud.payments import get_payments
    from lnbits.core.crud.wallets import get_wallet
    from lnbits.core.services.fiat_providers import record_cash_payment
    from lnbits.settings import settings

    # First install closes registration. Enable one independent account on
    # this disposable host to test ownership with a valid user session.
    settings.lnbits_allow_new_accounts = True
    settings.lnbits_allowed_users = []
    settings.lnbits_allow_fiat_wallets = True
    async with (
        httpx.AsyncClient(base_url=base, trust_env=False, timeout=60) as guest,
        httpx.AsyncClient(base_url=base, trust_env=False, timeout=60) as peer,
    ):
        password = secrets.token_hex(18)
        login = await peer.post(
            "/api/v1/auth/register",
            json=dict(username="other", password=password, password_repeat=password),
        )
        peer_token = login.raise_for_status().json()["access_token"]
        peer.headers["Authorization"] = f"Bearer {peer_token}"
        (await peer.put("/api/v1/extension/pos/enable")).raise_for_status()
        fiat = await _fiat_wallet(api)
        foreign = await _fiat_wallet(peer)
        terminal = dict(
            name="Cash counter",
            currency="EUR",
            wallet=wallet,
            fiat_wallet=fiat,
            cash_enabled=True,
            tips_enabled=True,
            tax_inclusive=False,
            tax_default=20,
            products=[dict(id="coffee_123", title="Coffee", price="5.00")],
        )
        for invalid in (
            dict(fiat_wallet=foreign),
            dict(fiat_wallet=wallet),
            dict(currency="USD"),
        ):
            response = await api.post(
                API + "/terminals", json=dict(terminal, **invalid)
            )
            assert response.raise_for_status().json()["ok"] is False

        confirm, status = await _pending_cash(call, guest, terminal)
        receipt_path = "/sales/" + confirm["checkout_id"]
        # Even knowing all fields of the owner's request confers no authority.
        assert (await guest.post(CASH, json=confirm)).status_code in (401, 403)
        assert (await guest.get(API + receipt_path)).status_code in (401, 403)
        accessed = await peer.get(API + receipt_path)
        assert accessed.raise_for_status().json()["ok"] is False
        attempted = await peer.post(CASH, json=confirm)
        assert attempted.raise_for_status().json()["ok"] is False
        for changes in (
            dict(total_minor=1233),
            dict(currency="USD"),
            dict(wallet_id=foreign),
            dict(cash_token=secrets.token_hex(16)),
        ):
            response = await api.post(CASH, json=dict(confirm, **changes))
            assert response.raise_for_status().json()["ok"] is False
        assert not await get_payments(wallet_id=fiat)

        # A tiny converted amount would create a successful zero-credit entry.
        # Reject it before dispatch and preserve the original pending request.
        with patch(
            "lnbits.core.wasm_ext.api.utils.get_fiat_rate_and_price_satoshis",
            return_value=(0.05, 2_000_000_000.0),
        ):
            refused = (await api.post(CASH, json=confirm)).raise_for_status().json()
        assert refused["ok"] is False and "one satoshi" in refused["error"]
        assert (await call(receipt_path))["status"] == "pending"
        assert not await get_payments(wallet_id=fiat)

        results = await asyncio.gather(
            *(call("/sales/cash", confirm) for _ in range(2))
        )
        fiat_rate.assert_any_await("EUR")
        assert all(result["status"] == "paid" for result in results)
        (payment,) = await get_payments(wallet_id=fiat)
        assert payment.success and payment.is_internal and payment.fee == 0
        assert payment.extra["fiat_method"] == "cash"
        assert payment.extra["wallet_fiat_currency"] == "EUR"
        assert payment.extra["wallet_fiat_amount"] == 12.34
        assert payment.memo == "PoS cash " + confirm["checkout_id"]
        assert all(result["payment_hash"] == payment.payment_hash for result in results)
        public = (await guest.get(status)).raise_for_status().json()["data"]
        assert public["status"] == "paid"

        for operation in ("deactivate", "activate"):
            response = await api.put("/api/v1/extension/pos/" + operation)
            assert response.raise_for_status().json()["success"]
        paid = await call(receipt_path)
        assert paid["status"] == "paid" and "cash_token" not in paid
        assert paid["amount_msat"] == payment.amount
        replay = await call("/sales/cash", confirm)
        assert replay["payment_hash"] == paid["payment_hash"] == payment.payment_hash
        assert len(await get_payments(wallet_id=fiat)) == 1
        current = await get_wallet(fiat)
        assert current and current.balance_msat == payment.amount == 12_340_000
        assert current.withdrawable_balance == 0
        assert not await get_payments(wallet_id=foreign)
        assert not await get_payments(wallet_id=wallet)

        rejected, _ = await _pending_cash(call, guest, terminal)
        decision = await call("/sales/cash", dict(rejected, action="reject"))
        assert decision["status"] == "failed"
        assert (await call("/sales/cash", rejected))["status"] == "failed"
        assert len(await get_payments(wallet_id=fiat)) == 1

        # Simulate a trap after core has committed the credit. Replaying
        # the owner's request must leave it for review without recording again.
        async def lost_response(*args, **kwargs):
            await record_cash_payment(*args, **kwargs)
            raise ValueError("Simulated interruption after cash settlement")

        recovery_wallet = await _fiat_wallet(api)
        interrupted, _ = await _pending_cash(
            call, guest, dict(terminal, fiat_wallet=recovery_wallet)
        )
        with patch(
            "lnbits.core.services.fiat_providers.record_cash_payment", lost_response
        ):
            assert (await api.post(CASH, json=interrupted)).is_error
        review = await call("/sales/cash", interrupted)
        assert review["status"] == "review" and not review["payment_hash"]
        assert (await call("/sales/reconcile", interrupted))["status"] == "review"
        (credit,) = await get_payments(wallet_id=recovery_wallet)
        assert credit.success and credit.extra["wallet_fiat_amount"] == 12.34
    print(
        "Verified owner-only cash, exact single credit, replay and interrupted settlement",
        flush=True,
    )
    browser_wallet = await _fiat_wallet(api)
    counter = await call(
        "/terminals", dict(terminal, name="Browser counter", fiat_wallet=browser_wallet)
    )
    browser = await asyncio.create_subprocess_exec(
        "node",
        str(Path(__file__).with_name("cash-browser.mjs")),
        env=dict(
            os.environ,
            BASE_URL=base,
            ADMIN_TOKEN=token,
            CASHIER=counter["cashier_link"],
        ),
    )
    assert await browser.wait() == 0
    # The desktop owner confirms one request. The mobile owner rejects the next.
    (browser_credit,) = await get_payments(wallet_id=browser_wallet)
    assert browser_credit.success and browser_credit.extra["fiat_method"] == "cash"
    assert browser_credit.extra["wallet_fiat_currency"] == "EUR"
    assert browser_credit.extra["wallet_fiat_amount"] == 6.00
    print("Verified a single browser cash credit across desktop and mobile")


async def _fiat_wallet(client):
    response = await client.post(
        "/api/v1/wallet",
        json=dict(name="Till", wallet_type="fiat", currency="EUR"),
    )
    return response.raise_for_status().json()["id"]


async def _pending_cash(call, guest, terminal):
    counter = await call("/terminals", terminal)
    path = API + "/terminal/" + counter["cashier_link"]
    public = (await guest.get(path)).raise_for_status().json()["data"]
    assert public["cash_enabled"] and "fiat_wallet" not in public
    payload = dict(
        action_id=secrets.token_hex(16),
        method="cash",
        items=[dict(product_id="coffee_123", quantity=2)],
        tip="0.34",
    )
    checkout = (await guest.post(path + "/checkout", json=payload)).raise_for_status()
    sale = checkout.json()["data"]
    assert sale["status"] == "pending" and not sale["payment_request"]
    assert sale["method"] == "cash" and sale["sale"]["total_minor"] == 1234
    status = path + "/status?checkout_id=" + sale["id"]
    response = (await guest.get(status)).raise_for_status()
    assert response.json()["data"]["status"] == "pending"
    receipt = await call("/sales/" + sale["id"])
    assert receipt["terminal_id"] == counter["id"]
    assert receipt["wallet_id"] == terminal["fiat_wallet"]
    assert receipt["cash_token"]
    for result in (checkout, response):
        assert receipt["cash_token"] not in result.text
        assert terminal["fiat_wallet"] not in result.text
    return (
        dict(
            id=counter["id"],
            checkout_id=sale["id"],
            total_minor=1234,
            currency="EUR",
            wallet_id=terminal["fiat_wallet"],
            cash_token=receipt["cash_token"],
            action="confirm",
        ),
        status,
    )
