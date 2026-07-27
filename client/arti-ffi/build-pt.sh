#!/usr/bin/env bash
# =====================================================================================
# Build lyrebird (obfs4) as an ANDROID-EXECUTABLE pluggable transport for the Arti backend.
# =====================================================================================
# WHY A SEPARATE BINARY AT ALL:
#   Arti does not implement obfs4 in-process. tor-ptmgr (arti-client feature `pt-client`) speaks
#   the Tor managed-PT stdio protocol to an EXTERNAL PROCESS. The incumbent C-tor path uses
#   IPtProxy, which is a gomobile JNI *library* — callable, but NOT exec'able — so it cannot serve
#   Arti. Hence a real lyrebird executable.
#
# WHY THE OUTPUT IS NAMED lib*.so (it is an EXECUTABLE, not a library):
#   Android has blocked exec() from app-data directories since API 29 (W^X). The one directory that
#   stays executable is nativeLibraryDir, and the packager only puts a file there if it is in
#   jniLibs/<abi>/ and matches lib*.so. So the PT binary is *named* like a shared object purely to
#   inherit that exec permission. This is the same trick Orbot and Tor Browser Android use.
#   It also requires the APK to EXTRACT native libs (extractNativeLibs=true). STIQ already gets
#   this: app/build.gradle deliberately leaves useLegacyPackaging at its default (see the comment
#   about download bytes over Tor), so libs are compressed AND extracted at install time.
#
# ── VERIFIED 2026-07-27 on this host ────────────────────────────────────────────────────────────
#   Output: libLyrebird.so, 16.54 MB, ELF64 / Type: DYN / AArch64  (DYN = PIE, which Android
#   requires; an EXEC-type binary is rejected outright).
# =====================================================================================
set -euo pipefail

# Go is NOT on PATH on this machine (see the stiq-relay-go-build-env memory).
GO_BIN="${GO_BIN:-/d/tools/go/bin}"
export PATH="$GO_BIN:$PATH"

: "${ANDROID_NDK_HOME:?set ANDROID_NDK_HOME (e.g. D:/Programs/ndk/27.2.12479018)}"
NDK_BIN="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/windows-x86_64/bin"
[[ -d "$NDK_BIN" ]] || NDK_BIN="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
JNILIBS="$HERE/../android/app/src/main/jniLibs"
WORK="${WORK:-/tmp/lyrebuild}"
PKG="gitlab.torproject.org/tpo/anti-censorship/pluggable-transports/lyrebird/cmd/lyrebird"

mkdir -p "$WORK" "$JNILIBS/arm64-v8a" "$JNILIBS/armeabi-v7a"
cd "$WORK"
[[ -f go.mod ]] || go mod init stiqpt
go get "$PKG@latest"

build_abi() {
  local abi="$1" goarch="$2" cc="$3"
  echo ">> $abi ($goarch)…"
  # -checklinkname=0 IS REQUIRED. lyrebird pulls github.com/wlynxg/anet, which reaches into the
  # runtime with //go:linkname against net.zoneCache. Go 1.23+ rejects that by default and the
  # build dies with:  link: github.com/wlynxg/anet: invalid reference to net.zoneCache
  # Verified on go1.26.4 — without this flag the build FAILS; with it, it links clean.
  #
  # -buildmode=pie is mandatory (Android refuses non-PIE executables). Verify afterwards that
  # readelf reports Type: DYN, not EXEC.
  GOOS=android GOARCH="$goarch" CGO_ENABLED=1 CC="$NDK_BIN/$cc" \
    go build -buildmode=pie -trimpath \
      -ldflags="-s -w -checklinkname=0" \
      -o "$JNILIBS/$abi/libLyrebird.so" "$PKG"

  local t
  t="$("$NDK_BIN/llvm-readelf.exe" -h "$JNILIBS/$abi/libLyrebird.so" 2>/dev/null | awk '/Type:/{print $2}')"
  if [[ "$t" != "DYN" ]]; then
    echo "!! $abi: ELF Type=$t — Android requires DYN (PIE). Refusing to ship." >&2
    exit 1
  fi
  echo "   $abi OK — $(wc -c < "$JNILIBS/$abi/libLyrebird.so") bytes, Type=DYN"
}

# API 21 clang covers minSdk 24 (android/build.gradle → minSdkVersion = 24).
build_abi arm64-v8a  arm64 aarch64-linux-android21-clang.cmd
build_abi armeabi-v7a arm  armv7a-linux-androideabi21-clang.cmd

echo
echo ">> Done. StiqArtiModule must pass the ABSOLUTE path of this binary to Arti's PT config:"
echo "     applicationInfo.nativeLibraryDir + \"/libLyrebird.so\""
echo "   Do NOT copy it into filesDir first — that directory is not executable."
