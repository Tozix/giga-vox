#!/bin/bash
# Install pyannote-rs binary for CPU-first diarization
# Usage: ./scripts/install_pyannote_rs.sh [--force]

set -e

PYANNOTE_RS_VERSION="${PYANNOTE_RS_VERSION:-2.0.1}"
INSTALL_DIR="${INSTALL_DIR:-${HOME}/.local/bin}"
FORCE="$1"

if command -v pyannote-rs &>/dev/null && [ -z "$FORCE" ]; then
    echo "pyannote-rs already installed: $(which pyannote-rs)"
    pyannote-rs --version || true
    exit 0
fi

echo "=== Installing pyannote-rs v${PYANNOTE_RS_VERSION} ==="

# Try pip install first (prebuilt binary)
if pip install pyannote-rs==${PYANNOTE_RS_VERSION} 2>&1; then
    echo "Installed via pip"
    pyannote-rs --version || true
    exit 0
fi

# Fallback: download prebuilt binary from GitHub releases
ARCH=$(uname -m)
case "$ARCH" in
    x86_64) ARCH_NAME="x86_64-unknown-linux-musl" ;;
    aarch64|arm64) ARCH_NAME="aarch64-unknown-linux-musl" ;;
    *) echo "Unsupported arch: $ARCH"; exit 1 ;;
esac

TMPDIR=$(mktemp -d)
RELEASE_URL="https://github.com/pyannote/pyannote-rs/releases/download/v${PYANNOTE_RS_VERSION}/pyannote-rs-${ARCH_NAME}.tar.gz"

echo "Downloading ${RELEASE_URL} ..."
curl -L --fail -o "${TMPDIR}/pyannote-rs.tar.gz" "${RELEASE_URL}" || {
    echo "Failed to download prebuilt binary"
    echo "To install from source: cargo install pyannote-rs --locked --tag v${PYANNOTE_RS_VERSION}"
    rm -rf "$TMPDIR"
    exit 1
}

tar -xzf "${TMPDIR}/pyannote-rs.tar.gz" -C "$TMPDIR"
BIN="${TMPDIR}/pyannote-rs-${ARCH_NAME}/pyannote-rs"

mkdir -p "$INSTALL_DIR"
cp "$BIN" "$INSTALL_DIR/pyannote-rs"
chmod +x "$INSTALL_DIR/pyannote-rs"

rm -rf "$TMPDIR"

echo "=== Installed pyannote-rs ==="
echo "Location: ${INSTALL_DIR}/pyannote-rs"
pyannote-rs --version || true
echo ""
echo "Add to your .env:"
echo "PYANNOTE_RS_BINARY=${INSTALL_DIR}/pyannote-rs"
