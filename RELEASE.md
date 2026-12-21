# PoS 0.4.0 development prerelease

This [TPoS](https://github.com/lnbits/tpos) migration adds PIN-authorized, single-use ATM withdrawals, terminal web manifests, printable HTML receipts and order slips. Merchants can import stock, deduct inventory and charge open tabs. Authenticated sale receipts support Orderdesk imports.

Review new permissions for storage transactions and read/write calls to Stock Manager and Open Tabs. Background spending now also covers ATM withdrawals and requires a separate wallet grant. Set limits on a dedicated wallet. Review uncertain transfers before resetting the ATM. Peer integrations require compatible peers. Physical printing and production payment providers were not tested.

Requires LNbits 1.8.0-rc1 with the APIs in [tested dev commit 1e19454393](https://github.com/lnbits/lnbits/commit/1e19454393f2f3b8479ec2decd1e1ff636c20ea8). Earlier builds with the same version may lack required APIs. Install the attached ZIP after verifying `SHA256SUMS`. Tests use an isolated FakeWallet environment.
