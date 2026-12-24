#!/usr/bin/env bash
# Installs the release APK on a running emulator and signs up through the real UI.
set -o pipefail
report=""; failed=0
trap 'echo "::notice title=Android report::$report"' EXIT
note() { report+="$1%0A"; echo "$1"; }
screen() { adb shell rm -f /sdcard/ui.xml; adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml 2>/dev/null || true; }
centre() { grep -oE 'bounds="[^"]+"' | grep -oE '[0-9]+' | tr '\n' ' ' | awk '{print int(($1+$3)/2), int(($2+$4)/2)}'; }
wait_for() {
  local now
  for _ in $(seq 40); do
    now=$(screen)
    grep -q "$1" <<<"$now" && return 0
    # The emulator's own launcher sometimes hangs and its dialog covers the app.
    if grep -q "Launcher isn't responding\|System UI isn't responding" <<<"$now"; then
      adb shell input tap $(tr '>' '\n' <<<"$now" | grep 'text="Wait"' | centre)
    fi
    sleep 2
  done
  return 1
}
shot() { adb exec-out screencap -p > "device-$1.png"; }
# Texts on screen, newest layer last: open dialogs come after the page beneath them.
texts() { screen | grep -oE '(text|content-desc)="[^"]+"' | sed 's/%/%25/g' | tail -14 | tr '\n' ' '; }
check() { if wait_for "$2"; then note "PASS  $1"; else note "FAIL  $1. On screen: $(texts)"; failed=1; fi; }
tap() { # centre of the last node whose text or description matches
  local b; b=$(screen | tr '>' '\n' | grep -E "(text|content-desc)=\"$1\"" | tail -1 | grep -oE 'bounds="[^"]+"' | grep -oE '[0-9]+' | tr '\n' ' ')
  [ -n "$b" ] || { note "FAIL  could not find $1"; failed=1; return; }
  set -- $b; adb shell input tap $((($1+$3)/2)) $((($2+$4)/2)); sleep 1
}
field() { # centre of the nth text field
  local b; b=$(screen | tr '>' '\n' | grep 'class="android.widget.EditText"' | sed -n "$1p" | grep -oE 'bounds="[^"]+"' | grep -oE '[0-9]+' | tr '\n' ' ')
  [ -n "$b" ] || { note "FAIL  text field $1 not found"; failed=1; return; }
  set -- $b; adb shell input tap $((($1+$3)/2)) $((($2+$4)/2)); sleep 1
}
# The same by sight, for screens the app opened itself. See see.py.
see() { adb exec-out screencap -p > now.png; "${PYTHON:-python3}" tests/live/see.py now.png "$@"; }
check_seen() { # name, then any of these phrases
  local name=$1 phrase; shift
  for _ in $(seq 20); do
    for phrase in "$@"; do see "$phrase" >/dev/null && { note "PASS  $name"; return; }; done
    sleep 2
  done
  note "FAIL  $name. Seen: $(see)"; failed=1
}
tap_seen() { # scrolls down when the phrase is below the fold
  local at
  for _ in $(seq 6); do
    at=$(see "$1") && { adb shell input tap $at; sleep 2; return; }
    adb shell input swipe 540 1800 540 1000 400; sleep 2
  done
  note "FAIL  could not see $1. Seen: $(see)"; failed=1
}
# A freshly booted emulator is slow; "isn't responding" dialogs would cover the app.
adb wait-for-device
adb shell settings put global hide_error_dialogs 1
sleep 20
adb install -r "$1" && note "PASS  installs" || { note "FAIL  installs"; failed=1; }
adb logcat -c
adb shell am start -W -n com.omuxvi.muxi/.MainActivity
check "opens to the sign-in screen" 'Welcome back'
shot 1-signin
tap 'Create an account'
# In pieces: long input is dropped when the emulator is busy.
field 1; for part in muxi-ci-device- "$(date +%s)" @ omuxvi .com; do adb shell input text "$part"; sleep 2; done
field 2; adb shell input text "Pw$(openssl rand -hex 10)"
shot 2-keyboard
adb shell input keyevent 66
check "signs up against the real backend" 'How can I help'
[ $failed = 0 ] || exit 1
shot 3-home
tap 'Talk to Muxi'
check "asks for the microphone" 'record audio'
tap 'While using the app'
check_seen "live voice connects" 'listening' 'speaking'
shot 4-voice
adb shell input keyevent 4; sleep 2
check_seen "back closes voice" 'deepthink' 'message muxi'
tap 'Open menu'; sleep 1
tap_seen 'settings'
check_seen "settings open" 'signed in as' 'personality' 'your name'
shot 5-settings
tap_seen 'delete account'
adb shell input text DELETE; sleep 2; shot 6-delete
adb shell input keyevent 66
check_seen "account deleted" 'welcome back'
shot 7-end
crash=$(adb logcat -d | grep -A2 'FATAL EXCEPTION' | grep 'Process: com.omuxvi.muxi' | head -5)
[ -z "$crash" ] && note "PASS  no crashes" || { note "FAIL  crash: $crash"; failed=1; }
[ $failed = 0 ] || note "Log: $(adb logcat -d --pid="$(adb shell pidof com.omuxvi.muxi)" | grep -E " [EW] " | cut -c20-200 | tail -12 | sed 's/%/%25/g' | tr '
' '~' | sed 's/~/%0A/g')"
exit $failed
