# Personal Finance Planner

[![CI](https://github.com/davidson-felix/personal-finance-planner/actions/workflows/ci.yml/badge.svg)](https://github.com/davidson-felix/personal-finance-planner/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)
![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB?style=flat-square&logo=tauri&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![Rust](https://img.shields.io/badge/Rust-stable-000000?style=flat-square&logo=rust&logoColor=white)

A local-first Windows desktop application for tracking household bills, monthly budgets, investment portfolios, and financial simulations — built with **Tauri v2**, **React 19**, **TypeScript**, and **Rust**.

> **Notice:** This repository contains **source code and 100% synthetic demonstration data only**. No personal financial records, real bank statements, credentials, or production databases are included.

---

## Interface Preview

> All screenshots below are rendered exclusively with **100% synthetic demonstration data** in headless tests.

| Overview (bills & monthly chart) | Compound Interest Simulator | Calculators Hub |
|---|---|---|
| ![Overview](docs/screenshots/overview.png) | ![Calculators](docs/screenshots/calculators.png) | ![Calculators Hub](docs/screenshots/calculators-hub.png) |

---

## Architecture Overview

```text
+-----------------------------------------------------------------------+
|                         React 19 + TypeScript                         |
|   Dashboard · Bills & Inbox · Budget · Portfolio · Calculators · UI   |
|         (TanStack Query · Recharts · Tailwind CSS · shadcn/ui)        |
+----------------------------------+------------------------------------+
                                   |  Typed Tauri IPC Commands
                                   v
+-----------------------------------------------------------------------+
|                            Rust Core (Tauri v2)                       |
|  Domain Validation · Bill Folder Scanner · File Watcher · Tray Icon   |
|  PIN Security Lock (PBKDF2-HMAC-SHA256) · Encrypted Backups (AES-GCM) |
|  Windows Credential Manager (keyring) · Single-Instance Win32 Guard   |
+-------------------+-----------------------------------+---------------+
                    |                                   |
                    v                                   v
+----------------------------------+  +---------------------------------+
|   SQLite + SQLCipher (at rest)   |  |   Optional Python OCR Sidecar   |
|  46 versioned SQLx migrations    |  |  NDJSON daemon via stdin/stdout |
|  Append-only audit ledgers       |  |  (src-tauri/resources/python/)  |
+----------------------------------+  +---------------------------------+
```

### Design Highlights

- **Local-First & Least-Privilege Security:**
  - Renderer has **no** direct `fs`, `shell`, or `http` permissions (`src-tauri/capabilities/default.json`).
  - Strict Content Security Policy (`default-src 'self'`, `script-src 'self'`, `object-src 'none'`).
  - Database encrypted at rest via **SQLCipher** (vendored static OpenSSL).
  - Encrypted `.planbak` backups using **AES-256-GCM** + **Argon2id**.
  - Optional app lock PIN derived with **PBKDF2-HMAC-SHA256** and verified in constant time (`subtle`, `zeroize`).
  - PDF issuer passwords stored exclusively in the OS keyring (`keyring`), never written to SQLite or logs.
- **Deterministic Business Rules & Data Integrity:**
  - Local folder-scanning bill tracker (`<root>/<YYYY>/Contas/<MONTH>/`) with dictionary classification and due-date/discount/late-fee band parsing.
  - Inbox triage workflow with learnable recipient rules, duplicate detection via SHA-256 hashes, and append-only movement history (`caixa_movimentos`).
  - Portfolio ledger with spreadsheet import support (`.xlsx` via `calamine`) and public bond quote parsing (ISO-8859-1 CSV).
  - Versioned SQLite migrations (LF-normalized for deterministic SQLx checksums).
- **Desktop Polish:**
  - Frameless custom window, system tray icon, Win32 single-instance mutex guard, autostart option, and desktop due-date notifications.
  - Offline rotating telemetry logs (`tracing` + `tracing-appender`).

---

## Tech Stack

| Layer | Technologies |
|---|---|
| Desktop Shell | Tauri v2, Rust (2021 edition), Win32 APIs (`windows-sys`) |
| Frontend | React 19, TypeScript, Vite 6, Tailwind CSS 4, shadcn/ui, Base UI |
| State & Data Viz | TanStack Query v5, TanStack Virtual, Recharts v3 |
| Storage | SQLite via SQLx 0.9 + SQLCipher (`libsqlite3-sys` + vendored OpenSSL) |
| Crypto & OS Vault | `pbkdf2`, `sha2`, `subtle`, `zeroize`, `aes-gcm`, `argon2`, `keyring` |
| Parsing | `calamine` (`.xlsx`), `encoding_rs` (Latin-1 CSV), `regex`, optional Python extractor |
| Testing | Vitest + React Testing Library + jsdom, `cargo test`, Python `unittest` |

---

## Repository Layout

```text
├── .github/                   # CI workflow (frontend, Rust, Python), Dependabot & templates
├── demo-data/                 # Synthetic sample folder structure (PNG placeholders + notes)
├── docs/screenshots/          # Metadata-stripped UI previews rendered from synthetic mocks
├── public/                    # Static icons and SVGs
├── src/                       # React 19 + TypeScript frontend and Vitest suites
│   ├── components/            # Reusable UI and layout components
│   ├── hooks/                 # Domain React hooks
│   ├── lib/                   # Pure business-rule helpers and formatters
│   ├── routes/                # App views (Overview, Bills, Budget, Portfolio, Calculators, Settings)
│   └── styles/                # Design tokens and Tailwind theme
└── src-tauri/                 # Rust backend & Tauri configuration
    ├── capabilities/          # Least-privilege Tauri permissions
    ├── icons/                 # Application & tray icons
    ├── migrations/            # Versioned SQLx SQLite migrations
    ├── resources/
    │   ├── python/            # Optional OCR/PDF extractor source + unit tests + synthetic goldens
    │   └── tessdata/          # Tesseract OCR Portuguese language model
    ├── scripts/               # Shortcut updater script (embedded at build time)
    ├── src/                   # Modular Rust backend and unit/integration tests
    └── tests/fixtures/        # Synthetic JSON/XML/HTML/CSV/XLSX test fixtures
```

---

## Getting Started

### Prerequisites

- **Node.js** 20+ and **npm**
- **Rust** toolchain (stable, MSVC target on Windows)
- **Tauri v2 Windows prerequisites** (WebView2 Runtime & Visual Studio C++ Build Tools)
- *(Optional)* **Python 3.11+** to run the extractor unit tests

### Install Dependencies

```bash
npm install
```

### Run Automated Tests

```bash
# Frontend (Vitest)
npm test

# TypeScript typecheck
npm run typecheck

# Rust backend unit & integration tests
cargo test --manifest-path src-tauri/Cargo.toml

# Optional Python extractor unit tests
python -m unittest discover -s src-tauri/resources/python -p "test_*.py" -v
```

### Build & Run in Development

```bash
# Build frontend bundle
npm run build

# Launch desktop app in dev mode
npm run tauri dev
```

### Demo Folder Format

Point the app's documents folder setting to `./demo-data` to test folder scanning with synthetic data:

```text
demo-data/
├── Vencimento Contas 2026.txt
└── 2026/
    └── Contas/
        ├── JAN/
        │   ├── Fatura Energia JAN26.png
        │   ├── Fatura Internet JAN26.png
        │   ├── Comprovante Internet JAN26 pago.png
        │   └── Moradia/
        │       └── Aluguel JAN26 pago.png
        └── FEV/
            ├── Fatura Energia FEV26.png
            └── Fatura Agua FEV26.png
```

Valid roots contain at least one 4-digit year folder (`AAAA`) with a `Contas/` subdirectory and 3-letter month folders (`JAN`–`DEZ`). Accepted extensions: `.pdf`, `.jpg`, `.jpeg`, `.png`, `.webp`, `.docx`, `.doc`.

### Optional Python OCR Sidecar

The PDF/image OCR extractor source lives in `src-tauri/resources/python/extrator_valores.py` and communicates via an NDJSON stdin/stdout daemon protocol. The compiled PyInstaller binary (`src-tauri/binaries/`) is intentionally excluded from version control and is **not** required to compile or run the automated test suites. In this public build, `externalBin` and `binaries/extrator_valores_libs/` are omitted from `src-tauri/tauri.conf.json` so `cargo test` and local builds succeed cleanly out of the box (package the sidecar separately with PyInstaller if you want bundled OCR extraction).

---

## Test Verification Snapshot

All automated suites were verified against this exact sanitized public snapshot:

| Suite | Result |
|---|---|
| Frontend (`npm test` / Vitest) | **3,257 passed**, 0 failed, 6 skipped (265/271 files; skipped tests require screenshot/perf mode) |
| TypeScript (`npm run typecheck`) | **0 errors** |
| Frontend Build (`npm run build`) | **Succeeded** |
| Rust Backend (`cargo test --manifest-path src-tauri/Cargo.toml`) | **2,105 passed**, 0 failed, 6 ignored |
| Python Extractor (`unittest`) | **180 passed**, 0 failed |

---

## Governance & Compliance

- **License:** [MIT](./LICENSE)
- **Security Policy:** [SECURITY.md](./SECURITY.md) (report vulnerabilities privately via GitHub's Security tab)
- **Third-Party Notices:** [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) (attributions for `tessdata_fast`, IBM Plex Sans, SQLCipher, OpenSSL, and SVG assets)
