#!/bin/bash
# One-time setup after cloning the repository.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

echo "Installing dependencies..."
npm install

echo "Building..."
npm run build

echo "Configuring git hooks..."
git config core.hooksPath .githooks

# A link from a linked worktree would point every agent on the machine at a
# branch build, and dangle once the worktree is removed.
if [[ "$(git rev-parse --git-dir)" != "$(git rev-parse --git-common-dir)" ]]; then
  echo "Skipping the PATH link: this is a linked worktree. Run setup from the main checkout."
else
  echo "Linking local-artifacts into ~/.local/bin..."
  mkdir -p "$HOME/.local/bin"
  ln -sfn "$PWD/dist/main.js" "$HOME/.local/bin/local-artifacts"
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) echo "~/.local/bin is not on your PATH. Add it to run local-artifacts by name." ;;
  esac
fi

echo "Setup complete."
