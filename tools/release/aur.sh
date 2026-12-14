#!/usr/bin/env bash
set -euo pipefail
tag=$1
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-(alpha|beta|rc)\.[0-9]+)?$ ]] || exit 1
version=${tag#v}
pkgver=${version/-/}
if [[ -n ${2:-} && $(vercmp "$pkgver" "$2") -le 0 ]]; then
  echo "Skipping $tag because AUR already has $2"
  exit 0
fi

image="Corral-$version-x86_64.AppImage"
hash=$(sha256sum "$image" | cut -d' ' -f1)
grep -Fx -- "$hash  $image" SHA256SUMS.txt
license=$(sha256sum "LICENSE-$tag" | cut -d' ' -f1)
desktop=$(sha256sum corral.desktop | cut -d' ' -f1)
sed -i -e "s/^pkgver=.*/pkgver=$pkgver/" -e "s/^_tag=.*/_tag=$tag/" \
  -e 's/^pkgrel=.*/pkgrel=1/' \
  -e "/^sha256sums=(/,/)/c sha256sums=('$hash' '$license' '$desktop')" PKGBUILD
makepkg --nodeps --noconfirm
makepkg --printsrcinfo > .SRCINFO
