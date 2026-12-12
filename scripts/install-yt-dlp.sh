#!/usr/bin/env bash
# Installs a checksum-verified yt-dlp_linux binary into ./bin/yt-dlp.
# The binary is verified against the SHA2-256SUMS file published with the same
# release. A failure never fails the build: the server retries at runtime.
set -u

BASE="https://github.com/yt-dlp/yt-dlp/releases/latest/download"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/bin"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail() {
  echo "⚠️ [yt-dlp build] $1. ההתקנה תיעשה בזמן ריצה"
  rm -f "$DIR/yt-dlp"
  exit 0
}

mkdir -p "$DIR" || fail "לא ניתן ליצור את תיקיית bin"

curl -fsSL --retry 3 --max-time 180 -o "$TMP/yt-dlp_linux" "$BASE/yt-dlp_linux" \
  || fail "הורדת הבינארי נכשלה"
curl -fsSL --retry 3 --max-time 60 -o "$TMP/SHA2-256SUMS" "$BASE/SHA2-256SUMS" \
  || fail "הורדת SHA2-256SUMS נכשלה"

EXPECTED="$(grep -E '[ *]yt-dlp_linux$' "$TMP/SHA2-256SUMS" | head -n1 | awk '{print $1}')"
[ -n "$EXPECTED" ] || fail "yt-dlp_linux לא נמצא ב-SHA2-256SUMS"

ACTUAL="$(sha256sum "$TMP/yt-dlp_linux" | awk '{print $1}')"
[ "$EXPECTED" = "$ACTUAL" ] || fail "אימות SHA-256 נכשל"

install -m 0755 "$TMP/yt-dlp_linux" "$DIR/yt-dlp" || fail "העתקת הבינארי נכשלה"
echo "⬇️ [yt-dlp build] הותקן ואומת (sha256 $ACTUAL)"
