#!/bin/sh
set -eu

host=$(CDPATH= cd -- "$(dirname -- "$0")/../host" && pwd)
cd "$host"
pnpm icons:generate
release="$(dirname "$host")/release"
version=$(node -p 'require("./package.json").version')
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT

electron-builder --linux dir --x64 "$@" "-c.directories.output=$stage/build"
root="$stage/deb"
install -d "$root/DEBIAN" "$root/opt/reflex" "$root/usr/bin" "$root/usr/share/applications"
cp -a "$stage/build/linux-unpacked/." "$root/opt/reflex/"
install -D "build/icons/256x256.png" "$root/usr/share/icons/hicolor/256x256/apps/reflex.png"
chmod 4755 "$root/opt/reflex/chrome-sandbox"
ln -s /opt/reflex/reflex-desktop-host "$root/usr/bin/reflex"

cat > "$root/DEBIAN/control" <<EOF
Package: reflex-desktop-host
Version: $version
Architecture: amd64
Section: net
Priority: optional
Maintainer: Reflex Developers
Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libxss1, libxtst6, libatspi2.0-0 | libatspi2.0-0t64, libasound2 | libasound2t64, libgbm1, libxfixes3, python3, xdg-utils, xdotool
Description: Reflex remote desktop streaming and control
EOF

cat > "$root/usr/share/applications/reflex.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Reflex
Exec=reflex
Terminal=false
Categories=Network;RemoteAccess;
Icon=reflex
EOF

mkdir -p "$release"
dpkg-deb --root-owner-group --build "$root" "$release/Reflex-$version-linux-amd64.deb"
