#!/usr/bin/env bash
# Installs the developer tools: uv, then graphify.
# Works on Linux, WSL and macOS (bash 3.2 or later). On Windows, run it from WSL or Git Bash.
set -euo pipefail

# graphify depends on tree-sitter, which has prebuilt wheels only for some Pythons. With a Python
# that is too new, pip compiles it from source and needs a C compiler. Pin a version that has
# wheels; uv downloads it when the machine has none. Override with GRAPHIFY_PYTHON.
GRAPHIFY_PYTHON="${GRAPHIFY_PYTHON:-3.12}"

case "$(uname -s)" in
  Linux | Darwin) ;;
  *)
    echo "Unsupported system: $(uname -s). Run this from WSL (Linux), or install uv and run:" >&2
    echo "  uv tool install --python $GRAPHIFY_PYTHON graphifyy" >&2
    exit 1
    ;;
esac

# uv installs to ~/.local/bin (or $XDG_BIN_HOME / $UV_INSTALL_DIR); make sure this script sees it.
export PATH="${UV_INSTALL_DIR:-${XDG_BIN_HOME:-$HOME/.local/bin}}:$HOME/.cargo/bin:$PATH"

if ! command -v uv >/dev/null 2>&1; then
  echo "Installing uv..."
  if command -v curl >/dev/null 2>&1; then
    curl -LsSf https://astral.sh/uv/install.sh | sh
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- https://astral.sh/uv/install.sh | sh
  else
    echo "Neither curl nor wget is installed; install one (or uv itself) and run this again." >&2
    exit 1
  fi
  hash -r
  if ! command -v uv >/dev/null 2>&1; then
    echo "uv was installed but is not on PATH; add \$HOME/.local/bin to PATH and run this again." >&2
    exit 1
  fi
fi

# Install graphify (package name: graphifyy, command: graphify), or upgrade it to the latest.
echo "Installing graphify..."
uv tool install --python "$GRAPHIFY_PYTHON" --upgrade graphifyy

if ! command -v graphify >/dev/null 2>&1; then
  echo "Installed, but graphify is not on your PATH. Run 'uv tool update-shell' and open a new terminal."
fi

echo "Developer tools installed."
