set -eu
cd "$(dirname "$0")/.."
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
rustc --edition=2021 --test src/main/rs/dsp.rs -o "$dir/eq-test"
"$dir/eq-test"
rustc --edition=2021 -C panic=abort --crate-type staticlib src/main/rs/dsp.rs -o "$dir/libeq.a"
gcc -shared -fPIC -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/linux" src/main/rs/bridge.c "$dir/libeq.a" -lm -ldl -lpthread -o "$dir/liblaras.so"
javac -d "$dir" tests/RustEq.java
java -ea -Djava.library.path="$dir" -cp "$dir" my.bijaklaras.lab.RustEq
