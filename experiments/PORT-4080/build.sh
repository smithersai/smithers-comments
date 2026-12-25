#!/bin/sh
# Usage: sh build.sh OUT_DIR   (needs lean and leanc 4.35.0 on PATH; checks the proofs, then compiles natively)
set -eu
here=$(cd "$(dirname "$0")" && pwd); out=$1; mkdir -p "$out"; cd "$here"
export LEAN_PATH="$out"
lean -o "$out/Kernel.olean" -c "$out/Kernel.c" Kernel.lean
lean -o "$out/Proofs.olean" Proofs.lean
lean -c "$out/Main.c" Main.lean
leanc -O3 -o "$out/seal" "$out/Kernel.c" "$out/Main.c"
