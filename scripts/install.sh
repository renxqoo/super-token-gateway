#!/usr/bin/env sh
set -eu

REPO="${STG_REPO:-renxqoo/super-token-gateway}"
VERSION="${STG_VERSION:-}"
FLAVOR="${STG_FLAVOR:-aot}"
INSTALL_DIR="${STG_INSTALL_DIR:-/opt/stg/bin}"
BIN_LINK="${STG_BIN_LINK:-/usr/local/bin/stg}"
MIRROR_URL="${STG_MIRROR_URL:-}"
ALLOW_UNSIGNED="${STG_ALLOW_UNSIGNED:-0}"
EMBEDDED_PUBLIC_KEY_PEM="${STG_EMBEDDED_PUBLIC_KEY_PEM:-}"

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    --flavor) FLAVOR="$2"; shift 2 ;;
    --flavor=*) FLAVOR="${1#*=}"; shift ;;
    --dir) INSTALL_DIR="$2"; shift 2 ;;
    --dir=*) INSTALL_DIR="${1#*=}"; shift ;;
    --mirror) MIRROR_URL="$2"; shift 2 ;;
    --mirror=*) MIRROR_URL="${1#*=}"; shift ;;
    --allow-checksum-only) ALLOW_UNSIGNED="1"; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"
case "$OS/$ARCH" in
  linux/x86_64|linux/amd64) PLATFORM="linux-amd64" ;;
  linux/aarch64|linux/arm64) PLATFORM="linux-arm64" ;;
  darwin/arm64|darwin/aarch64) PLATFORM="darwin-arm64" ;;
  *) echo "Unsupported platform: $OS/$ARCH" >&2; exit 1 ;;
esac

case "$FLAVOR" in
  aot) SUFFIX="" ;;
  standard) SUFFIX="-standard" ;;
  *) echo "Unsupported flavor: $FLAVOR (expected aot or standard)" >&2; exit 2 ;;
esac

AUTH_HEADER=""
if [ -z "$MIRROR_URL" ] && [ -n "${GITHUB_TOKEN:-}" ]; then
  AUTH_HEADER="Authorization: Bearer ${GITHUB_TOKEN}"
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

RELEASE_COMPACT_JSON=""

load_github_release_metadata() {
  TAG_PATH="$1"
  API_URL="https://api.github.com/repos/${REPO}/releases/${TAG_PATH}"
  if [ -n "$AUTH_HEADER" ]; then
    curl -fsSL -H "$AUTH_HEADER" -H "Accept: application/vnd.github+json" -o "${TMP_DIR}/release.json" "$API_URL"
  else
    curl -fsSL -H "Accept: application/vnd.github+json" -o "${TMP_DIR}/release.json" "$API_URL"
  fi
  tr -d ' \t\r\n' < "${TMP_DIR}/release.json" > "${TMP_DIR}/release.compact.json"
  RELEASE_COMPACT_JSON="${TMP_DIR}/release.compact.json"
}

resolve_github_asset_api_url() {
  ASSET_NAME="$1"
  if [ -z "$RELEASE_COMPACT_JSON" ] || [ ! -f "$RELEASE_COMPACT_JSON" ]; then
    return 0
  fi
  awk -v target="\"name\":\"${ASSET_NAME}\"" '
    BEGIN { RS="\"url\":\"https://api\\.github\\.com/repos/" }
    NR > 1 {
      split($0, parts, "\"")
      if (index(parts[1], "/releases/assets/") > 0 && index($0, target) > 0) {
        print "https://api.github.com/repos/" parts[1]
        exit
      }
    }
  ' "$RELEASE_COMPACT_JSON"
}

fetch_asset() {
  ASSET_NAME="$1"
  DEST="$2"
  if [ -n "$MIRROR_URL" ]; then
    curl -fsSL -o "$DEST" "${BASE_URL}/${ASSET_NAME}"
    return 0
  fi
  if [ -n "$AUTH_HEADER" ]; then
    API_ASSET_URL="$(resolve_github_asset_api_url "$ASSET_NAME")"
    if [ -n "$API_ASSET_URL" ]; then
      curl -fsSL -H "$AUTH_HEADER" -H "Accept: application/octet-stream" -o "$DEST" "$API_ASSET_URL"
      return 0
    fi
    curl -fsSL -H "$AUTH_HEADER" -o "$DEST" "${BASE_URL}/${ASSET_NAME}"
    return 0
  fi
  curl -fsSL -o "$DEST" "${BASE_URL}/${ASSET_NAME}"
}

compute_sha256() {
  FILE_PATH="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$FILE_PATH" | awk '{print $1}'
  else
    shasum -a 256 "$FILE_PATH" | awk '{print $1}'
  fi
}

verify_checksum_entry() {
  ENTRY_NAME="$1"
  FILE_PATH="$2"
  EXPECTED="$(awk -v name="$ENTRY_NAME" '$2 == name { print $1; exit }' "${TMP_DIR}/checksums.txt")"
  if [ -z "$EXPECTED" ]; then
    echo "Checksum entry for ${ENTRY_NAME} not found in checksums.txt" >&2
    exit 1
  fi
  ACTUAL="$(compute_sha256 "$FILE_PATH")"
  if [ "$EXPECTED" != "$ACTUAL" ]; then
    echo "SHA-256 mismatch for ${ENTRY_NAME}: expected ${EXPECTED}, got ${ACTUAL}" >&2
    exit 1
  fi
}

if [ -z "$VERSION" ]; then
  if [ -n "$MIRROR_URL" ]; then
    VERSION="$(curl -fsSL "${MIRROR_URL%/}/latest.txt" | tr -d '[:space:]')"
  else
    load_github_release_metadata "latest"
    VERSION="$(sed -n 's/.*"tag_name":"\([^"]*\)".*/\1/p' "$RELEASE_COMPACT_JSON" | head -n 1)"
  fi
fi

if [ -z "$VERSION" ]; then
  echo "Unable to determine target release version; specify --version vX.Y.Z" >&2
  exit 1
fi

case "$VERSION" in
  v*) TAG="$VERSION" ;;
  *) TAG="v$VERSION" ;;
esac
EXPECTED_VERSION="${TAG#v}"

if [ -z "$MIRROR_URL" ] && [ -n "$AUTH_HEADER" ] && [ -z "$RELEASE_COMPACT_JSON" ]; then
  load_github_release_metadata "tags/${TAG}"
fi

ASSET="stg-${PLATFORM}${SUFFIX}"
if [ -n "$MIRROR_URL" ]; then
  BASE_URL="${MIRROR_URL%/}/${TAG}"
else
  BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
fi

echo "Downloading ${ASSET} (${TAG}, flavor=${FLAVOR})..."
fetch_asset "checksums.txt" "${TMP_DIR}/checksums.txt"

PUBLIC_KEY_PEM="${STG_RELEASE_PUBLIC_KEY_PEM:-$EMBEDDED_PUBLIC_KEY_PEM}"
if [ "$ALLOW_UNSIGNED" != "1" ]; then
  if [ -z "$PUBLIC_KEY_PEM" ]; then
    echo "Refusing to install without Ed25519 signature verification: set STG_RELEASE_PUBLIC_KEY_PEM or pass --allow-checksum-only explicitly." >&2
    exit 1
  fi
  fetch_asset "checksums.sig" "${TMP_DIR}/checksums.sig"
  OPENSSL=""
  for candidate in openssl /opt/homebrew/bin/openssl /opt/homebrew/opt/openssl@3/bin/openssl; do
    if "$candidate" pkeyutl -help 2>&1 | grep -q -- '-rawin'; then
      OPENSSL="$candidate"
      break
    fi
  done
  if [ -z "$OPENSSL" ]; then
    echo "OpenSSL with Ed25519 pkeyutl -rawin support is required to verify checksums.sig" >&2
    exit 1
  fi
  SIG_B64="$(sed -n 's/^signature=//p' "${TMP_DIR}/checksums.sig" | head -n 1)"
  printf '%s' "$SIG_B64" | "$OPENSSL" base64 -d -A > "${TMP_DIR}/sig.bin"
  printf '%s\n' "$PUBLIC_KEY_PEM" > "${TMP_DIR}/pub.pem"
  "$OPENSSL" pkeyutl -verify -pubin -inkey "${TMP_DIR}/pub.pem" -rawin -in "${TMP_DIR}/checksums.txt" -sigfile "${TMP_DIR}/sig.bin" >/dev/null
  echo "Verified Ed25519 signature."
fi

fetch_asset "manifest.json" "${TMP_DIR}/manifest.json"
verify_checksum_entry "manifest.json" "${TMP_DIR}/manifest.json"
MANIFEST_VERSION="$(tr -d ' \t\r\n' < "${TMP_DIR}/manifest.json" | sed -n 's/.*[{,]"version":"\([^"]*\)".*/\1/p' | head -n 1)"
if [ "$MANIFEST_VERSION" != "$EXPECTED_VERSION" ]; then
  echo "Release version mismatch (possible replay/downgrade): expected ${EXPECTED_VERSION}, manifest declared '${MANIFEST_VERSION}'" >&2
  exit 1
fi

fetch_asset "${ASSET}" "${TMP_DIR}/${ASSET}"
verify_checksum_entry "${ASSET}" "${TMP_DIR}/${ASSET}"

chmod 0755 "${TMP_DIR}/${ASSET}"
mkdir -p "$INSTALL_DIR"
if ! "${TMP_DIR}/${ASSET}" --install --dir "$INSTALL_DIR" >/dev/null 2>&1; then
  cp "${TMP_DIR}/${ASSET}" "${INSTALL_DIR}/stg.tmp"
  chmod 0755 "${INSTALL_DIR}/stg.tmp"
  mv -f "${INSTALL_DIR}/stg.tmp" "${INSTALL_DIR}/stg"
fi

if [ -n "$BIN_LINK" ] && [ "$BIN_LINK" != "${INSTALL_DIR}/stg" ]; then
  mkdir -p "$(dirname "$BIN_LINK")" 2>/dev/null || true
  ln -sfn "${INSTALL_DIR}/stg" "$BIN_LINK" 2>/dev/null || true
fi

echo "Installed stg to ${INSTALL_DIR}/stg"
"${INSTALL_DIR}/stg" --version
echo "Next step: run 'stg init' then 'stg install'"
