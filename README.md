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

Use `setup-rust/setup-rust@main` for the expanded runner support below. Each listed label passed with its default Rust toolchain and with Rust 1.85.1.

| Environment | x64 workflow labels | Arm64 workflow labels |
| --- | --- | --- |
| Ubuntu Slim | `ubuntu-slim` | — |
| Ubuntu 22.04 | `ubuntu-22.04` | `ubuntu-22.04-arm` |
| Ubuntu 24.04 | `ubuntu-24.04` | `ubuntu-24.04-arm` |
| Ubuntu 26.04 | `ubuntu-26.04`, `ubuntu-latest` | `ubuntu-26.04-arm` |
| macOS 15 | `macos-15-intel` | `macos-15` |
| macOS 26 | `macos-26-intel` | `macos-26`, `macos-latest` |
| Xcode 27 | — | `xcode-27` |
| Windows Server 2022 | `windows-2022` | — |
| Windows Server 2025 | `windows-2025`, `windows-2025-vs2026`, `windows-latest` | — |
| Windows 11 | — | `windows-11-arm`, `windows-11-vs2026-arm` |

On December 1, 2026, the Intel macOS images supplied Rust 1.98.0. Ubuntu Slim had no pre-installed stable compiler, so setup-rust installed 1.100.1. All other labels supplied 1.100.0. GitHub updates these images regularly. [Runner inventories and test results](https://github.com/setup-rust/test-setup-rust/blob/main/results/2026-12-01/runner-compatibility.md)

### Self-Hosted Runners

Use `setup-rust/setup-rust@main` on x64 or Arm64 runners that can run Node 24 actions. Start with a clean runner or keep an existing Rust installation. The action supplies rustup, the requested compiler and a native linker when needed. The first install needs network access and a writable home directory. To reuse downloads and toolchains between jobs, preserve `CARGO_HOME` and `RUSTUP_HOME`.

Native compilation passed on Ubuntu 22.04, Debian 11 and 12 slim, Rocky Linux 9 and Alpine 3.24 containers on both architectures. Separate jobs ran on registered, unprivileged Ubuntu self-hosted runners on x64 and Arm64. The macOS and Windows linker checks ran on GitHub-hosted machines with the fallback linker selected. [Container and linker results](https://github.com/setup-rust/test-setup-rust/blob/main/results/2026-12-01/runner-compatibility.md#containers-and-native-linkers)

## :tada: Rust Support

Specify the Rust version using the `rust-version` input. The oldest releases tested on Ubuntu 24.04 are 1.0.0 on x64 and 1.9.0 on Arm64. On macOS 15 they are 1.0.0 on Intel and 1.49.0 on Arm64. Windows Server 2025 x64 was tested with 1.2.0 and Windows 11 Arm64 with 1.49.0.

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

On a self-hosted Windows runner, the `main` version can install the MSVC runtime and Windows SDK libraries for native Rust builds. The automatic download accepts Microsoft’s license terms. [Microsoft license directory](https://visualstudio.microsoft.com/license-terms/)

For GNU on an x64 Windows runner, specify `host: x86_64-pc-windows-gnu`. You can also specify the host in a pin, such as `rust-version: '1.85.1-x86_64-pc-windows-gnu'`.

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
