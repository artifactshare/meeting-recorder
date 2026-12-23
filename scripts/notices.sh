#!/usr/bin/env bash
# Collects the licences of everything that is built into the app. Build the front end first.
set -euo pipefail

out=app/src-tauri/binaries/notices
case "$(uname -s)" in
  Darwin)
    target=aarch64-apple-darwin
    sha256=45520df8680978a6e7c4023ace0e3f311c73efc208cd68e5a7f4ed4822fa0349
    check=(shasum -a 256 -c)
    ;;
  *)
    target=x86_64-pc-windows-msvc
    sha256=9e2942533ef1c592c4a70bdb384cae1550a3f5fc9ae40379b6662e3d2f16fe02
    check=(sha256sum -c)
    ;;
esac

name="cargo-about-0.9.3-$target"
curl -fsSLO --retry 3 "https://github.com/EmbarkStudios/cargo-about/releases/download/0.9.3/$name.tar.gz"
echo "$sha256  $name.tar.gz" | "${check[@]}"
tar -xzf "$name.tar.gz"

mkdir -p "$out"
cp -r LICENSE THIRD_PARTY_NOTICES.md licenses app/dist/licenses.md "$out/"
mv "$out/licenses.md" "$out/npm-packages.md"
# --locked also keeps it offline, and the build fetched only the crates of this system.
cargo fetch --locked
"./$name/cargo-about" generate --fail --workspace --locked about.hbs -o "$out/rust-crates.md"
