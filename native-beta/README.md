# Bijak Laras Lab · Android native 0.1

Eksperimen bebas di branch `beta/native-compose-rust`. APK `my.bijaklaras.app.nativebeta` dipasang bersebelahan dengan APK stabil dan beta lama. Tiada akses kepada profil atau sandaran versi asal. Tiada WebView, npm atau akses rangkaian diperlukan oleh pemain.

## Cuba pada telefon
1. Ambil artifak **signed-native-lab** daripada run hijau **Native Compose Rust Lab**, ekstrak dan pasang BijakLaras-Lab.apk. Abaikan artifak staging yang belum ditandatangani.
2. Mulakan pada volume telefon rendah. Pilih satu fail muzik tempatan mono/stereo. Tekan Main. Lagu diulang penuh. Seret bar masa untuk melompat.
3. Laras Bass 85 Hz, Body 250 Hz (PK Q 1 eksperimen), Vokal 2 kHz dan Treble 4.8 kHz. Tukar suis untuk banding EQ dengan neutral. Kedua-duanya menggunakan preamp tetap −16 dB. Ini bukan loudness matching atau jaminan paras akustik.
4. Uji reset, tukar lagu, cabut fon telinga, kehilangan fokus dan pergi ke latar. Pemain sepatutnya berhenti sementara di latar. Pilihan fail dan kawalan hanya untuk sesi semasa.

## Seni bina dan ujian
Compose dan AndroidViewModel mengurus keadaan sesi. Media3 menghantar PCM16 melalui RustEq dan JNI ke Rust. Penapis RBJ menggunakan f64 dengan pelicinan gain sekitar 15 ms. Memori penapis berasingan bagi setiap saluran dikosongkan pada flush. Output melalui audio Android biasa. Tiada mod USB eksklusif, limiter produksi, AutoEQ, IEF, Smart Loop, Peak & Dip, eksport, Room, migrasi profil atau My Sound dalam prototaip ini. Kekalkan aplikasi stabil untuk penalaan sebenar.

Dari root repo, gunakan Linux x86_64 dengan JDK 21, SDK 36, NDK terkini (tetapkan ANDROID_NDK_HOME), gcc, rustc dan rustup.

```sh
rustup target add aarch64-linux-android x86_64-linux-android
bash native-beta/tests/check.sh
bash android/gradlew -p native-beta assembleDebug
```

Ujian hos membandingkan 24 set pekali dengan biquadCoeffs TypeScript pada db955e9 (gain minimum dan maksimum pada 44.1, 48 dan 96 kHz), memeriksa respons Body dan bypass, serta memanggil JNI daripada JVM. Ujian ini tidak menggantikan semakan playback pada telefon. Binaan menggunakan ikon asal dan Gradle wrapper projek Android. APK stabil dan PWA mempunyai workflow berasingan.
