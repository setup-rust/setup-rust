"""Refresh the released Cargo tool binaries and rustup bootstraps."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlopen
import hashlib
import json
import subprocess
import tomllib

ROOT = Path(__file__).resolve().parents[1]
HOSTS = [arch + '-' + os for os in ['unknown-linux-gnu', 'apple-darwin', 'pc-windows-msvc']
         for arch in ['x86_64', 'aarch64']]
REPOS = {
    'cargo-nextest': 'nextest-rs/nextest', 'cargo-llvm-cov': 'taiki-e/cargo-llvm-cov',
    'cargo-hack': 'taiki-e/cargo-hack', 'sccache': 'mozilla/sccache',
    'cargo-binstall': 'cargo-bins/cargo-binstall', 'wasm-pack': 'wasm-bindgen/wasm-pack',
    'cargo-audit': 'rustsec/rustsec', 'cargo-deny': 'EmbarkStudios/cargo-deny',
    'cargo-semver-checks': 'obi1kenobi/cargo-semver-checks', 'mdbook': 'rust-lang/mdBook',
    'wasm-bindgen-cli': 'wasm-bindgen/wasm-bindgen',
}

def fetch(url):
    return subprocess.check_output(['curl','--fail','--silent','--show-error','--location','--retry','2',url])

def write(name,data):
    (ROOT/'src'/name).write_text(json.dumps(data,indent=2,sort_keys=True)+'\n')

def tool(item):
    name, repo = item
    release=json.loads(subprocess.check_output(['gh','api','repos/'+repo+'/releases/latest']))
    tag=release['tag_name']
    import re
    version=re.search(r'(\d+\.\d+\.\d+.*)$',tag).group(1)
    assets={}
    for host in HOSTS:
        triples=[host]
        if host.endswith('linux-gnu'): triples.append(host.replace('linux-gnu','linux-musl'))
        if host.endswith('darwin'): triples.append('universal-apple-darwin')
        for triple in triples:
            candidates=[a for a in release['assets'] if triple in a['name'] and a['name'].endswith(('.zip','.tgz','.tar.gz')) and '.full.' not in a['name'] and not a['name'].startswith('sccache-dist-')]
            if not candidates: continue
            candidates.sort(key=lambda a:(not a['name'].endswith('.zip') if 'windows' in host else a['name'].endswith('.zip'),a['name']))
            asset=candidates[0]
            digest=asset.get('digest') or ''
            if not digest.startswith('sha256:'):
                digest='sha256:'+hashlib.sha256(fetch(asset['browser_download_url'])).hexdigest()
            assets[host]={'name':asset['name'],'sha256':digest[7:]}
            break
    return name,{'repo':repo,'tag':tag,'version':version,'assets':assets}

if __name__=='__main__':
    with ThreadPoolExecutor(4) as ex:
        write('catalog.json',dict(ex.map(tool,REPOS.items())))
    version=tomllib.loads(fetch('https://static.rust-lang.org/rustup/release-stable.toml').decode())['version']
    def bootstrap(host):
        path='/rustup/archive/'+version+'/'+host+'/rustup-init'+('.exe' if 'windows' in host else '')
        return host,{'path':path,'sha256':fetch('https://static.rust-lang.org'+path+'.sha256').decode().split()[0]}
    with ThreadPoolExecutor(4) as ex: write('bootstrap.json',dict(ex.map(bootstrap,HOSTS)))
