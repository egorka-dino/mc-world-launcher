#!/bin/sh
# Transactional swap of the launcher bundle (docs/ARCHITECTURE.md, "In-place update"). Three commands:
#
#   apply    <txid> <pid> <cur.app> <staged.app> <updatesDir> <logFile> <relaunch 0|1> <verify 0|1> <bundleId> <toVersion> [protectedDir...]
#            Started detached by the launcher, which then quits. Waits for <pid>, takes the cross-instance lock, copies the staged
#            app next to the installed one (same volume), verifies the copy, then renames installed -> backup and copy -> installed.
#            With relaunch=1 it opens the new app and waits for its "healthy start" confirmation file; without confirmation (or if
#            `open` fails) the old bundle is restored. The backup is deleted only after a confirmation.
#   recover  <updatesDir> <logFile>
#            Finishes or undoes an interrupted transaction from the journal (the filesystem decides, not the version that happens
#            to be running). Prints `outcome=<none|busy|rolled-back|installed|stuck>`.
#   finalize <updatesDir> <logFile> <txid>
#            After a healthy start of the new version (confirmed-<txid> exists): deletes the backup and the journal.
#
# Files in <updatesDir>: journal (key=value lines), lock/ (directory holding the owner's pid), confirmed-<txid>, started-<txid>.
# The backup and the prepared copy live next to the installed bundle (hidden names), so every rename is atomic and never crosses
# a volume. Never touches quarantine attributes. All arguments come from the launcher, never from a network source.

PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
unset ENV BASH_ENV CDPATH DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH DYLD_FRAMEWORK_PATH

NL='
'
LOG=/dev/null
# How long (seconds) the helper waits for the new version's healthy-start confirmation. The launcher starts the helper with a
# fixed environment, so only the tests (and a person running the script by hand) can change it.
HEALTH_WAIT=${MCWL_UPDATE_HEALTH_WAIT:-120}
case "$HEALTH_WAIT" in '' | *[!0-9]*) HEALTH_WAIT=120 ;; esac

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$LOG" 2>/dev/null; }
die() { log "refusing: $*"; exit 2; }

# An absolute, canonical path without newlines, "." / ".." components or doubled slashes.
clean_path() {
  case "$1" in
    /*) ;;
    *) return 1 ;;
  esac
  case "$1" in
    *"$NL"* | *"
"* | */ | *//* | */./* | */. | */../* | */..) return 1 ;;
  esac
  return 0
}

inside() { # $1 inside-or-equal $2
  case "$1/" in "$2/"*) return 0 ;; esac
  return 1
}

# --- cross-instance lock: a directory holding the owner's pid; a dead owner's lock is stale -----------------------------
lock_acquire() {
  if /bin/mkdir "$LOCKD" 2>/dev/null; then
    printf '%s\n' "$$" >"$LOCKD/pid"
    return 0
  fi
  owner=$(cat "$LOCKD/pid" 2>/dev/null)
  if [ -z "$owner" ]; then
    sleep 1
    owner=$(cat "$LOCKD/pid" 2>/dev/null)
  fi
  if [ -n "$owner" ] && kill -0 "$owner" 2>/dev/null; then return 1; fi
  printf '%s\n' "$$" >"$LOCKD/pid"
  [ "$(cat "$LOCKD/pid" 2>/dev/null)" = "$$" ]
}
lock_release() {
  if [ -n "$LOCKD" ] && [ "$(cat "$LOCKD/pid" 2>/dev/null)" = "$$" ]; then /bin/rm -rf "$LOCKD"; fi
}

# --- journal ---------------------------------------------------------------------------------------------------------
jget() { sed -n "s/^$1=//p" "$JF" 2>/dev/null | head -n 1; }
jwrite() { # $1 = state
  J_STATE=$1
  {
    printf 'txid=%s\nstate=%s\ncur=%s\nbak=%s\nnew=%s\nfrom=%s\nto=%s\n' "$TX" "$J_STATE" "$CUR" "$BAK" "$NEW" "$FROMV" "$TO"
  } >"$JF.tmp" && /bin/mv -f "$JF.tmp" "$JF"
}

plist_get() { /usr/bin/plutil -extract "$2" raw -o - "$1/Contents/Info.plist" 2>/dev/null; }

# The bundle at $1 must be this app (id), the expected version, validly signed and executable.
check_bundle() { # $1 = path, $2 = expected version or empty
  [ "$VERIFY" = "1" ] || return 0
  /usr/bin/codesign --verify --deep --strict "$1" 2>>"$LOG" || { log "codesign verification failed for $1"; return 1; }
  [ "$(plist_get "$1" CFBundleIdentifier)" = "$BID" ] || { log "unexpected bundle id at $1"; return 1; }
  if [ -n "$2" ] && [ "$(plist_get "$1" CFBundleShortVersionString)" != "$2" ]; then log "unexpected version at $1"; return 1; fi
  exe=$(plist_get "$1" CFBundleExecutable)
  [ -n "$exe" ] && [ -x "$1/Contents/MacOS/$exe" ] || { log "no executable in $1"; return 1; }
  return 0
}

launch() { [ "$RELAUNCH" = "1" ] && /usr/bin/open "$CUR" >>"$LOG" 2>&1; return 0; }

# Put the previous bundle back at the installed path (the broken one is deleted) and finish with the old version.
rollback() {
  log "ROLLBACK: $1"
  /bin/rm -rf "$CUR"
  if [ -d "$BAK" ] && /bin/mv "$BAK" "$CUR" 2>>"$LOG"; then
    log "rollback done: previous version restored"
    /bin/rm -rf "$NEW"
    jwrite rolled-back
  else
    log "ROLLBACK FAILED: previous version is at $BAK"
    jwrite stuck
  fi
  launch
  exit 1
}

abort_clean() { # nothing was swapped yet
  log "aborted: $1"
  /bin/rm -rf "$NEW"
  jwrite aborted
  launch
  exit 1
}

# --- apply -----------------------------------------------------------------------------------------------------------
cmd_apply() {
  [ "$#" -ge 10 ] || die "apply needs at least 10 arguments"
  TX=$1 PID=$2 CUR=$3 STAGED=$4 UPD=$5 LOG=$6 RELAUNCH=$7 VERIFY=$8 BID=$9 TO=${10}
  shift 10
  LOCKD="$UPD/lock" JF="$UPD/journal"
  FROMV=""
  mkdir -p "$(dirname "$LOG")" 2>/dev/null
  case "$TX" in '' | *[!A-Za-z0-9-]*) die "bad transaction id" ;; esac
  case "$PID" in '' | *[!0-9]*) die "bad pid" ;; esac
  case "$TO" in '' | *[!A-Za-z0-9.+-]*) die "bad version" ;; esac
  case "$RELAUNCH" in 0 | 1) ;; *) die "bad relaunch flag" ;; esac
  case "$VERIFY" in 0 | 1) ;; *) die "bad verify flag" ;; esac
  for p in "$CUR" "$STAGED" "$UPD" "$LOG" "$@"; do clean_path "$p" || die "not a canonical absolute path: $p"; done
  case "$CUR" in *.app) ;; *) die "not an app bundle: $CUR" ;; esac
  inside "$STAGED" "$UPD" || die "the staged app is outside the updates folder"
  [ -d "$CUR/Contents/MacOS" ] && [ -d "$STAGED/Contents" ] || { log "refusing: bundle missing (current=$CUR new=$STAGED)"; exit 2; }
  for d in "$UPD" "$@"; do
    inside "$CUR" "$d" && die "the app is inside a protected folder: $d"
    inside "$d" "$CUR" && die "a protected folder is inside the app: $d"
  done
  PARENT=$(dirname "$CUR")
  BASE=$(basename "$CUR" .app)
  BAK="$PARENT/.$BASE.mcwl-old-$TX.app"
  NEW="$PARENT/.$BASE.mcwl-new-$TX.app"

  log "update $TX started: waiting for pid $PID; current=$CUR to=$TO relaunch=$RELAUNCH"
  i=0
  while kill -0 "$PID" 2>/dev/null; do
    i=$((i + 1))
    if [ "$i" -gt 300 ]; then
      log "gave up waiting for pid $PID (30 s); nothing changed"
      [ "$(cat "$LOCKD/pid" 2>/dev/null)" = "$PID" ] && /bin/rm -rf "$LOCKD"
      launch
      exit 1
    fi
    sleep 0.1
  done

  lock_acquire || { log "another update owns the lock; nothing changed"; launch; exit 1; }
  trap 'lock_release' EXIT

  # Conditions may have changed while we waited (permissions, the folder, the bundle itself).
  [ -w "$CUR" ] && [ -w "$PARENT" ] || { log "the app or its folder is no longer writable; nothing changed"; launch; exit 1; }
  check_bundle "$CUR" "" || { log "the installed app is not what it should be; nothing changed"; launch; exit 1; }
  FROMV=$(plist_get "$CUR" CFBundleShortVersionString)

  /bin/rm -rf "$NEW" "$BAK"
  jwrite preparing
  # Prepared on the target volume, verified there, before the installed app is touched.
  /usr/bin/ditto "$STAGED" "$NEW" 2>>"$LOG" || abort_clean "copying the new app next to the installed one failed"
  check_bundle "$NEW" "$TO" || abort_clean "the copy of the new app does not verify"
  jwrite prepared

  jwrite swapping
  /bin/mv "$CUR" "$BAK" 2>>"$LOG" || abort_clean "cannot move the installed app away"
  log "moved the installed app to $BAK"
  /bin/mv "$NEW" "$CUR" 2>>"$LOG" || rollback "could not move the new app into place"
  log "new app is in place"
  check_bundle "$CUR" "$TO" || rollback "the new app does not verify at its final path"
  jwrite installed
  log "update installed (backup kept until the new version confirms a healthy start)"

  if [ "$RELAUNCH" != "1" ]; then
    exit 0 # the next normal start confirms (or the journal is recovered)
  fi

  /usr/bin/open "$CUR" >>"$LOG" 2>&1 || rollback "the new app could not be opened"
  i=0
  while [ ! -e "$UPD/confirmed-$TX" ]; do
    i=$((i + 1))
    if [ "$i" -gt $((HEALTH_WAIT * 2)) ]; then
      started=$(cat "$UPD/started-$TX" 2>/dev/null)
      case "$started" in '' | *[!0-9]*) ;; *)
        kill "$started" 2>/dev/null
        sleep 1
        kill -9 "$started" 2>/dev/null
        ;;
      esac
      rollback "the new version did not confirm a healthy start"
    fi
    sleep 0.5
  done
  finalize_files
  log "the new version confirmed a healthy start; backup deleted"
  exit 0
}

finalize_files() {
  /bin/rm -rf "$BAK" "$NEW"
  /bin/rm -f "$JF" "$UPD/confirmed-$TX" "$UPD/started-$TX"
}

# --- recover / finalize ------------------------------------------------------------------------------------------------
load_journal() {
  [ -f "$JF" ] || return 1
  TX=$(jget txid) CUR=$(jget cur) BAK=$(jget bak) NEW=$(jget new) FROMV=$(jget from) TO=$(jget to) J_STATE=$(jget state)
  VERIFY=0 BID="" RELAUNCH=0
  for p in "$CUR" "$BAK" "$NEW"; do clean_path "$p" || return 1; done
  case "$TX" in '' | *[!A-Za-z0-9-]*) return 1 ;; esac
  case "$CUR" in *.app) ;; *) return 1 ;; esac
  return 0
}

cmd_recover() {
  [ "$#" -ge 2 ] || die "recover needs 2 arguments"
  UPD=$1 LOG=$2
  LOCKD="$UPD/lock" JF="$UPD/journal"
  clean_path "$UPD" && clean_path "$LOG" || die "not a canonical absolute path"
  mkdir -p "$(dirname "$LOG")" 2>/dev/null
  if [ ! -f "$JF" ]; then echo "outcome=none"; exit 0; fi
  lock_acquire || { echo "outcome=busy"; exit 0; }
  trap 'lock_release' EXIT
  load_journal || { log "recovery: the journal is unreadable"; echo "outcome=stuck"; exit 0; }
  log "recovery: transaction $TX in state $J_STATE (cur=$CUR)"
  if [ -d "$CUR" ] && [ ! -e "$BAK" ]; then
    case "$J_STATE" in
      installed) echo "outcome=installed" ;;
      stuck) echo "outcome=stuck" ;;
      *)
        # preparing / prepared / aborted / rolled-back / swapping-before-the-first-move: the installed app was never replaced
        /bin/rm -rf "$NEW"
        /bin/rm -f "$JF"
        log "recovery: nothing was replaced; the installed app is intact"
        echo "outcome=rolled-back"
        ;;
    esac
  elif [ ! -e "$CUR" ] && [ -d "$BAK" ]; then
    # between the two renames: put the previous app back
    if /bin/mv "$BAK" "$CUR" 2>>"$LOG"; then
      /bin/rm -rf "$NEW"
      /bin/rm -f "$JF"
      log "recovery: the previous app was put back at $CUR"
      echo "outcome=rolled-back"
    else
      log "recovery FAILED: the previous app is at $BAK"
      echo "outcome=stuck"
    fi
  elif [ -d "$CUR" ] && [ -d "$BAK" ]; then
    # the new app is in place but the journal did not say "installed" yet
    if [ "$J_STATE" = "swapping" ] || [ "$J_STATE" = "installed" ]; then
      jwrite installed
      echo "outcome=installed"
    else
      echo "outcome=stuck"
    fi
  else
    log "recovery: neither the app nor its backup exist"
    echo "outcome=stuck"
  fi
  exit 0
}

cmd_finalize() {
  [ "$#" -ge 3 ] || die "finalize needs 3 arguments"
  UPD=$1 LOG=$2 WANT=$3
  LOCKD="$UPD/lock" JF="$UPD/journal"
  clean_path "$UPD" && clean_path "$LOG" || die "not a canonical absolute path"
  mkdir -p "$(dirname "$LOG")" 2>/dev/null
  load_journal || { echo "outcome=none"; exit 0; }
  [ "$TX" = "$WANT" ] && [ "$J_STATE" = "installed" ] && [ -e "$UPD/confirmed-$TX" ] || { echo "outcome=none"; exit 0; }
  lock_acquire || { echo "outcome=busy"; exit 0; } # the helper that is still waiting finalizes by itself
  trap 'lock_release' EXIT
  finalize_files
  log "transaction $TX confirmed; backup deleted"
  echo "outcome=confirmed"
  exit 0
}

CMD=$1
[ "$#" -gt 0 ] && shift
case "$CMD" in
  apply) cmd_apply "$@" ;;
  recover) cmd_recover "$@" ;;
  finalize) cmd_finalize "$@" ;;
  *) echo "usage: mac-apply-update.sh apply|recover|finalize ..." >&2; exit 2 ;;
esac
