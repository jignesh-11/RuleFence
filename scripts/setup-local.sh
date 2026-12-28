#!/usr/bin/env bash
# One-shot idempotent local setup for RuleFence on a fresh laptop (macOS / Linux / Git Bash).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

echo "=== 1. Checking prerequisites ==="
for cmd in node npm git; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: '$cmd' is not installed. Install Node.js >= 22.20 and git first." >&2
    exit 1
  fi
done
echo "node: $(node -v) | npm: $(npm -v)"

echo "=== 2. Ensuring pinned OpenSpec CLI (1.13.2) ==="
OS_VER="$(openspec --version 2>/dev/null || true)"
if [ "$OS_VER" != "1.13.2" ]; then
  echo "Installing @fission-ai/openspec@1.13.2 (found: ${OS_VER:-none})..."
  npm install -g @fission-ai/openspec@1.13.2
else
  echo "openspec: $OS_VER (already pinned)"
fi

echo "=== 3. Checking Shopify CLI ==="
if ! command -v shopify >/dev/null 2>&1; then
  echo "Shopify CLI not found — installing @shopify/cli globally..."
  npm install -g @shopify/cli
else
  echo "shopify: $(shopify version)"
fi

echo "=== 4. Installing npm workspace dependencies ==="
npm install

echo "=== 5. Ensuring local .env (never committed) ==="
if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
  echo "Created .env from .env.example"
else
  echo ".env already exists (preserved)"
fi

echo "=== 6. Initializing local Prisma SQLite DB ==="
npm run setup

echo "=== 7. Disabling OpenSpec telemetry ==="
export OPENSPEC_TELEMETRY=0
PROFILE="$HOME/.bashrc"
case "${SHELL:-}" in
  *zsh) PROFILE="$HOME/.zshrc" ;;
  *bash) PROFILE="$HOME/.bashrc" ;;
  *) PROFILE="$HOME/.profile" ;;
esac
if [ -f "$PROFILE" ] && ! grep -q 'OPENSPEC_TELEMETRY' "$PROFILE" 2>/dev/null; then
  printf '\n# Disable OpenSpec CLI anonymous telemetry\nexport OPENSPEC_TELEMETRY=0\n' >> "$PROFILE"
  echo "Added OPENSPEC_TELEMETRY=0 to $PROFILE"
else
  echo "OPENSPEC_TELEMETRY=0 already configured (or run: export OPENSPEC_TELEMETRY=0)"
fi

echo "=== 8. Running health checks & unit tests ==="
openspec doctor
node .pdlc/config-check.cjs
node .pdlc/model-gate.cjs
npm test

echo ""
echo "Setup complete! Next steps:"
echo "  1. Authenticate Shopify CLI:  shopify auth login"
echo "  2. Open agy in this folder and read HOME-HANDOFF.md to pick up where you left off."
