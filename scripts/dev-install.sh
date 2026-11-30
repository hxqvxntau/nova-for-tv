#!/usr/bin/env bash
# Rebuild web + debug APK and install it on the connected device/emulator.
# Gradle runs from a subst drive because the project path may contain Cyrillic.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd -W 2>/dev/null || pwd)"
node "$ROOT/scripts/build-web.mjs" > /dev/null
cmd //c "subst N: /D" > /dev/null 2>&1 || true
cmd //c "subst N: $(cygpath -w "$ROOT")"
export JAVA_HOME="${JAVA_HOME:-/c/Program Files/Android/Android Studio/jbr}"
(cd /n/android && ./gradlew assembleDebug --no-daemon --console=plain -q 2>&1 | grep -viE "warning|restricted|native-access|blocked in a future|experimental|current default" || true)
ADB="${ADB:-$LOCALAPPDATA/Android/Sdk/platform-tools/adb}"
"$ADB" install -r /n/android/app/build/outputs/apk/debug/app-debug.apk
