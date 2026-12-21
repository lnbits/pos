# PoS for LNbits WASM

<img src="static/assets/icon.png" width="128" alt="PoS logo">

**Your Bitcoin counter.** A fresh point-of-sale extension, based on the features of [TPoS](https://github.com/lnbits/tpos) that current core exposes to WASM. Extension ID: `pos`. No TPoS database or Watchonly dependency.

**Development status:** the WASM component and browser assets build successfully. Source tests and compiled-component checks pass against the core commit below. Manual visual checks remain pending. Treat this as a development release.

The current CI baseline is [LNbits dev 4b32abc8](https://github.com/lnbits/lnbits/commit/4b32abc8d08782eddfd8f204afac73784259c6c6). Use this revision or newer with public web manifests, authenticated WASM calls, fiat wallet cash settlement and the background-payment destination checks.

The owner screen follows TPoS's terminal table, expandable Items table and settings sections. The cashier uses the same four-column keypad with implicit decimal entry, product grid/list, right-hand cart, options menu and tip flow. PoS keeps its own name and logo and uses core's theme. Only supported payment methods are shown.

The declared minimum version is 1.8.0-rc1. Earlier builds with that version number may lack the host features above.

## Included features

- Owner-managed terminals, separate staff and customer-display links, link replacement, disabling and deletion. All sales keeps receipts from deleted terminals.
- Product catalog, multiple categories per item, search, product availability, optional price adjustment, product JSON import and small embedded images. Existing single-category items remain supported.
- Product carts and a numeric keypad with keyboard shortcuts; quantities, item notes and sale notes; held carts with optional names on the device. Color mode and tile size are remembered for that terminal on the device.
- Satoshi or fiat prices, default/product taxes, inclusive/exclusive taxes, tips, custom tips and rounding up.
- Lightning invoices and configured core hosted fiat checkout; QR codes and payment status.
- Cash requests for fiat terminals with explicit confirmation by the signed-in owner.
- Core on-chain wallets, fresh checkout addresses, Bitcoin QR codes, received amounts and confirmation checks.
- PoS formats receipts and order slips with business details and optional print prompts after paid cashier checkouts. Printing requires the [LNbits HTML print bridge](https://github.com/lnbits/lnbits/pull/4451).
- Recent terminal sales, paged owner sales, CSV exports of the visible page, and owner payment refresh. Receipts retain the sale-time exchange rate; paid Bitcoin sales show their current fiat value in history when rates are available.
- Separate Lightning tip wallets and Lightning-address revenue shares, subject to core background-payment grants.
- A separate customer display with websocket refresh hints and polling; mobile layout, fullscreen cashier mode where the browser supports it, and live core theme updates.

Hardware NFC readers and Watchonly remain outside this port. Core wallets provide on-chain checkout.

## Product photos

Approve **Assets** and **Connect to external websites**. Add individual HTTPS origins in extension permissions. No origins are requested by default. In **Items**, open a product, paste an HTTPS URL, choose **Import public image**, check the preview and save. JSON product imports accept approved URLs in the `image` field after confirmation. The browser never connects to the image host. A missing image shows a placeholder.

Core checks the destination, response limit, image content, account quota and thumbnail. The extension requires a complete PNG or JPEG of at most 256 KiB with a matching content type and usable native thumbnail. Each successful import immediately publishes a copy in LNbits Assets, including any embedded metadata. Use images intended for public display. Cancelling an edit, interrupting a batch or failing to save can leave unused images. Review these under Account → Assets.

Use **Remove image** to detach a photo or import a replacement. Saving a single removal offers optional deletion. PoS checks every saved terminal, including disabled ones, before deleting. Bulk removals leave photos in Assets. Existing embedded images and terminal records need no migration.

## Cash and NFC

Approve `wallet.cash_settlement` when upgrading. Existing terminals keep cash off. In **Payment methods**, enable cash and select your fiat wallet in the terminal currency. A hosted card provider is optional. Cash includes tax and tips, with no Lightning payouts or Orderdesk import. Amounts must be exactly representable at core's three-decimal fiat precision.

Staff choose **Cash** to request payment. The owner opens **All sales → Review cash** and checks the reference against the cashier screen, the amount, items and receiving wallet. Choose **Record cash** only after collecting the money. **Reject request** closes an unpaid request. Shared links can never record or reject cash. [Core's wallet host](https://github.com/lnbits/lnbits/blob/4b32abc8d08782eddfd8f204afac73784259c6c6/lnbits/core/wasm_ext/api/host.py) accepts `wallet.record_cash_payment` only from a direct authenticated POST with the permission and an owned fiat wallet.

PoS saves the request as **review** before calling the ledger. The current exchange rate must value the total at one satoshi or more. PoS checks the receipt and refreshes the payment in the wallet to verify a positive credit before marking it paid. If the call stops or returns an uncertain result, compare the wallet history with the full memo `PoS cash <sale ID>`, amount and time. Reconcile the till manually before accepting any more money for this sale. PoS cannot automatically resolve or resubmit an interrupted cash entry because core does not offer an idempotency key for this operation. Reject obsolete pending requests if the terminal links or wallet have changed.

The [parent bridge](https://github.com/lnbits/lnbits/blob/4b32abc8d08782eddfd8f204afac73784259c6c6/lnbits/static/js/wasm-extension-component.js) has no NFC action that redeems a withdrawal directly into the verified invoice while withholding the credential from the extension. Payment events, scheduled jobs and socket messages provide neither device access nor cashier identity. The WASM contract has no NFC method on this revision. PoS leaves NFC disabled so withdrawal credentials stay outside the extension.

## Staff terminals and ATM

Open a staff or display link over HTTPS and use the browser’s install or Add to Home Screen command. Each link gets its own scoped manifest. Treat the installed app as a private credential. Rotating links revokes access through the old URL.

Under **More actions → ATM & withdrawals**, choose a unique random 8–12 digit PIN, a per-code limit, a total budget in sats and a 60–86400 second cooldown. Both limits are capped at 100 million sats. Select **Payment permission** and grant the smallest necessary limit. External payments require the external destination policy. Use a dedicated low-balance wallet. The budget counts payouts and excludes routing fees.

At the terminal select **ATM**, enter sats and the PIN, then show the one-use LNURL QR only to the intended recipient. A new code invalidates the previous one. Codes expire in three minutes. Five failed PIN attempts lock the terminal ATM for fifteen minutes. Changing the wallet, disabling the terminal or rotating its link requires fresh ATM setup.

WebCrypto derives a credential in the browser with PBKDF2-SHA256 (600,000 iterations) scoped to the cashier link. Only owner setup sends this credential. PoS stores a salted SHA-256 digest in private storage and uses it to check a cashier HMAC over the operation, link, amount and a 90-second single-use nonce. Protect the digest and setup credential like passwords. Exclude request bodies, secret links and query strings from audit, proxy and application logs. Use HTTPS.

PoS uses `ext.storage.transaction` to commit a voucher claim, charge the budget and reserve the invoice hash before dispatch. The cooldown applies at issue and again at redemption. A pending, lost or inconsistent payment response leaves the claim in review and blocks new codes. Check **ATM & withdrawals**, reconcile the hash with wallet history, then configure a fresh PIN and remaining budget. Never reset a budget or issue a replacement until the owner knows the result.

## Merchant integrations

These are owner-authorized actions. Grant read/write access to the installed WASM targets under **extension.api.request**. The public cashier cannot call another extension with an owner token.

- **Stock Manager**. In the expanded catalog, choose **Import/Export → Import from Stock Manager**. Select a matching-currency inventory of at most 100 products. Confirm replacement and review the imported snapshot. From a paid receipt, select **Sync stock** to deduct linked item quantities. Retries reuse per-receipt batch keys. Stock Manager floors available quantities at zero and omits unchanged or untracked items. This action does not reserve stock before checkout.
- **OpenTabs**. Enable requests under Checkout. The staff menu sends a cart to **Review tab requests**. The owner selects a matching customer tab and approves the charge or discards the request. A charge records debt and never marks a Lightning sale paid. If a response is lost, check the ledger and retry only the same request and tab.
- **Orderdesk**. Reconcile a paid receipt under **Sales & receipts**, then open **Orderdesk** and confirm the import. Requires the Orderdesk POS import route and read access from Orderdesk to POS. Orderdesk reads the owner-only receipt directly. The public receipt excludes wallet IDs and private status tokens.

In keypad view, use digits, Backspace, `+`, Enter, and `C`/Escape for the matching keypad actions. Shortcuts are inactive in fields, dialogs and active checkouts; Enter on a focused button keeps that button's action. Fullscreen is in the PoS options menu. Enable **Prompt to print after payment** under the terminal's Receipts settings to offer receipt/order printing after payment; repeated status polls, receipt history and customer displays do not open extra prompts. Core still asks before printing.

Product JSON import adds to the existing catalog by default; **Replace all items** remains available with confirmation. Appending uses the latest saved catalog under the owner's lock and applies the same product and size limits.

After core confirms the active cashier payment, PoS clears the saved checkout and cart for the next sale. The optional print prompt retains the completed receipt. Failed device-storage cleanup keeps the checkout visible for retry; pending payments, history and customer displays never reset a cashier cart.

**Delete PoS** stops all shared links and removes the terminal and catalog. Existing payments remain payable, and their receipts stay available to the owner through **All sales**, including printing and status checks. Deletion does not cancel issued invoices or erase their saved payout rules. No other user can read or manage these receipts.

## On-chain setup

Enable **On-chain payments** in the terminal settings and select one of your ready core on-chain wallets. Core handles wallet setup, address allocation and scanning. No Watchonly extension is used. PoS requests two additional extension permissions: `onchain.reserve_address_public`, limited to the saved checkout's wallet and terminal, and `onchain.payments.read`.

Sales wait for the full amount and at least one confirmation by default. Owners can explicitly enable **Accept on-chain payment at 0-conf** per terminal. Partial payments remain pending and multiple payments to the checkout address are added together. The address, satoshi quote and confirmation rule are fixed when the checkout is created; there is no automatic on-chain quote expiry. An accepted sale remains paid in the receipt history. On-chain tips stay in the receiving wallet; Lightning tip forwarding and revenue sharing do not run for on-chain sales.

On-chain logic is in `src/onchain.js`. The extension saves the checkout before reserving an address and saves the returned address and private status token before showing a QR. Repeated submissions reuse that receipt. Core allocates a new address on every reservation call, so an uncertain allocation or save stays in review and is never automatically retried. Check the core wallet before starting a replacement sale; an allocation whose response was lost cannot be recovered through this host API.

Core rejects status reads before a fresh scan exists, during scans and after wallet changes invalidate a checkout token. Its host errors abort the WASM call, so saved receipts are read separately from status polling. The cashier and display retain the saved QR while status is unavailable. Neither wallet IDs nor status tokens are returned to the browser. Public input cannot select the owner, receiving wallet, confirmation rule or expected amount.

## Access and payment rules

Core owns authentication. The iframe has no wallet keys or direct network access. Private storage is scoped to the invocation owner. Settings accept only wallets returned for that owner. There are no APIs for choosing a different owner.

A staff link is a secret capability: its holder can create invoices and read that terminal's recent receipts. A separate display link can only read the latest checkout. Public calls first resolve the owner from the saved link, then verify its role, revocation state and terminal. Wallet IDs, payout destinations and other terminals' data are omitted from public responses. Replace links to revoke shared access.

The server calculates prices, tax and tips. A checkout stores its cart, wallet, provider, rate and payout destinations before requesting an invoice. Retrying the same action reuses that checkout; a changed cart is rejected. The browser saves the action before sending it so a page reload can resume it. An uncertain invoice creation is kept for review instead of automatically creating another invoice. A verified paid event can recover a lost invoice response.

Only core's bound invoice status, a rechecked paid event, or core's token-bound on-chain totals can mark a sale paid. Browser messages and websocket messages are never payment proof. Owner refresh can ask core to refresh a pending Lightning payment or read the saved on-chain address's scanned totals. It does not send payouts using authenticated spending permissions.

Automatic tips and revenue shares require an explicit core background-payment grant for the receiving wallet. Core controls its amount and destination limits. Each payout attempt is saved before sending. `pending` or `review` payouts are never automatically retried: inspect the wallet payment before taking any manual action. Fees can prevent a payout when the receiving wallet has insufficient spare funds. Use an owned, spendable Lightning wallet for splits.

All exports use core's per-owner `sync` lock. This lock is process-local: run one LNbits worker for this extension. Multiple workers sharing the same database are not supported for checkout/payout serialization.

## Limits

- 50 terminals per owner; 100 products per terminal; up to 10 categories of 40 characters per product; catalog settings up to 48 KB.
- 100 lines per cart; quantity 1–999; maximum Bitcoin charge 1 billion sats.
- One new checkout per terminal every two seconds; at most 100 open checkouts. Refresh pending sales from the owner screen when necessary.
- Six held carts, subject to core's device-storage quota. Held carts are not paid receipts. Core storage can expire or be cleared.
- Checkout recovery is per browser tab and staff link. Starting a separate sale is an explicit cashier choice; an earlier invoice may still be payable.
- Small embedded PNG/JPEG/WebP data images remain limited to 8 KB each within the total catalog limit. Imported photos use asset IDs.
- Historical reports retain their sale-time settings. CSV export covers the displayed page of 50 sales.

## Development and checks

Work in `<LNbits data folder>/wasm_extensions/pos`. All business logic is in `src/`; `ui/` contains the sandbox UI; `storage/` contains the new schema and JSON migration; `wasm/lnbits-extension.wit` declares the existing host imports. No core changes are required.

Dependencies are pinned in `package.json` and `package-lock.json`: Vue, QRCode, Noble Hashes, Scure Base, esbuild, Vue's SFC compiler, Jco and ComponentizeJS. The build precompiles Vue templates, bundles local assets and compiles the JavaScript guest into a WASM component. The UI loads core’s Vue, Quasar, Material Icons and LNbits CSS through the allowed asset proxy. It uses standard Quasar controls and follows core’s theme name, colors, dark mode and gradient setting; extension CSS only handles layout. It does not need runtime template evaluation or a CDN. Use Node.js 24.

Install the locked dependencies before running source tests.

```sh
npm ci
make check
```

Use the Python environment of the exact core checkout to test the real storage and wallet host contracts. The helper uses temporary, empty databases and mocked payments; it does not access live wallets:

```sh
LNBITS_CORE_PATH=/path/to/lnbits make test-contract PYTHON=/path/to/lnbits/.venv/bin/python
```

To build from the lockfile:

```sh
npm ci
make build
LNBITS_CORE_PATH=/path/to/lnbits make test-ui
LNBITS_CORE_PATH=/path/to/lnbits make test-host PYTHON=/path/to/lnbits/.venv/bin/python
POS_PEERS_PATH=/path/to/peers LNBITS_CORE_PATH=/path/to/lnbits make test-merchants PYTHON=/path/to/lnbits/.venv/bin/python
make package
```

`test-host` executes the compiled component against core's actual host imports. It checks real on-chain address allocation, bound tokens, retries, partial/confirmed payments, stale scans and owner isolation using temporary wallets and synthetic scan data. It also checks core's query-parameter conversion for payment status. `package` creates `dist/pos-0.6.0.zip` with only the runtime files. Core must install this release ZIP, not a GitHub source ZIP: source includes a Python test helper, which is deliberately excluded from the WASM release. Reactivate the extension (or restart the development server) after rebuilding so core warms the new component before serving requests.

`test-ui` executes core's real Vue and Quasar scripts in entrypoint order with small browser stubs. It catches startup failures such as loading Quasar before `document.body` exists, and checks dark/light mode with origin storage unavailable. It does not replace visual browser checks.

`test-merchants` needs the compiled `stockmanager`, `orderdesk` and `opentabs` repositories under `POS_PEERS_PATH`. It upgrades an existing PoS database, checks account tokens and permissions, and settles a sale and concurrent withdrawal with FakeWallet in disposable SQLite. Only the fiat accounting rate is stubbed.

GitHub Actions runs `make check` on pull requests and pushes to `main`, then builds with Node.js 24 and `npm ci`, checks that committed browser assets are current, and packages the extension. It runs `make test-ui` and tests the extracted ZIP with `make test-host test-merchants`. The upgrade check installs the SHA-256-pinned v0.4.0 archive, preserves an existing item and tests image import against a simulated HTTPS transport with desktop and mobile Chromium. Core and the three peer commits are pinned in `.github/workflows/ci.yml`. Core uses Python 3.12 and its locked runtime dependencies. The tested ZIP and SHA-256 checksum are kept as workflow artifacts for 14 days.

Pushing a stable `vX.Y.Z` tag runs the same checks and publishes that tested ZIP and checksum as GitHub release assets. The tag, extension manifest, npm package and lockfile versions must agree. Pull requests have read-only repository permissions; only the stable release and preview jobs can publish. Release publishing uses the built-in GitHub token. The workflow can also be run manually for checks.

Development prereleases use **Run workflow** on main with **Publish verified development prerelease** enabled. This publishes the tested package without creating a stable registry PR.

After stable publication, the workflow opens a PR in `lnbits/lnbits-extensions-wasm` using the shared `EXT_GITHUB` secret. That token needs permission to push a registry branch and create a PR. The entry points to the published runtime ZIP, with its verified SHA-256 hash, rather than the source archive. The registry's WASM validator checks the package before the entry is changed. Rerunning a failed registry job reuses the version's branch and open PR; it rejects replacing a newer PoS release. Registry PRs still need maintainer review and merge.

`make check` runs unit tests covering the source and UI helpers, including PIN tampering and replay, lockouts, voucher and payment integrity, and retry handling for merchant calls.

Before production use, finish a manual browser check through the real core wrapper, including desktop/mobile checkout, display updates and print/CSV/payment-permission dialogs. Live Bitcoin transactions, hosted fiat and external revenue payouts have not been exercised with live providers.

## Brand assets

The extension name is **PoS**. The transparent logo is in `static/assets/icon.png`, used by the core extension list and the PoS header. It was generated with the built-in image generation tool.

<details>
<summary>Logo prompt</summary>

Use case: logo-brand. Asset type: square app icon for the LNbits PoS point-of-sale extension. Create one crisp, distinctive flat logo: a compact payment terminal / receipt silhouette with a lightning bolt cleverly cut into its center. Solid Bitcoin orange body, clean white bolt detail, generous transparent margin. A clear, friendly geometric mark that stays legible at 32 pixels, with balanced thick shapes, precise edges and a subtle receipt-paper notch. No words, no letters, no currency symbols, no slogan, no gradients, no shadows, no 3D, no mockup, no border or background tile outside the mark. Transparent background with real alpha. This is only a logo asset; the product keeps its existing core UI and the name PoS.

</details>

## License

MIT. TPoS is the feature reference; this is a separate WASM extension with fresh storage.
