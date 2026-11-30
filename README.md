# Setup Rust

[![Compatibility](https://github.com/setup-rust/setup-rust/actions/workflows/ci.yml/badge.svg)](https://github.com/setup-rust/setup-rust/actions/workflows/ci.yml)

Set up Rust, Cargo, components, compilation targets and Cargo tools in GitHub Actions. With the default settings, setup-rust selects the runner’s installed stable compiler and skips network and cache requests. An exact pin gives you a named rustup toolchain that works with both `cargo test` and `cargo +1.85.1 test`.

## Usage

```yaml
name: Test
on: [push, pull_request]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: setup-rust/setup-rust@v1
      - run: cargo test --locked
```

### Select a Rust version

| `rust-version` | Selection |
| --- | --- |
| Omitted | Read the project’s `rust-toolchain.toml` or `rust-toolchain`, otherwise use `stable`. |
| `stable` | Use the installed stable channel for the selected host. Install stable if absent. |
| `latest` | Check the stable release manifest, including when the image already contains Rust. |
| `1.85.1` | Select that exact release. Reuse the named pin, or copy the matching minimal toolchain from a GitHub-hosted runner. |
| `1.85` | Resolve the latest patch in the 1.85 release series. |
| `beta`, `nightly` | Resolve the corresponding Rust release channel. |
| `nightly-2025-03-15` | Select the nightly for that date. The Rust project occasionally skips nightly releases. |
| `msrv` | Read `package.rust-version` from Cargo.toml, including workspace inheritance. A declaration of `1.85` tests `1.85.0`. |

A new Rust release is available as soon as the Rust project publishes its distribution. For example, if the runner has Rust 1.100.0 and upstream releases 1.100.1, `stable` keeps 1.100.0, while `latest` and `1.100.1` select the new release. When the runner image catches up, the exact pin can use the local compiler. On GitHub-hosted runners, the pin gets its own rustup metadata. Setup uses copy-on-write files on macOS and hard links for Rust-managed payloads where supported on Linux and Windows. Manage those files through rustup. Updating or removing stable preserves the named pin.

### Test a library’s minimum Rust version

```yaml
strategy:
  matrix:
    rust: [msrv, stable]
steps:
  - uses: actions/checkout@v6
  - uses: setup-rust/setup-rust@v1
    with:
      rust-version: ${{ matrix.rust }}
  - run: cargo test --locked
```

### Add components and targets

```yaml
- uses: setup-rust/setup-rust@v1
  with:
    rust-version: '1.85.1'
    components: rustfmt, clippy
    targets: wasm32-unknown-unknown
- run: cargo fmt --check
- run: cargo clippy --all-targets
- run: cargo build --target wasm32-unknown-unknown
```

The action also reads `channel`, `profile`, `components` and `targets` from a rustup toolchain file. An explicit `rust-version` overrides its channel. Components and targets from the workflow are added to the file’s lists. Set `working-directory` for a project in a subdirectory, or `toolchain-file` for an explicitly named file. Local path toolchains are unsupported.

### Windows hosts and cross-compilation

The default Windows host uses MSVC and matches the runner’s architecture. Use `targets` to add another standard library while keeping the native compiler. The cross-linker and SDK must also be present for targets that need them.

```yaml
- uses: setup-rust/setup-rust@v1
  with:
    targets: i686-pc-windows-msvc
- run: cargo build --target i686-pc-windows-msvc
```

For an x64 Windows GNU toolchain on a runner with MinGW installed, use `host: x86_64-pc-windows-gnu`. Host-qualified pins such as `1.85.1-x86_64-pc-windows-gnu` also work.

### Install tools

```yaml
- uses: setup-rust/setup-rust@v1
  with:
    tools: cargo-hack@0.6.46, cargo-nextest
- run: cargo hack check --each-feature
- run: cargo nextest run
```

| Task | Tools |
| --- | --- |
| Testing and coverage | `cargo-nextest`, `cargo-hack`, `cargo-llvm-cov` |
| Dependency and API checks | `cargo-audit`, `cargo-deny`, `cargo-semver-checks` |
| Builds and packaging | `sccache`, `cargo-binstall`, `wasm-pack`, `wasm-bindgen-cli` |
| Documentation | `mdbook` |

Tools come from their publishers’ GitHub Releases. An unversioned name selects the catalog version shipped with the action. `tool@version` selects a specific release. Each binary download requires a SHA-256 digest. Availability depends on the tool, release and native runner architecture. Set `tool-source: allow` to permit a locked crates.io build when a verified native binary is unavailable. Source builds use installed native stable Cargo when present, otherwise the selected toolchain must satisfy the tool’s minimum Rust version. `cargo-llvm-cov` also installs the toolchain’s LLVM tools component.

## Supported runners

| System | x64 runner | Oldest x64 release tested | Arm64 runner | Oldest Arm64 release tested |
| --- | --- | --- | --- | --- |
| Linux (GNU) | `ubuntu-24.04` | 1.0.0 | `ubuntu-24.04-arm` | 1.9.0 |
| macOS | `macos-15-intel` | 1.0.0 | `macos-15` | 1.49.0 |
| Windows (MSVC) | `windows-2025` | 1.2.0 | `windows-11-arm` | 1.49.0 |

Version availability depends on the upstream compiler, Cargo and standard library for the requested host. Older releases may also need period-compatible libraries and linkers. Rust 1.49 on Arm64 macOS can link with the current stable toolchain’s `ld64.lld` using `-C link-arg=-fuse-ld=<path>`. The Rust 1.0 Intel macOS test uses Xcode 16, `-C link-args=-Wl,-ld_classic -C prefer-dynamic` and the toolchain libraries on `DYLD_FALLBACK_LIBRARY_PATH`. Early Windows MSVC releases need the Visual C++ developer environment activated so rustc can locate Microsoft’s linker and libraries. Self-hosted runners need Node 24 action support, a system linker and `gpgv` for distribution downloads. Windows can use the copy of `gpgv` from Git for Windows. The action can bootstrap rustup if absent.

## Downloads and caching

Installed toolchains take priority. For an installation, setup-rust checks local distribution archives and, for immutable pins, GitHub Actions cache. Files fetched from the Rust distribution server or a fallback are verified against Rust’s signed manifest. Early monolithic releases use the detached signature on the archive. A signature or checksum mismatch stops the installation. The rustup bootstrap is pinned by SHA-256.

- `cache: false` skips the GitHub cache service. Local toolchains and verified local archives remain available.
- `mirror` accepts an additional HTTPS mirror using the Rust distribution directory layout. The primary upstream is tried first. Transient HTTP failures use bounded retries.
- The Rust CDN alternate endpoint and the [GitHub Releases mirror](https://github.com/setup-rust/builds/releases) supply fallbacks. The GitHub mirror carries selected stable releases, core native components and rustup. Set `distribution: github` to require that source for downloads. A missing mirrored file fails the step in this mode.
- For fully offline jobs, preinstall the requested toolchain and components or seed the verified files for an immutable pin. Floating release checks need network access.

## Outputs

Give the action step an `id` and use `${{ steps.rust.outputs.rust-version }}` to read the compiler release. Other outputs are `commit` (compiler commit), `host` (compiler host triple), `toolchain` (active rustup name) and `source` (`preinstalled`, `runner copy`, `cache`, `upstream`, `mirror` or `github`).

See the [benchmark suite and runner measurements](https://github.com/setup-rust/test-setup-rust) for comparisons.

## License

[MIT](LICENSE)
