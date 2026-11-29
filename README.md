# Agent Teams Token

Monorepo for the Agent Teams AI community token, its Ethereum and Solana
integration, governance, supply accounting, transparency UI, and operational
tooling.

> No production token has been deployed. No contract address, pool, sale, or
> airdrop announced from this repository is official until it appears in a
> signed release and the public deployment manifest.

## Stack

- Solidity + Foundry for the immutable Ethereum token, vesting, and CCIP pool
  verification.
- TypeScript 7 for Solana instructions, CCIP tooling, configuration, monitor,
  web application, and cross-chain test harness.
- Engineering Foundation 4.2.0 (exact [package pin](package.json) and
  [toolchain authority](tooling/toolchain.lock.json)) for dev-only dependency,
  architecture, ADR, suppression and quality-gate policy.
- Docs Protocol 0.7.0 with managed adapter 0.9.0 for repository documentation;
  Stack Toolchain 0.4.0 supplies the published TypeScript and Oxlint presets.
  The [workspace](pnpm-workspace.yaml) explicitly denies the optional
  `bun@1.4.3` install script and selects `minimatch@11.0.9` only for
  `eslint@10.3.0` through a scoped override.
  [Migration status](docs/STATUS.md#managed-docs-and-native-tooling-integration-2026-11-29)
  separates the observed managed lifecycle from final native qualification.
- Agave local validator and LiteSVM for local Solana testing.
- Docker only for Linux CI parity and supporting services.
- No custom Rust program in the MVP.

## Local workflow

The active default is checksum-pinned Node `26.12.1`; CI retains Node `24.21.0`
compatibility lanes. Package engines continue accepting both supported majors.
Node 26 does not bundle Corepack: the repository bootstrap uses its existing
checksum-pinned pnpm `11.20.0` archive with the selected Node executable.

```bash
./dev bootstrap
./dev doctor
pnpm check:fast
pnpm check
docker compose up -d anvil
```

All local accounts use valueless test assets. The active plan permits the bounded
Sepolia/Devnet fixture through official CCIP pools; public access remains opt-in.
Use the [fixed testnet operator runbook](tooling/testnet-ccip/transfer-status.md)
for checkpoints, transfer status and safe resumption. Mainnet is outside this scope.

## Project state

- [Living implementation plan](docs/PLAN.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Tokenomics proposal](docs/TOKENOMICS.md)
- [Transparent release contract proposal](docs/CONTRACTS.md)
- [Decision register](docs/DECISIONS.md)
- [Token naming research](docs/NAMING.md)
- [Tokenomics evidence review](docs/research/TOKENOMICS-REVIEW-2026-08-27.md)
- [Six-critic adversarial review](docs/research/CRITIQUE-ROUND-2026-08-27.md)
- [Nine-review contract design synthesis](docs/research/CONTRACT-DESIGN-REVIEW-2026-08-27.md)
- [Engineering baseline research](docs/research/ENGINEERING-BASELINE-2026-08-27.md)
- [Open product decisions](docs/OPEN_QUESTIONS.md)
- [Non-negotiable mistakes and invariants](docs/NON_NEGOTIABLES.md)
- [Current status](docs/STATUS.md)
- [Genesis Core implementation review ledger](docs/research/GENESIS-CORE-CODE-REVIEW-2026-08-28.md)

Documentation navigation: [documentation index](docs/README.md) and
[architecture decision index](docs/decisions/README.md).
