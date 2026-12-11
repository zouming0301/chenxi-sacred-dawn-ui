#!/usr/bin/env bash
set -euo pipefail
PORT="${1:-8000}"
echo "Starting ChenXi Sacred Dawn Full-Stack Dev Server: http://127.0.0.1:${PORT}"
exec python3 -m uvicorn app.main:app --host 127.0.0.1 --port "${PORT}" --reload
