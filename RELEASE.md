# PoS 0.6.0 development prerelease

Owners can opt into cash checkout for a fiat wallet. After collecting cash, match the reference and amount shown by the cashier with **All sales → Review cash**. Only the authenticated owner can record or reject the request. Cash tips stay in the receiving wallet.

Approve the new `wallet.cash_settlement` permission. Cash is off for existing terminals. Upgrading preserves catalogs and receipts. Check the wallet memo and reconcile any sale marked **review** manually. The extension never resends an ambiguous cash entry. NFC, live providers and physical devices remain unverified. No NFC credential is requested.

Requires LNbits 1.8.0-rc1 with [dev 4b32abc8](https://github.com/lnbits/lnbits/commit/4b32abc8d08782eddfd8f204afac73784259c6c6) or newer. Install the attached ZIP on an isolated FakeWallet host after verifying SHA256SUMS.
