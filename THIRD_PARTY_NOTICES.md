# Third-Party Notices

This project incorporates or bundles the following third-party open-source components and assets.

## Bundled / Included Assets

| Component | Path | License | Notes |
|---|---|---|---|
| **Tesseract Portuguese Traineddata (`tessdata_fast`)** | `src-tauri/resources/tessdata/por.traineddata` | Apache-2.0 | Source: [`tesseract-ocr/tessdata_fast`](https://github.com/tesseract-ocr/tessdata_fast). SHA-256: `C4932B937207A9514B7514D518B931A99938C02A28A5A5A553F8599ED58B7DEB`. |
| **IBM Plex Sans Variable Font** | `@fontsource-variable/ibm-plex-sans` (imported via `src/styles/fonts-latin.css`) | SIL OFL-1.1 | Source: IBM Plex / Fontsource. |
| **SQLCipher** | Statically linked via `libsqlite3-sys` (`bundled-sqlcipher-vendored-openssl`) | BSD-3-Clause | Database encryption at rest. |
| **OpenSSL 3.x** | Statically linked via `libsqlite3-sys` (`bundled-sqlcipher-vendored-openssl`) | Apache-2.0 | Cryptographic backend for SQLCipher. |
| **Currency Flag SVGs** | `public/bandeiras/*.svg` | See note | Simplified geometric currency-flag SVGs with no embedded author or editor metadata. |
| **Asset Marker SVGs** | `public/marcadores/*.svg` | MIT (this repo) | Geometric marker SVGs with no embedded third-party metadata. |

## Direct Dependency Licenses

All direct **npm** (`package.json`) and **Cargo** (`src-tauri/Cargo.toml`) dependencies use permissive open-source licenses (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `MPL-2.0` / `0BSD`). No GPL/AGPL/LGPL dependencies are included.

For exact version and license details of transitive dependencies, inspect `package-lock.json` and `src-tauri/Cargo.lock` or run:

```bash
npm audit
cargo audit --file src-tauri/Cargo.lock
```
