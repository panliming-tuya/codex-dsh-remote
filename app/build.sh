#!/bin/bash
# 构建 DSH WebView APK（不依赖 Gradle）：aapt2 -> javac -> d8 -> zipalign -> apksigner.
set -euo pipefail

APP="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$APP/.." && pwd)"

# 先按 config.env 刷新 App 资源。
node "$ROOT/scripts/render-config.js" >/dev/null
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
BUILD_TOOLS="$SDK/build-tools/36.0.0"
PLATFORM="$SDK/platforms/android-36/android.jar"
JAVA_HOME_BIN="$(/usr/libexec/java_home -v 17)/bin"
OUT="$APP/build"
APK_UNSIGNED="$OUT/app-unsigned.apk"
APK_ALIGNED="$OUT/app-aligned.apk"
APK_FINAL="$ROOT/dsh-webview.apk"
KEYSTORE="$ROOT/keystore.jks"
ALIAS="dshweb"
PASS="dshweb-local"

for tool in aapt2 d8 zipalign apksigner; do
  [ -x "$BUILD_TOOLS/$tool" ] || { echo "缺少 $BUILD_TOOLS/$tool" >&2; exit 1; }
done
[ -f "$PLATFORM" ] || { echo "缺少 $PLATFORM" >&2; exit 1; }

rm -rf "$OUT"
mkdir -p "$OUT/res" "$OUT/gen" "$OUT/classes" "$OUT/dex"

# 1. resources
"$BUILD_TOOLS/aapt2" compile --dir "$APP/res" -o "$OUT/res/"

# 2. link resources + manifest into a resources-only APK and generate R.java
"$BUILD_TOOLS/aapt2" link \
  -o "$APK_UNSIGNED" \
  -I "$PLATFORM" \
  --manifest "$APP/AndroidManifest.xml" \
  --java "$OUT/gen" \
  --min-sdk-version 24 \
  --target-sdk-version 36 \
  --version-code 1 --version-name 1.0 \
  "$OUT/res"/*.flat

# 3. compile java against the platform
find "$APP/java" "$ROOT/android-shared/java" "$OUT/gen" -name '*.java' > "$OUT/sources.txt"
"$JAVA_HOME_BIN/javac" -source 8 -target 8 -bootclasspath "$PLATFORM" \
  -classpath "$PLATFORM" -d "$OUT/classes" @"$OUT/sources.txt" 2>&1 | grep -v 'bootstrap class path' || true

# 4. dex
"$BUILD_TOOLS/d8" --min-api 24 --lib "$PLATFORM" --output "$OUT/dex" \
  $(find "$OUT/classes" -name '*.class')

# 5. pack dex into the APK
cp "$APK_UNSIGNED" "$OUT/app-with-dex.apk"
(cd "$OUT/dex" && zip -q "$OUT/app-with-dex.apk" classes.dex)

# 6. align + sign
"$BUILD_TOOLS/zipalign" -f -p 4 "$OUT/app-with-dex.apk" "$APK_ALIGNED"

if [ ! -f "$KEYSTORE" ]; then
  "$JAVA_HOME_BIN/keytool" -genkeypair -keystore "$KEYSTORE" -alias "$ALIAS" \
    -storepass "$PASS" -keypass "$PASS" -keyalg RSA -keysize 2048 -validity 10950 \
    -dname "CN=OBCC DSH WebView, OU=OBCC, O=OBCC, L=Shanghai, C=CN" >/dev/null 2>&1
fi

"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-key-alias "$ALIAS" \
  --ks-pass "pass:$PASS" --key-pass "pass:$PASS" \
  --out "$APK_FINAL" "$APK_ALIGNED"

rm -f "$OUT/app-with-dex.apk"
echo "APK: $APK_FINAL"
"$BUILD_TOOLS/aapt2" dump badging "$APK_FINAL" | sed -n '1,3p'
