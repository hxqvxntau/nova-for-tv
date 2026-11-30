#!/usr/bin/env bash
# Build the release APK into dist/ (and install it with --install).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
node "$ROOT/scripts/build-web.mjs" > /dev/null
cmd //c "subst N: /D" > /dev/null 2>&1 || true
cmd //c "subst N: $(cygpath -w "$ROOT")" > /dev/null
trap 'cmd //c "subst N: /D" > /dev/null 2>&1 || true' EXIT
export JAVA_HOME="${JAVA_HOME:-/c/Program Files/Android/Android Studio/jbr}"
(cd /n/android && ./gradlew assembleRelease --no-daemon --console=plain -q)
VERSION=$(sed -n "s/.*versionName '\(.*\)'.*/\1/p" "$ROOT/android/app/build.gradle")
APK="$ROOT/dist/NOVA-TV-$VERSION.apk"
mkdir -p "$ROOT/dist"
cp /n/android/app/build/outputs/apk/release/app-release.apk "$APK"
BUILT=$("$LOCALAPPDATA/Android/Sdk/build-tools/36.0.0/aapt2" dump badging "$APK" | sed -n "s/.*versionName='\([^']*\)'.*/\1/p")
[ "$BUILT" = "$VERSION" ] || { echo "APK version $BUILT != $VERSION" >&2; exit 1; }
echo "$APK"
if [ "${1:-}" = "--install" ]; then "${ADB:-$LOCALAPPDATA/Android/Sdk/platform-tools/adb}" install -r "$APK"; fi
