<h1 align="center">Setup Rust in GitHub Actions</h1>

<p align="center">
  <a href="https://github.com/setup-rust/setup-rust/actions/workflows/ci.yml"><img alt="GitHub Actions status" src="https://github.com/setup-rust/setup-rust/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/setup-rust/setup-rust/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/setup-rust/setup-rust"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-428f7e.svg"></a>
</p>

Set up Rust on Linux, macOS and Windows in GitHub Actions. Use your project’s toolchain file or choose a Rust version in your workflow. Add components, compilation targets and Cargo tools as needed. [Basic setup](#basic-setup) · [Test multiple Rust versions](#matrix-setup) · [Example workflows](#examples)

## Contents

- [OS/Platform Support](#cloud-osplatform-support)
  - [GitHub-Hosted Runners](#github-hosted-runners)
  - [Self-Hosted Runners](#self-hosted-runners)
- [Rust Support](#tada-rust-support)
- [Component and Target Support](#heavy_plus_sign-component-and-target-support)
- [Tools Support](#wrench-tools-support)
- [Usage](#memo-usage)
  - [Inputs](#inputs)
  - [Outputs](#outputs)
  - [Basic Setup](#basic-setup)
  - [Matrix Setup](#matrix-setup)
  - [Windows Setup](#windows-setup)
  - [Cache and Mirror Setup](#cache-and-mirror-setup)
  - [Examples](#examples)
- [Versioning](#bookmark-versioning)
- [License](#scroll-license)

## :cloud: OS/Platform Support

### GitHub-Hosted Runners

Set `runs-on` to the label for your OS and architecture.

| Environment | x64 workflow labels | Arm64 workflow labels |
| --- | --- | --- |
| Ubuntu Slim | `ubuntu-slim` | — |
| Ubuntu 22.04 | `ubuntu-22.04` | `ubuntu-22.04-arm` |
| Ubuntu 24.04 | `ubuntu-24.04` | `ubuntu-24.04-arm` |
| Ubuntu 26.04 | `ubuntu-26.04` | `ubuntu-26.04-arm` |
| macOS 15 | `macos-15-intel` | `macos-15` |
| macOS 26 | `macos-26-intel` | `macos-26` |
| Xcode 27 | — | `xcode-27` |
| Windows Server 2022 | `windows-2022` | — |
| Windows Server 2025 | `windows-2025`, `windows-2025-vs2026` | — |
| Windows 11 | — | `windows-11-arm`, `windows-11-vs2026-arm` |

Use `ubuntu-latest`, `macos-latest` or `windows-latest` to follow GitHub’s default image for that OS.

### Self-Hosted Runners

Select an x64 or Arm64 runner that supports Node 24 actions, for example `runs-on: [self-hosted, linux, ARM64]`. On a clean runner, setup-rust installs the compiler and native linker. A fresh install needs network access and a writable home directory.

For container jobs, supported images include Ubuntu 22.04, Debian 11 and 12 slim, Rocky Linux 9 and Alpine 3.24. To keep installed toolchains between jobs, persist the Cargo and rustup home directories (`CARGO_HOME` and `RUSTUP_HOME`).

## :tada: Rust Support

Check out your repository before the setup step to use its `rust-toolchain.toml` or `rust-toolchain` file. With no toolchain file, the default is `stable`. To choose a different compiler for a job, set `rust-version` under `with`.

| `rust-version` | Rust version to set up |
| --- | --- |
| `stable` | Reuse the runner’s stable compiler, or install stable on a clean runner. |
| `latest` | Use the latest stable release from the Rust project, even when the runner has an older version. |
| `1.85` | The latest patch release in the 1.85 series. |
| `1.85.1` | Pin Rust to this exact release. Run `cargo test` or `cargo +1.85.1 test` in later steps. |
| `msrv` | Test the minimum Rust version declared in your package or workspace `Cargo.toml`. For example, `rust-version = "1.85"` selects 1.85.0. |
| `beta`, `nightly` | The current beta or nightly release. |
| `nightly-2025-03-15` | The nightly build published on that date. |

## :heavy_plus_sign: Component and Target Support

With `nightly`, setup-rust can use an earlier nightly from the previous 21 days when a requested component or target is unavailable. Use a dated nightly to require a specific build.

Use `components` for Rust tools such as Clippy and rustfmt. Use `targets` to build for platforms such as WebAssembly. Separate multiple values with commas.

```yaml
- name: Setup Rust with Clippy and a WebAssembly target
  uses: setup-rust/setup-rust@v1
  with:
    components: clippy, rustfmt
    targets: wasm32-unknown-unknown

- name: Check formatting
  run: cargo fmt --check

- name: Check with Clippy
  run: cargo clippy --all-targets

- name: Build for WebAssembly
  run: cargo build --target wasm32-unknown-unknown
```

To share settings between local development and CI, put `channel`, `profile`, `components` and `targets` in `rust-toolchain.toml`. You can add extra components or targets for a job under `with`. When cross-compiling, install any linker or SDK required by the target.

## :wrench: Tools Support

List Cargo tools under `tools`, separated by commas. Use a tool name for the version provided by setup-rust, or `tool@version` to pin it.

| Task | Supported tools |
| --- | --- |
| Testing and coverage | `cargo-hack`, `cargo-nextest`, `cargo-llvm-cov` |
| Dependency and API checks | `cargo-audit`, `cargo-deny`, `cargo-semver-checks` |
| Builds and packaging | `cargo-binstall`, `sccache`, `wasm-bindgen-cli`, `wasm-pack` |
| Documentation | `mdbook` |

```yaml
- name: Setup Rust with Cargo tools
  uses: setup-rust/setup-rust@v1
  with:
    tools: cargo-hack@0.6.46, cargo-nextest

- name: Check each feature
  run: cargo hack check --each-feature

- name: Run tests
  run: cargo nextest run
```

If a tool has no prebuilt binary for your runner, set `tool-source: allow` to build it from crates.io. For coverage, adding `cargo-llvm-cov` to `tools` also sets up the LLVM tools it needs.

<a id="usage"></a>

## :memo: Usage

### Inputs

All inputs are optional. Set them under `with` in the setup step.

| Input | Description |
| --- | --- |
| `rust-version` | Rust version or channel for this job. Overrides the channel in your toolchain file. |
| `toolchain-file` | Path to a toolchain file, such as `ci/rust-toolchain.toml`, relative to `working-directory`. |
| `working-directory` | Project directory to search for the toolchain file and `Cargo.toml`. Defaults to `.`. |
| `host` | Platform that runs the compiler, such as `x86_64-pc-windows-gnu`. Defaults to the runner’s native host. |
| `components` | Rust components to add, such as `clippy, rustfmt`. |
| `targets` | Platforms to compile for, such as `wasm32-unknown-unknown`. |
| `tools` | Cargo tools to install, such as `cargo-nextest, cargo-hack@0.6.46`. |
| `tool-source` | Use prebuilt binaries (`binary`, the default) or permit a source build (`allow`). |
| `cache` | Cache Rust downloads between jobs. Defaults to `true`. |
| `distribution` | Use Rust’s servers with fallback mirrors (`auto`, the default) or the GitHub Releases mirror (`github`). |
| `mirror` | Additional HTTPS mirror with the Rust distribution layout. |
| `github-token` | Token for GitHub release lookups when installing Cargo tools. Defaults to the workflow token. |

### Outputs

Give the setup step an `id`, then use `steps.<id>.outputs.rust-version` to get the compiler version in a later step.

| Output | Description |
| --- | --- |
| `rust-version` | Rust compiler version. |
| `commit` | Rust compiler commit. |
| `host` | Compiler host triple. |
| `toolchain` | Active rustup toolchain name. |
| `source` | One of `preinstalled`, `runner copy`, `cache`, `upstream`, `mirror` or `github`. |

```yaml
- name: Setup Rust
  id: rust
  uses: setup-rust/setup-rust@v1

- name: Print Rust version
  env:
    RUST_VERSION: ${{ steps.rust.outputs.rust-version }}
  run: echo "Rust $RUST_VERSION"
  shell: bash
```

### Basic Setup

Save this workflow as `.github/workflows/test.yml` to run `cargo test` on pushes and pull requests.

```yaml
name: Test
on: [push, pull_request]
permissions:
  contents: read

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v6

      - name: Setup Rust
        uses: setup-rust/setup-rust@v1

      - name: Run tests
        run: cargo test
```

### Matrix Setup

Use `[msrv, stable]` to test your library on its declared minimum Rust version and the runner’s stable compiler. Use `[msrv, latest]` to include the newest stable release.

```yaml
jobs:
  test:
    runs-on: ${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-24.04, macos-15, windows-2025]
        rust: [msrv, stable]
    steps:
      - name: Checkout
        uses: actions/checkout@v6

      - name: Setup Rust
        uses: setup-rust/setup-rust@v1
        with:
          rust-version: ${{ matrix.rust }}

      - name: Run tests
        run: cargo test
```

### Windows Setup

Windows uses MSVC by default. To build a 32-bit executable on a 64-bit runner, add the 32-bit target and pass it to Cargo.

```yaml
- name: Setup Rust with the 32-bit Windows target
  uses: setup-rust/setup-rust@v1
  with:
    targets: i686-pc-windows-msvc

- name: Build for 32-bit Windows
  run: cargo build --target i686-pc-windows-msvc
```

On self-hosted Windows runners, setup-rust accepts Microsoft’s license terms when it downloads missing MSVC runtime and Windows SDK libraries. [Microsoft license terms](https://visualstudio.microsoft.com/license-terms/)

For a GNU toolchain on x64 Windows, set `host: x86_64-pc-windows-gnu`. To pin the compiler and host together, use `rust-version: '1.85.1-x86_64-pc-windows-gnu'`.

### Cache and Mirror Setup

Exact Rust releases and dated nightlies use the GitHub Actions cache for downloads. Set `cache: false` to skip that cache and still reuse matching toolchains on the runner.

If Rust’s distribution server is unavailable, setup-rust tries fallback mirrors. To add your own mirror, set `mirror` to its HTTPS URL. To download a mirrored release directly from GitHub, set `distribution: github`. [Available releases, hosts and components](https://github.com/setup-rust/builds/releases)

```yaml
- name: Setup Rust from GitHub Releases
  uses: setup-rust/setup-rust@v1
  with:
    rust-version: '1.85.1'
    distribution: github
```

### Examples

Copy a workflow into your project's `.github/workflows/` directory to run it on pushes and pull requests.

| Project or task | Runs on | Workflow |
| --- | --- | --- |
| Axum with PostgreSQL and SQLx integration tests | Ubuntu | [axum-postgres.yml](./examples/axum-postgres.yml) |
| Cargo library with feature checks on MSRV and stable | Ubuntu | [cargo-library.yml](./examples/cargo-library.yml) |
| Cargo workspace with rustfmt, Clippy and tests | Ubuntu, macOS, Windows | [cargo-workspace.yml](./examples/cargo-workspace.yml) |
| Clap command-line application | Ubuntu, macOS, Windows | [clap.yml](./examples/clap.yml) |
| Code coverage with an LCOV report | Ubuntu | [coverage.yml](./examples/coverage.yml) |
| mdBook documentation with downloadable HTML | Ubuntu | [mdbook.yml](./examples/mdbook.yml) |
| PyO3 extension built with maturin and tested with pytest | Ubuntu, macOS, Windows | [pyo3.yml](./examples/pyo3.yml) |
| WebAssembly browser package built with wasm-pack | Ubuntu | [wasm-pack.yml](./examples/wasm-pack.yml) |

For the library workflow, declare `rust-version` in `Cargo.toml`. The Axum workflow starts PostgreSQL for tests and uses offline metadata for SQLx query macros. If you use those macros, commit the `.sqlx/` directory generated by `cargo sqlx prepare`.

## :bookmark: Versioning

Use `setup-rust/setup-rust@v1` to receive updates within v1, or pin the action to a release tag or full commit SHA. Set `rust-version` to choose the Rust compiler. [Action releases](https://github.com/setup-rust/setup-rust/releases)

## :scroll: License

Setup Rust is available under the [MIT license](LICENSE).
