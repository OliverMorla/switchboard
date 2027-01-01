#!/bin/bash
# A self-made code signing certificate for building Switchboard on your own Mac, so macOS keeps
# Screen Recording and Accessibility across updates (it forgets them for ad-hoc builds, whose
# signature is new every time). Not a Developer ID: other Macs still see an unidentified developer.
#
#   eval "$(scripts/mac-signing-cert.sh)"   # makes it the first time, then unlocks it
#   npm run dist:mac                         # scripts/after-pack.cjs signs with it
#
# It lives in its own keychain (not your login keychain), with a random password kept in
# ~/.config/switchboard/signing-keychain-password (only you can read it). Prints the two exports
# the build reads on stdout; everything else goes to stderr.
set -euo pipefail
[[ "$(uname)" == Darwin ]] || { echo "This is for macOS." >&2; exit 1; }

NAME="Switchboard Local Signing"
KC="$HOME/Library/Keychains/switchboard-signing.keychain-db"
PWFILE="$HOME/.config/switchboard/signing-keychain-password"
OPENSSL=/usr/bin/openssl # LibreSSL: its .p12 is one `security import` reads

say() { echo "$*" >&2; }
identity() { security find-identity -p codesigning "$KC" 2>/dev/null | awk -v n="\"$NAME\"" 'index($0, n) { print $2; exit }'; }

if [[ ! -f "$KC" ]]; then
  say "Making \"$NAME\" in its own keychain…"
  mkdir -p "$(dirname "$PWFILE")"
  umask 077
  "$OPENSSL" rand -hex 24 > "$PWFILE"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  cat > "$tmp/cert.cnf" <<EOF
[req]
distinguished_name = dn
prompt = no
x509_extensions = ext
[dn]
CN = $NAME
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
EOF
  "$OPENSSL" req -x509 -newkey rsa:3072 -nodes -days 3650 -config "$tmp/cert.cnf" -keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2>/dev/null
  p12pw=$("$OPENSSL" rand -hex 16)
  "$OPENSSL" pkcs12 -export -inkey "$tmp/key.pem" -in "$tmp/cert.pem" -name "$NAME" -out "$tmp/sign.p12" -passout "pass:$p12pw"
  security create-keychain -p "$(cat "$PWFILE")" "$KC"
  # No auto-lock, so a long build doesn't stop half-way.
  security set-keychain-settings "$KC"
  security unlock-keychain -p "$(cat "$PWFILE")" "$KC"
  security import "$tmp/sign.p12" -k "$KC" -P "$p12pw" -T /usr/bin/codesign >/dev/null
  # Let codesign use the key without a prompt.
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$(cat "$PWFILE")" "$KC" >/dev/null
  # On the search list too, so codesign and Keychain Access see it; the login keychain stays first.
  # shellcheck disable=SC2046
  security list-keychains -d user -s $(security list-keychains -d user | tr -d '"') "$KC"
  say "Made. The private key never left the keychain; the files used to make it are deleted."
else
  security unlock-keychain -p "$(cat "$PWFILE")" "$KC"
fi

id=$(identity)
[[ -n "$id" ]] || { say "Couldn't find \"$NAME\" in $KC."; exit 1; }
say "Signing identity: $NAME ($id)"
echo "export SB_MAC_SIGN_IDENTITY=$id"
echo "export SB_MAC_SIGN_KEYCHAIN=\"$KC\""
