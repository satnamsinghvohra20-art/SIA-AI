#!/bin/bash
set -eu
cd "$(dirname "$0")"
: "${PLATFORM:?Set PLATFORM to Android 35 android.jar}" "${TOOLS:?Set TOOLS to SDK build-tools directory}"
: "${KEYSTORE:?Set KEYSTORE to signing keystore}" "${PASSFILE:?Set PASSFILE to keystore password file}"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
mkdir "$out/classes"
if [ -n "${ECJ:-}" ]; then
  java -jar "$ECJ" -1.8 -proc:none -classpath "$PLATFORM" -d "$out/classes" Assistant.java
else
  javac --release 8 -classpath "$PLATFORM" -d "$out/classes" Assistant.java
fi
"$TOOLS/d8" --min-api 23 --lib "$PLATFORM" --output "$out" "$out"/classes/app/sia/assistant/*.class
"$TOOLS/aapt2" compile --dir res -o "$out/res.zip"
mkdir "$out/ui"
cp assets/index.html ../client/phone.js ../client/phone.css "$out/ui/"
"$TOOLS/aapt2" link -A "$out/ui" -I "$PLATFORM" --manifest AndroidManifest.xml -o "$out/base.apk" "$out/res.zip"
(cd "$out" && zip -q base.apk classes.dex)
"$TOOLS/zipalign" -f 4 "$out/base.apk" "$out/aligned.apk"
apk="${OUTPUT:-SiaAssistant.apk}"
"$TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass "file:$PASSFILE" --out "$apk" "$out/aligned.apk"
"$TOOLS/apksigner" verify --verbose "$apk"
"$TOOLS/aapt" dump badging "$apk" | head -12
