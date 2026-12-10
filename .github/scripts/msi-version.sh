#!/usr/bin/env bash
# Maps a perch version to a 3-field MSI version that only ever grows:
#   build = patch * 100 + (rc number for x.y.z-rc.N, 99 for a final x.y.z)
# so 0.3.0-rc.5 -> 0.3.5, 0.3.0 -> 0.3.99, 0.3.1-rc.1 -> 0.3.101. Windows
# Installer ignores a 4th field when comparing versions, hence three fields.
# Limits (WiX): major <= 255, minor <= 255, build <= 65535.
# Usage: msi-version.sh <version> | msi-version.sh --self-test
set -euo pipefail

map() {
  local v=$1
  if [[ $v =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)(-rc\.([0-9]+))?$ ]]; then
    local major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]} patch=${BASH_REMATCH[3]}
    local n=99
    if [[ -n ${BASH_REMATCH[4]} ]]; then
      n=$((10#${BASH_REMATCH[5]}))
      if ((n < 1 || n > 98)); then echo "msi-version: rc number out of range 1-98: $v" >&2; return 1; fi
    fi
    patch=$((10#$patch))
    if ((10#$major > 255 || 10#$minor > 255 || patch > 654)); then
      echo "msi-version: $v exceeds the MSI limits (major/minor <= 255, patch <= 654)" >&2
      return 1
    fi
    echo "$((10#$major)).$((10#$minor)).$((patch * 100 + n))"
  else
    echo "msi-version: unsupported version (want x.y.z or x.y.z-rc.N): $v" >&2
    return 1
  fi
}

if [[ ${1:-} == --self-test ]]; then
  fail=0
  ok() { [[ $(map "$1") == "$2" ]] || { echo "FAIL: $1 -> $2" >&2; fail=1; }; }
  bad() { map "$1" >/dev/null 2>&1 && { echo "FAIL: $1 should be rejected" >&2; fail=1; } || true; }
  ok 0.3.0-rc.5 0.3.5
  ok 0.3.0 0.3.99
  ok 0.3.1-rc.1 0.3.101
  ok 0.3.1 0.3.199
  ok 1.0.654 1.0.65499
  bad 0.3.0-beta.1
  bad 0.3.0-rc.99
  bad 0.3.0-rc.0
  bad 0.3.655
  bad 256.0.0
  bad 0.3
  [[ $fail == 0 ]] && echo "msi-version self-test ok"
  exit $fail
fi
map "${1:?version required}"
