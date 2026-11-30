#!/usr/bin/env bash
# Screenshot from the TV (strips vendor debug text printed before the PNG).
ADB="${ADB:-$LOCALAPPDATA/Android/Sdk/platform-tools/adb}"
"$ADB" exec-out screencap -p > "$1.raw" && python -c "import sys;d=open(sys.argv[1],'rb').read();open(sys.argv[2],'wb').write(d[d.find(b'\x89PNG'):])" "$1.raw" "$1" && rm -f "$1.raw"
