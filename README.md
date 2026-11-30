<h1 align="center">Setup Rust in GitHub Actions</h1>

<p align="center">
  <a href="https://github.com/setup-rust/setup-rust/actions/workflows/ci.yml"><img alt="GitHub Actions status" src="https://github.com/setup-rust/setup-rust/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/setup-rust/setup-rust/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/setup-rust/setup-rust"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-428f7e.svg"></a>
</p>

Set up Rust with the components, compilation targets and Cargo tools you need to build and test your project in GitHub Actions. Use the runner’s pre-installed Rust, specify a particular version, or use the toolchain file from your repository.

## Contents

- [OS/Platform Support](#cloud-osplatform-support)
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
- [Versioning](#bookmark-versioning)
- [License](#scroll-license)

## :cloud: OS/Platform Support

### GitHub-Hosted Runners

| Virtual environment | Architecture | Workflow label | Pre-installed Rust¹ | Oldest Rust tested |
| --- | --- | --- | --- | --- |
| Ubuntu 24.04 | x86_64 | `ubuntu-24.04` | 1.100.0 | 1.0.0 |
| Ubuntu 24.04 | Arm64 | `ubuntu-24.04-arm` | 1.100.0 | 1.9.0 |
| macOS Sequoia 15 | x86_64 | `macos-15-intel` | 1.98.0 | 1.0.0 |
| macOS Sequoia 15 | Arm64 | `macos-15` | 1.100.0 | 1.49.0 |
| Windows Server 2025 | x64 | `windows-2025` | 1.100.0 | 1.2.0 |
| Windows 11 | Arm64 | `windows-11-arm` | 1.100.0 | 1.49.0 |

¹ Pre-installed versions were checked on November 30, 2026. GitHub updates its runner images regularly. See the [runner inventories and setup times](https://github.com/setup-rust/test-setup-rust).

### Self-Hosted Runners

Use an x64 or Arm64 runner that supports Node 24 actions. Install a system linker for your target and `gpgv` to verify Rust downloads. On Windows, Git for Windows includes `gpgv`. The action sets up rustup if it is missing.

## :tada: Rust Support

Specify the Rust version using the `rust-version` input.

| `rust-version` | Rust version to set up |
| --- | --- |
| `stable` | The runner’s pre-installed stable version. If stable is missing, install it. |
| `latest` | The latest stable release, including a new release that is not yet on the runner. |
| `1.85` | The latest patch release in the 1.85 series. |
| `1.85.1` | Rust 1.85.1. You can use both `cargo test` and `cargo +1.85.1 test` in later steps. |
| `msrv` | The minimum supported Rust version declared in `Cargo.toml`, including an inherited workspace value. A declaration of `1.85` selects `1.85.0`. |
| `beta`, `nightly` | The current beta or nightly release. |
| `nightly-2025-03-15` | The nightly build published on that date. |

If you omit `rust-version`, the action reads `rust-toolchain.toml` or `rust-toolchain` from your project. If neither file exists, it uses `stable`.

> [!NOTE]
> To test a new Rust release as soon as it is published, specify `latest` or its exact version. To use the runner’s stable compiler without a network request, specify `stable`.

## :heavy_plus_sign: Component and Target Support

Use `components` to add tools distributed with Rust, such as rustfmt and Clippy. Use `targets` to add the standard library for another compilation target. Both inputs accept comma-separated lists.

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

You can also specify `channel`, `profile`, `components` and `targets` in `rust-toolchain.toml`. Components and targets specified in the workflow are added to those in the file. Some targets require a separate linker or SDK.

## :wrench: Tools Support

Specify Cargo tools using the `tools` input. Use a comma-separated list to set up multiple tools. To select a particular version, use `tool@version`.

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

By default, the action uses the tool version listed for that release of setup-rust. Binary availability depends on the tool and runner architecture. Specify `tool-source: allow` to allow a build from crates.io when a binary is unavailable. Selecting `cargo-llvm-cov` also installs the LLVM tools component.

<a id="usage"></a>

## :memo: Usage

### Inputs

Specify inputs under `with`. All inputs are optional.

| Input | Description |
| --- | --- |
| `rust-version` | Specify the Rust version. This takes precedence over the channel in your toolchain file. |
| `toolchain-file` | Specify a toolchain file. For example, `ci/rust-toolchain.toml`. Use a release channel or version in the file. |
| `working-directory` | Specify the directory containing your project’s toolchain file and `Cargo.toml`. Defaults to `.`. |
| `host` | Specify the platform that runs the compiler. Defaults to the runner’s native host. |
| `components` | Specify rustup components. For example, `clippy, rustfmt`. |
| `targets` | Specify compilation targets. For example, `wasm32-unknown-unknown`. |
| `tools` | Specify Cargo tools. For example, `cargo-nextest, cargo-hack@0.6.46`. |
| `tool-source` | Use `binary` (default) or `allow` to permit a source build. |
| `cache` | Set to `false` to skip the GitHub Actions cache for Rust downloads. Defaults to `true`. |
| `distribution` | Use `auto` (default) or `github` to download Rust from the GitHub Releases mirror. |
| `mirror` | Specify an additional HTTPS mirror that follows the Rust distribution layout. |
| `github-token` | Specify the GitHub token for Cargo tool release lookups. Defaults to the workflow token. |

### Outputs

Give the setup step an `id` to use its outputs in later steps.

| Output | Description |
| --- | --- |
| `rust-version` | Rust compiler version. |
| `commit` | Rust compiler commit. |
| `host` | Compiler host triple. |
| `toolchain` | Active rustup toolchain name. |
| `source` | Where the toolchain came from. Possible values are `preinstalled`, `runner copy`, `cache`, `upstream`, `mirror` and `github`. |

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

> Set up Rust and test a Cargo project.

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

> Test a library on its minimum supported Rust version and on stable Rust.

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

> Build a 32-bit Windows executable using the native MSVC compiler.

```yaml
- name: Setup Rust with the 32-bit Windows target
  uses: setup-rust/setup-rust@v1
  with:
    targets: i686-pc-windows-msvc

- name: Build for 32-bit Windows
  run: cargo build --target i686-pc-windows-msvc
```

For GNU on an x64 Windows runner with MinGW installed, specify `host: x86_64-pc-windows-gnu`. You can also specify the host in a pin, such as `rust-version: '1.85.1-x86_64-pc-windows-gnu'`.

### Cache and Mirror Setup

The action reuses an installed toolchain when it satisfies your request. For exact releases and dated nightlies, GitHub Actions can also cache verified downloads between jobs. Set `cache: false` to disable that cache.

If the Rust distribution server is unavailable, the action can use fallback sources. To download a mirrored release directly from GitHub, specify `distribution: github`. Check the [available releases, hosts and components](https://github.com/setup-rust/builds/releases).

```yaml
- name: Setup Rust from GitHub Releases
  uses: setup-rust/setup-rust@v1
  with:
    rust-version: '1.85.1'
    distribution: github
```

## :bookmark: Versioning

Use `setup-rust/setup-rust@v1` for updates within v1. To use a particular action release, specify its tag or full commit SHA. The `rust-version` input selects the compiler independently. See the [releases](https://github.com/setup-rust/setup-rust/releases).

## :scroll: License

Setup Rust is available under the [MIT license](LICENSE).
