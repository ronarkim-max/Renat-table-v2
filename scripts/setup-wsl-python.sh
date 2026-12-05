#!/bin/sh
# Table-owned Python for sandboxed modules inside WSL2/Linux: $HOME/.renat-table/py (venv, numpy pinned).
# Touches nothing else (no sudo, no system packages). Remove the folder to undo.
set -eu
V="${RENAT_VENV:-$HOME/.renat-table/py}"
[ -x "$V/bin/python3" ] || python3 -m venv "$V"
"$V/bin/python3" -m pip install --quiet --disable-pip-version-check "numpy==${RENAT_NUMPY:-2.5.3}" "jsonschema==4.26.0"
"$V/bin/python3" -c 'import sys, numpy; print("renat-table python", sys.version.split()[0], "numpy", numpy.__version__, sys.prefix)'
