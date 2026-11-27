#!/usr/bin/env bash
# إعادة بناء بيئة التشغيل بعد إعادة ضبط الحاوية (node_modules و ~/.local و ~/.cache لا تُحفظ).
#   bash engine/scripts/bootstrap-sandbox.sh            # Node + pnpm + تبعيات الثيم + Tailwind 4 للمحرر (engine/)
#   bash engine/scripts/bootstrap-sandbox.sh --browser  # + Chromium headless ومكتبات النظام
# كل التنزيلات على القرص (~/.cache/tmp) — /tmp ذاكرة RAM في هذه الحاوية.
set -euo pipefail
NODE_VERSION=22.22.2
NODE_DIR="$HOME/.local/node22"
THEME_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export TMPDIR="$HOME/.cache/tmp"
mkdir -p "$TMPDIR" "$HOME/.local"

if [ ! -x "$NODE_DIR/bin/node" ] || [ "$("$NODE_DIR/bin/node" -v)" != "v$NODE_VERSION" ]; then
  echo "[bootstrap] تنزيل Node $NODE_VERSION…"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" -o "$TMPDIR/node.tar.xz"
  rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
  tar -xJf "$TMPDIR/node.tar.xz" -C "$NODE_DIR" --strip-components=1
  rm -f "$TMPDIR/node.tar.xz"
fi
export PATH="$NODE_DIR/bin:$PATH"
echo "[bootstrap] node $(node -v)"

command -v pnpm >/dev/null 2>&1 || npm i -g pnpm@10 --silent
echo "[bootstrap] pnpm $(pnpm -v)"

if [ ! -d "$THEME_ROOT/node_modules/@salla.sa/twilight-theme-engine" ]; then
  echo "[bootstrap] pnpm install في $THEME_ROOT…"
  (cd "$THEME_ROOT" && pnpm install --frozen-lockfile --reporter=silent)
fi
# Tailwind 4 لمحرر الاستوديو (engine/editor) — تبعية مستقلة في engine/node_modules، لا تمس Tailwind 3 الخاص بالثيم
if [ ! -x "$THEME_ROOT/engine/node_modules/.bin/tailwindcss" ]; then
  echo "[bootstrap] npm ci في engine/ (Tailwind 4 للمحرر)…"
  (cd "$THEME_ROOT/engine" && npm ci --no-audit --no-fund --silent)
fi
echo "[bootstrap] التبعيات جاهزة"

if [ "${1:-}" = "--browser" ]; then
  export PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/ms-playwright"
  if ! python3 -c 'import playwright' >/dev/null 2>&1; then
    echo "[bootstrap] pip install playwright…"
    python3 -m pip install -q playwright 2>/dev/null || python3 -m pip install -q --break-system-packages playwright || sudo python3 -m pip install -q --break-system-packages playwright
  fi
  if ! ls "$PLAYWRIGHT_BROWSERS_PATH"/chromium_headless_shell-* >/dev/null 2>&1; then
    echo "[bootstrap] تنزيل Chromium headless…"
    python3 -m playwright install --only-shell chromium > "$HOME/.cache/pw-install.log" 2>&1
  fi
  if ! ls /usr/lib/x86_64-linux-gnu/libnss3.so* >/dev/null 2>&1; then
    echo "[bootstrap] مكتبات النظام لـ Chromium…"
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends \
      libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 libxcomposite1 \
      libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 libpango-1.0-0 libcairo2 fonts-noto-core \
      > "$HOME/.cache/apt.log" 2>&1 || { sudo apt-get update -q >/dev/null 2>&1 && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 libpango-1.0-0 libcairo2 fonts-noto-core >> "$HOME/.cache/apt.log" 2>&1; }
  fi
  echo "[bootstrap] المتصفح جاهز (PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH)"
fi
