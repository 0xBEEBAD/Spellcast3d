#!/usr/bin/env bash
# Start Spellcast3D on Linux:  ./run-browser/run-spellcast3d.sh   The first start installs what it needs.
exec bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../tools/spellcast-internal.sh" "$@"
