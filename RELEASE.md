# PoS 0.5.0 development prerelease

Import PNG or JPEG product photos from approved HTTPS origins in the item editor or JSON catalog. Preview photos and replace or detach them. The cashier grid and list use LNbits thumbnails on desktop and mobile.

On upgrade, approve `assets` and `http.request` and allow only the HTTPS origins you trust. Imported photos become public, including embedded metadata. A photo must be at most 256 KiB and pass native validation and thumbnail generation. Existing catalogs and embedded images need no migration.

Requires LNbits 1.8.0-rc1 with the APIs in [dev 1e194543](https://github.com/lnbits/lnbits/commit/1e19454393f2f3b8479ec2decd1e1ff636c20ea8). Use an isolated FakeWallet host. Cash settlement and secure NFC payments are unavailable on this revision. Physical devices and production providers remain unverified. Install the attached ZIP after verifying SHA256SUMS.
