#!/usr/bin/env bash
# Local builds and release targets share version metadata and flags.
set -euo pipefail
cd "$(dirname "$0")/.."
version=${VERSION:-$(git describe --tags --always --dirty 2>/dev/null || echo dev)}
revision=${GITCOMMIT:-$(git rev-parse HEAD 2>/dev/null || echo unknown)}
built=${BUILDTIME:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}
ldflags="-s -w -X main.VERSION=$version -X main.BUILDTIME=$built -X main.GITCOMMIT=$revision ${EX_LDFLAGS:-}"
export CGO_ENABLED=0
build_target() {
  echo "Building $1/$2 $version"
  GOOS="$1" GOARCH="$2" GOARM=7 go build -mod=readonly -trimpath -ldflags "$ldflags" -o "$3" ./cmd/gohttpserver
}
if [[ ${1:-} == --local ]]; then
  build_target "$(go env GOOS)" "$(go env GOARCH)" "${2:-bin/gohttpserver}"
  exit
fi

out=${DIST_DIR:-dist}
mkdir -p "$out"
# Keep the existing artifact names used by deployment scripts.
for arch in amd64 arm64 386; do
  build_target linux "$arch" "$out/gohttpserver-linux-$arch"
  build_target windows "$arch" "$out/gohttpserver-win-$arch.exe"
done
build_target linux arm "$out/gohttpserver-linux-arm"
for arch in amd64 arm64; do
  build_target darwin "$arch" "$out/gohttpserver-mac-$arch"
done
