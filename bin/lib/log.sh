#!/usr/bin/env bash
# Shared logging for qflow scripts.
# Source this file; call log "message". Auto-detects script name from $0.

_QFLOW_LOG_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/qflow/logs"
_QFLOW_SCRIPT_NAME="$(basename "$0" .sh)"
mkdir -p "$_QFLOW_LOG_DIR"

log() {
  local day logfile
  day=$(date '+%Y-%m-%d')
  logfile="$_QFLOW_LOG_DIR/${_QFLOW_SCRIPT_NAME}-${day}.log"
  printf '%s [%s] %s\n' "$(date '+%H:%M:%S')" "${FUNCNAME[1]:-main}" "$*" >> "$logfile"
}

# Prune logs older than 30 days (once per invocation, background)
find "$_QFLOW_LOG_DIR" -name "${_QFLOW_SCRIPT_NAME}-*.log" -mtime +30 -delete >/dev/null 2>&1 &
