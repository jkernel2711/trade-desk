#!/bin/bash
export PATH="$HOME/.local/bin:/opt/homebrew/opt/python@3.12/libexec/bin:/usr/local/opt/python@3.12/libexec/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$PATH"
cd "$(dirname "$0")" || exit 1
need() { command -v "$1" >/dev/null 2>&1 || { echo; echo "  '$1' is not installed. Open Terminal and run:  brew install $2"; echo "  (no Homebrew? get it from https://brew.sh)"; read -n 1 -s -r -p "  Press any key to close"; exit 1; }; }
later() { ( sleep "${2:-2}"; open "$1" ) >/dev/null 2>&1 & }
pyvenv() { # pyvenv [requirements-file or package names...]
  need python3 python
  [ -x .venv/bin/python ] || python3 -m venv .venv || exit 1
  PY=.venv/bin/python
  if [ ! -f .venv/.deps-ok ]; then
    if [ -f "$1" ]; then $PY -m pip install -q -r "$1" || exit 1
    elif [ -n "$1" ]; then $PY -m pip install -q "$@" || exit 1; fi
    touch .venv/.deps-ok
  fi
}
pyvenv 
later http://localhost:5213 3
echo "Running at http://localhost:5213   (Ctrl+C or close this window to stop)"
$PY server.py
