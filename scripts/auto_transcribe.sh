#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node ./auto_transcribe.mjs "$@" 2>&1 | tee -a ./auto_transcribe.log
