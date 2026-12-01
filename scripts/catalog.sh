#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
stage=$(mktemp -d "$root/src/.catalog.XXXXXX")
trap 'rm -rf "$stage"' EXIT
origin=https://static.rust-lang.org
hosts=(x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu x86_64-unknown-linux-musl aarch64-unknown-linux-musl x86_64-apple-darwin aarch64-apple-darwin x86_64-pc-windows-msvc aarch64-pc-windows-msvc)

fetch() {
  curl --proto '=https' --proto-redir '=https' --fail --silent --show-error --location --retry 2 "$1"
}

pick_asset() {
  jq -r --arg host "$1" '
    ([$host] + (if $host | endswith("-gnu") then [$host | sub("-gnu$"; "-musl")]
      elif $host | endswith("-darwin") then ["universal-apple-darwin"] else [] end)) as $triples
    | [.assets[] as $asset | $triples | to_entries[] | . as $triple | $asset
      | select(.name | contains($triple.value))
      | select(.name | test("\\.(zip|tgz|tar\\.gz)$"))
      | select(.name | (contains(".full.") or startswith("sccache-dist-")) | not)
      | {asset: ., rank: $triple.key, prefer: ((.name | endswith(".zip")) == ($host | contains("windows")))}]
    | sort_by(.rank, (.prefer | not), .asset.name) | first.asset // empty
    | [.name, (.digest // "-"), .browser_download_url] | @tsv' "$2"
}

jq -er 'to_entries[] | [.key, .value.repo] | @tsv' "$root/src/catalog.json" > "$stage/repos"
while IFS=$'\t' read -r tool repo; do
  gh api "repos/$repo/releases/latest" > "$stage/release"
  tag=$(jq -er '.tag_name' "$stage/release")
  [[ $tag =~ ([0-9]+\.[0-9]+\.[0-9]+[[:alnum:].+-]*)$ ]] || { echo "Invalid release tag $tag" >&2; exit 1; }
  version=${BASH_REMATCH[1]}
  : > "$stage/assets"
  for host in "${hosts[@]}"; do
    asset=$(pick_asset "$host" "$stage/release")
    [[ -n $asset ]] || continue
    IFS=$'\t' read -r name digest url <<< "$asset"
    sha=${digest#sha256:}
    if [[ ! $sha =~ ^[[:xdigit:]]{64}$ ]]; then
      sha=$(fetch "$url" | sha256sum | cut -d' ' -f1)
    fi
    jq -cn --arg host "$host" --arg name "$name" --arg sha "$sha" \
      '{($host): {name:$name, sha256:$sha}}' >> "$stage/assets"
  done
  jq -cs --arg tool "$tool" --arg repo "$repo" --arg tag "$tag" --arg version "$version" \
    '{($tool): {repo:$repo, tag:$tag, version:$version, assets:(add // {})}}' "$stage/assets" >> "$stage/tools"
done < "$stage/repos"

release=$(fetch "$origin/rustup/release-stable.toml" | tr -d "'\"" | sed -nE 's/^version[[:space:]]*=[[:space:]]*([0-9.]+)[[:space:]]*$/\1/p')
[[ $release =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid rustup release" >&2; exit 1; }
for host in "${hosts[@]}"; do
  path="/rustup/archive/$release/$host/rustup-init"
  if [[ $host == *-windows-* ]]; then path+=.exe; fi
  sha=$(fetch "$origin$path.sha256" | awk 'NR == 1 {print $1}')
  [[ $sha =~ ^[[:xdigit:]]{64}$ ]] || { echo "Invalid checksum for $host" >&2; exit 1; }
  jq -cn --arg host "$host" --arg path "$path" --arg sha "$sha" \
    '{($host): {path:$path, sha256:$sha}}' >> "$stage/bootstraps"
done
jq -esS 'add' "$stage/tools" > "$stage/catalog.json"
jq -esS 'add' "$stage/bootstraps" > "$stage/bootstrap.json"
mv "$stage/catalog.json" "$stage/bootstrap.json" "$root/src/"
