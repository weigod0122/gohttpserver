#!/bin/bash -

set -eu

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT_DIR"
mkdir -p dist

BASE_VERSION=$(git describe --abbrev=0 --tags 2>/dev/null || true)
if [[ -z "$BASE_VERSION" ]]
then
	VERSION="dev"
else
	VERSION="$BASE_VERSION"
	REVCNT=$(git rev-list --count HEAD)
	DEVCNT=$(git rev-list --count "$BASE_VERSION")
	if test "$REVCNT" != "$DEVCNT"
	then
		VERSION="$VERSION.dev$((REVCNT - DEVCNT))"
	fi
fi
echo "VER: $VERSION"

GITCOMMIT=$(git rev-parse HEAD)
BUILDTIME=$(date -u +%Y/%m/%d-%H:%M:%S)

LDFLAGS="-X main.VERSION=$VERSION -X main.BUILDTIME=$BUILDTIME -X main.GITCOMMIT=$GITCOMMIT"
if [[ -n "${EX_LDFLAGS:-""}" ]]
then
	LDFLAGS="$LDFLAGS $EX_LDFLAGS"
fi

build() {
	echo "$1 $2 ..."
	GOOS=$1 GOARCH=$2 go build \
		-ldflags "$LDFLAGS" \
		-o dist/gohttpserver-${3:-""} \
		./cmd/gohttpserver
}

build linux arm linux-arm
build darwin amd64 mac-amd64
build linux amd64 linux-amd64
build linux 386 linux-386
build windows amd64 win-amd64.exe
