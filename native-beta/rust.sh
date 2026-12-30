set -eu
tools="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin"
for pair in aarch64:arm64-v8a x86_64:x86_64; do
  target="${pair%:*}-linux-android"
  dest="build/rust/${pair#*:}"
  mkdir -p "$dest"
  rustc --edition=2021 --target "$target" -C opt-level=3 -C panic=abort --crate-type staticlib src/main/rs/dsp.rs -o "build/$target.a"
  "$tools/${target}26-clang" -O2 -shared -fPIC src/main/rs/bridge.c "build/$target.a" \
    -Wl,-z,max-page-size=16384 -Wl,--exclude-libs,ALL -Wl,--no-undefined -lm -ldl -llog -o "$dest/liblaras.so"
done
