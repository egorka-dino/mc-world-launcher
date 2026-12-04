#!/bin/sh
# In-place swap of the launcher bundle (docs/PLAN-v0.2.md V06). Started detached by the launcher, which then quits:
#   /bin/sh mac-apply-update.sh <pid> <currentApp> <newApp> <backupDir> <logFile> <relaunch 0|1> [verify 0|1]
# Waits for <pid> to exit, moves the current bundle into <backupDir>, puts the new bundle at the old path and checks it.
# On any failure the old bundle is moved back. Opens the app afterwards when <relaunch> is 1 (also after a rollback).
# Never touches quarantine attributes. All paths come from the launcher, never from a network source.

PID=$1 CUR=$2 NEW=$3 BAK=$4 LOG=$5 RELAUNCH=$6 VERIFY=${7:-1}

mkdir -p "$(dirname "$LOG")" 2>/dev/null
log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$LOG"; }
launch() { [ "$RELAUNCH" = "1" ] && /usr/bin/open "$CUR" >>"$LOG" 2>&1; }

case "$PID" in '' | *[!0-9]*) log "refusing: bad pid"; exit 2 ;; esac
[ -d "$CUR" ] && [ -d "$NEW" ] || { log "refusing: bundle missing (current=$CUR new=$NEW)"; exit 2; }

log "update started: waiting for pid $PID; current=$CUR new=$NEW relaunch=$RELAUNCH"
i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 300 ]; then
    log "gave up waiting for pid $PID (30 s); nothing changed"
    launch
    exit 1
  fi
  sleep 0.1
done

rm -rf "$BAK"
mkdir -p "$BAK" || { log "cannot create backup dir $BAK"; launch; exit 1; }
PREV="$BAK/$(basename "$CUR")"

rollback() {
  log "ROLLBACK: $1"
  rm -rf "$CUR"
  if mv "$PREV" "$CUR" 2>>"$LOG"; then log "rollback done: previous version restored"; else log "ROLLBACK FAILED: previous version is at $PREV"; fi
  launch
  exit 1
}

mv "$CUR" "$PREV" 2>>"$LOG" || { log "cannot move the current bundle away"; launch; exit 1; }
log "moved current bundle to $PREV"

if [ "$(stat -f %d "$(dirname "$NEW")")" = "$(stat -f %d "$(dirname "$CUR")")" ]; then
  mv "$NEW" "$CUR" 2>>"$LOG" || rollback "could not move the new bundle into place"
else
  log "different volumes: copying with ditto"
  /usr/bin/ditto "$NEW" "$CUR" 2>>"$LOG" || rollback "ditto of the new bundle failed"
  rm -rf "$NEW"
fi
log "new bundle is in place"

if [ "$VERIFY" = "1" ]; then
  /usr/bin/codesign --verify --deep --strict "$CUR" 2>>"$LOG" || rollback "the new bundle does not pass codesign verification"
  log "codesign verification passed"
fi

log "update installed"
launch
exit 0
