# Bijak Laras

**Neutralkan ke IEF Preference 2025, laras 3 kawalan ortogonal mengikut telinga, dapat Personal PEQ mesra perkakasan (5–10 band), dan bina profil bunyi peribadi merentas pelbagai IEM — terus dari telefon anda.**

**Android:** [Muat turun APK rasmi terkini](https://github.com/ziyadizuhir-png/BijakLaras/releases/latest/download/BijakLaras.apk) · [Semua releases](https://github.com/ziyadizuhir-png/BijakLaras/releases)

**Buka Terus (PWA):** [https://ziyadizuhir-png.github.io/BijakLaras/](https://ziyadizuhir-png.github.io/BijakLaras/)

**Bijak Laras** (PWA & Android APK) ialah aplikasi penalaan IEM *local-first* berreka bentuk **Soundprint (*Quiet Precision*)** — tema gelap lembut **Space Graphite** yang direka untuk kegunaan satu tangan pada telefon pintar. Ia berjalan sebagai **Offline PWA** (GitHub Pages) dan **Android APK natif (Capacitor 8)**. Semua pemprosesan audio Cytomic TPT SVF / RBJ biquad, analisis spektrum FFT, pengiraan AutoEQ, dan penyimpanan profil dijalankan secara lokal pada peranti tanpa menghantar fail muzik atau data ke internet.

---

## Platform dan hala tuju

| Platform | Branch | Penerbitan |
| --- | --- | --- |
| Android APK (fokus pembangunan) | [main](https://github.com/ziyadizuhir-png/BijakLaras/tree/main) | GitHub Releases, binaan rasmi bertandatangan |
| PWA (versi v2.4 dikekalkan) | [pwa](https://github.com/ziyadizuhir-png/BijakLaras/tree/pwa) | GitHub Pages, penerbitan manual daripada kod branch pwa |

PWA kekal pada URL asal. Perubahan APK tidak diterbitkan secara automatik ke PWA. Apabila mahu mengeluarkan versi web, kemas kini branch `pwa`, kemudian jalankan workflow **Deploy Bijak Laras to GitHub Pages** secara manual dari branch `main`; proses tersebut mengambil kod `pwa` secara eksplisit. Perubahan khusus Android tidak perlu dibawa ke PWA. Sandaran JSON dan identiti APK asal dikekalkan.

---

## Mengapa Bijak Laras?

Kebanyakan alat EQ terus memaksa IEM anda mengikut satu graf sasaran generik atau membiarkan anda melaras terlalu banyak slider bertindih di atas *stock tuning* yang sangat berbeza. **Bijak Laras** membalikkan proses ini:

1. Semua IEM disamakan dahulu ke asas **IEF Preference 2025** (diasingkan secara ketat bagi rig **B&K 5128** dan **IEC-711**) dengan penjajaran **Midband Median (`200–3,000 Hz`)** supaya titik mula terus sedap didengar, konsisten, dan jimat *headroom*.
2. Anda melaras mengikut telinga menggunakan **3 kawalan utama sahaja** (tanpa graf atau angka dB yang mempengaruhi persepsi).
3. Sistem memisahkan **citarasa umum (`Layer A`)** daripada **pembetulan *Peak & Dip* khusus IEM (`Layer B`)**, sambil tetap menjana **Personal PEQ siap guna** yang diselaraskan dengan had perkakasan anda (`Standard 10-Band`, `Protocol Micro 8`, `TWS 5-Band PK`, atau profil tersuai).

---

## Aliran Kerja Utama

### 1. Samakan Secara Senyap (`Asas IEF 2025` & Purata `L + R`)
- Import **1 fail** atau **2 fail (`L + R`)** data *Frequency Response* (`.txt` / `.csv` daripada Squiglink, REW, atau AutoEq) beserta label rig pengukuran (`B&K 5128`, `IEC-711`, atau `Lain-lain`) yang diasingkan sepenuhnya.
- Apabila 2 fail dipilih, aplikasi menyelaraskan paras median `300–3,000 Hz`, mempuratakan L + R dalam domain dB, dan mengeluarkan **amaran ketidakseimbangan saluran** jika perbezaan melebihi **`2.5 dB`** di bawah `4 kHz`.
- Di belakang tabir, aplikasi memadankan respons ke sasaran **IEF Preference 2025** pada grid **48 PPO** menggunakan enjin **RBJ Biquad** dengan penjajaran **Midband Median (`200–3,000 Hz`)**, penalaan penuh di bawah **5 kHz**, zon peralihan **5–5.5 kHz**, dan *weight taper* licin sehingga **10 kHz** (`0` di atas 10 kHz).

### 2. Laras 3 Kawalan Ortogonal — Telinga Dahulu, Mata Kemudian
Mainkan fail muzik lokal (FLAC, WAV, MP3) terus dalam aplikasi bersama **Smart Loop** (analisis FFT lokal melalui Web Worker dengan penapis sebaran spektrum & modulasi vokal anti-sine tulen untuk memilih segmen bass/vokal/treble yang tepat). Tanpa graf FR dan tanpa angka dB di skrin utama, laras hanya 3 kawalan dengan pertindihan terhad (Hibrid C) dengan butang *reset* per-slider:
- **Bass** (*Ringan · Neutral · Padat*) — `LSC 85 Hz`, `Q 0.707` (`-6.0` hingga `+5.0 dB`) untuk kawalan sub-bass dan *kick punch* yang bersih tanpa mengorek *lower-mids* (`150–400 Hz`)
- **Vokal** (*Santai · Neutral · Dekat*) — `PK 2000 Hz`, `Q 0.8` (`-3.5` hingga `+3.5 dB`) untuk kehadiran vokal semula jadi dengan peralihan sekata ke *treble*
- **Treble** (*Lembut · Neutral · Cerah*) — `HSC 4800 Hz`, `Q 0.707` (`-5.0` hingga `+6.0 dB`) untuk liputan penuh *lower-treble* hingga *air* tanpa *dead zone* `4.5–8 kHz` dan hampir sifar *bleed* pada vokal (`+0.09 dB` @ 2 kHz)

**Enjin Audio Cytomic TPT SVF & Kawalan Volume Konsisten:**
- **AudioWorklet Cytomic TPT SVF (`Float64Array`):** Direka untuk padanan respons dengan RBJ Bilinear (rujuk ujian numerik) untuk kesemua `PK`/`LSC`/`HSC` (*custom Q*) sambil kekal pasif dan bebas bunyi *click/zipper* semasa melaras slider secara langsung.
- **Master Volume Slider (Enjin Sahaja):** Pelaras logaritma (`-40 dB` hingga `0 dB`) dengan **Track Loudness Trim** (`-14 dBFS RMS`) dan simpanan `listeningTrimDb` per-IEM. Nilai volume ini **tidak pernah dimasukkan** ke dalam DSP, `Auto-Preamp`, `My Sound`, atau fail eksport.

### 3. Semak Peak & Dip (Post-EQ — Smartphone-First)
Helaian **Peak & Dip** direka untuk kegunaan satu tangan tanpa *scroll* ulang-alik:
- **Sticky Top Dock:** *Frequency Scrubber* (`4–12 kHz` lalai atau `20–16 kHz`), paparan Hz, butang pantas `Main Nada` / `Henti`, `Auto-Sweep`, dan `Jiran A·B·C` sentiasa melekat di bahagian atas.
- **Suis 2-Mod (`1. Cari & Tanda` / `2. Laras Halus`):** Penandaan 3-titik (`Mula · Puncak · Tamat`) dengan anggaran `Q` RBJ digital, butang `Potong Peak` (utama) dan `Isi Dip` (konservatif), serta ruang `Laras Halus` untuk `Uji Local Sweep`, `Filter ON/OFF`, `Gain`, `Q`, `Fc`, dan kawalan kekuatan global `0–100%`.
- **Pengesahan *Re-Seat* 1-Ketik (Pilihan):** Menandakan penapis puncak `6–14 kHz` sebagai `Re-Seat ✓` selepas pengguna mencabut dan memasang semula IEM bagi membezakan resonans sebenar daripada kesan kedalaman sisipan.
- **Analisa Pertindihan Gabungan (`Layer 0 + A + B`) & Stale Detection:** Mengesan pertindihan merentas keseluruhan bandwidth `-3 dB`, *cumulative boost*, *excessive cut*, dan pembatalan penapis berlawanan arah tanpa memadam penapis secara automatik.

### 4. Personal PEQ Mesra Perkakasan & Eksport Pelbagai Format
- **Pratonton & Eksport Selari:** Audio pratonton, preamp, metrik ralat (`RMSE`, `Weighted RMSE`, `Max Error`, `Local Resonance Error`), dan fail eksport sentiasa menggunakan hasil konsolidasi serta had perkakasan yang sama.
- **Profil Perkakasan Fleksibel (Disimpan Automatik):**
  - **`Standard 10-Band`** — 10 band `PK + Shelf` (sesuai untuk AutoEq, Wavelet, Poweramp, dan Moondrop Pudding 10-band).
  - **`Protocol Micro 8`** — 8 band `PK + Shelf`, `-10..+10 dB`, `Q 0.1–10`, dengan **preamp integer 1 dB** (dibundarkan ke bawah secara selamat) sedia untuk USB DAC **CrinEar Protocol Micro** melalui import fail dalam **Contour** di Android.
  - **`TWS 5-Band PK`** — 5 band `PK Sahaja` dengan Adaptive Band Allocation automatik.
  - **`Tersuai`** — kawalan berasingan bagi bilangan band (`1–10`), `PK Sahaja` vs `PK + Shelf`, **Langkah Preamp (`0.1 dB` / `1 dB DAC`)**, Gain Minimum/Maksimum berasingan, serta Q Minimum/Maksimum berasingan.
- **Hybrid + Adaptive Band Allocation (`cd-rbj-v1.2`) & Kuantisasi Perkakasan:** Mengekalkan laluan pantas Hybrid pada 8–10 band, mengaktifkan Adaptive Band Allocation secara automatik pada perkakasan kekangan (`<= 6 band`), dan menyokong kuantisasi langkah perkakasan (`quantizePEQForHardware`).
- **3 Mod & 4 Cara Eksport:** `Penuh` | `Laras` | `Peak/Dip` → **Salin PEQ**, **AutoEq `.txt`**, **Wavelet 127-band GraphicEQ `.txt`**, dan **Poweramp Equalizer `.json`**.

### 5. Ujian Buta A/B (Pilihan) & Enjin Statistik `My Sound`
- **Blind A/B Bebas Penalti (Bukan Wajib):** Ujian buta A/B berfungsi sebagai pengesahan pendengaran pilihan tanpa mengenakan penalti pemberat terhadap sesi biasa. Menyokong 5 pusingan berimbangan & rawak + **1 catch trial**, potongan Smart Loop automatik, tempoh dengar minimum **3.0 saat** per slot, pilihan **Tiada Beza**, serta padanan kelantangan `Auto` (K-Weighting) diwajibkan sepanjang Blind A/B dan ABX. Tetapan pengguna (`Auto` / `Off` / `Manual`) dipulihkan selepas selesai, langkau atau tutup sheet; trim manual dikekalkan.
- **Enjin Statistik `My Sound` (Coverage-Aware):** Menggunakan **Huber Robust Averaging**, **Effective Sample Size ($N_{\text{eff}}$)**, **Unbiased Weighted Standard Deviation (Bessel)**, **Coverage-Aware Confidence Band** (tidak pernah melaporkan keyakinan tinggi di luar julat pengukuran sebenar `minMeasuredHz..maxMeasuredHz`), **Leave-One-Out Cross-Validation (LOOCV)**, **Circular Learning Protection**, dan deduplikasi peringkat IEM (mengasingkan `Layer B` daripada statistik tonal, mengecualikan sesi legasi JM-1, dan `listeningTrimDb` sepenuhnya).

### 6. Keupayaan Natif Android (Capacitor 8)
Apabila dibina sebagai aplikasi Android (tanpa menjejaskan Web/PWA):
- **Android `AudioGuard` (API 33+ Active Route & Focus Guard):** Plugin natif Bijak Laras (`ACTION_AUDIO_BECOMING_NOISY`, `AudioDeviceCallback`, `AudioManager.getAudioDevicesForAttributes(USAGE_MEDIA)` pada Android 13+, dan `AudioFocusRequest` dengan *sequence guard*) yang menghalang main balik/sweep jika fokus ditolak, menghentikan nada *sweep* serta menjeda muzik apabila DAC/kabel tercabut, dan melaporkan laluan output yang dikesan (`USB DAC` / `3.5mm Wired` / `Bluetooth` / `Speaker`).
- **Trek Rujukan Kekal Tanpa Lonjakan RAM:** Penulisan bercebisan `1.5 MB` dan pembacaan melalui `Capacitor.convertFileSrc()` (tanpa membina satu rentetan Base64 penuh semasa bacaan) untuk fail FLAC/WAV besar, bersama cermin pemulihan automatik (`Directory.Data`) bagi pangkalan data IEM & sesi.
- **Integrasi Sistem:** `KeepAwake` semasa *sweep* aktif, maklum balas **Haptics** lembut, `StatusBar` gelap Space Graphite, dan eksport terus ke **Downloads/BijakLaras** pada Android 10 ke atas. Android terdahulu menggunakan pemilih lokasi simpan. PWA menggunakan muat turun pelayar.

---

## Seni Bina Ringkas

| Komponen | Teknologi |
| :--- | :--- |
| **Antaramuka** | Vite + React 19 + TypeScript (Strict) + Tailwind CSS 4 (*Soundprint / Quiet Precision*) |
| **Enjin DSP** | Pure TypeScript (`48 PPO`, RBJ Biquad, Midband Median AutoEQ, L/R Averager, Hybrid + Adaptive Consolidator `cd-rbj-v1.2`, ITU-R BS.1770-4 K-Weighting, Coverage-Aware Huber + LOOCV My Sound) |
| **Enjin Audio** | Web Audio API + AudioWorklet **Cytomic TPT SVF (`Float64Array`)**, Shared Post-EQ Bus, Track Loudness Trim, Log Master Volume, Limiter, Smart Loop Web Worker (Anti-Sine Vocal Guard) |
| **Storan & Natif** | IndexedDB (`Dexie.js`) + Capacitor 8 Android Shell (`AudioGuard` API 33+, Zero-Base64 Streaming Reference Track, Filesystem Mirror, Downloads, Haptics, KeepAwake, StatusBar) |
| **Ujian Unit** | Vitest (ujian automatik meliputi DSP, TPT SVF, Audio, DB/Backup, Native Mirror, MVIP Audit Regressions, dan i18n `ms`/`en`) |

---

## Pembangunan & Ujian Lokal

```bash
npm ci
npm run typecheck
npm test

# Bina Web PWA pada branch pwa (penerbitan manual)
npm run build

# Bina & segerakkan projek Android (Capacitor 8)
npm run cap:sync
npm run cap:android
```

### Muat Turun Android APK

1. Buka [GitHub Releases terkini](https://github.com/ziyadizuhir-png/BijakLaras/releases/latest).
2. Muat turun **BijakLaras-v<versi>.apk** bagi release pilihan, atau [BijakLaras.apk](https://github.com/ziyadizuhir-png/BijakLaras/releases/latest/download/BijakLaras.apk) untuk versi terkini. Tidak perlu ZIP.
3. Pasang terus. APK baru dengan package ID dan sijil asal serta versionCode lebih tinggi boleh dikemas kini tanpa membuang aplikasi lama. Buat backup JSON dahulu jika ragu.

**Versi:** APK rasmi menggunakan nombor versi ringkas daripada larian Android CI (15 → v1.5, 16 → v1.6, 20 → v2.0). Nama APK, paparan dalam app dan tajuk Release menggunakan versi yang sama. Nombor versionCode Android kekal meningkat secara dalaman; PWA/lokal mengikuti SemVer dalam package.json. Setiap build main yang lulus semakan tandatangan dan identiti diterbitkan dalam Releases. PR hanya menguji binaan dengan kunci sementara. Rujuk [Android signing](docs/ANDROID-SIGNING.md). Release lama kekal boleh dirujuk.

### Diagnostik tempatan / lapor bug

Buka **Settings → Diagnostics → Bug log**. Eksport fail JSON atau salin log selepas masalah berlaku. Rekod mengandungi sehingga 180 peristiwa berkaitan playback, audio focus, output, konteks audio, sweep dan ralat serta versi/build. Tiada audio, nama lagu, profil atau pengecam peranti; tiada penghantaran automatik. Sertakan langkah menghasilkan masalah, jenis output dan versi Android. Semakan numerik atau CI tidak menggantikan ujian pada telefon sebenar.

### Panduan pembangunan dengan agent

- [AGENT.md](AGENT.md) ialah kontrak produk, DSP, privasi, data dan release.
- [AGENTS.md](AGENTS.md) menunjuk panduan utama kepada coding agent.
- [Skills projek](.agents/skills/) meliputi DSP/HpTF, penyelidikan audio, Android, UI/UX, diagnostik/QA dan release.
- Kajian terlebih dahulu sebelum menyentuh algoritma; kekalkan fungsi yang sedia baik, dan laporkan hasil ujian sebenar.

---

## Pasang Sebagai App (Offline PWA)
1. Buka [https://ziyadizuhir-png.github.io/BijakLaras/](https://ziyadizuhir-png.github.io/BijakLaras/) sekali semasa ada sambungan internet supaya fail aplikasi disimpan ke cache.
2. **Android (Chrome):** Buka ikon tetapan (gear) → **Pasang Aplikasi** *(atau menu Chrome → Install app)*.
3. **iOS (Safari):** Tekan **Share → Add to Home Screen**.

---

## Amaran Keselamatan Pendengaran & Lesen
Sentiasa mulakan ujian *sweep* atau *warble* pada paras kelantangan rendah. Aplikasi mengehadkan isyarat ujian secara perisian (`-28 dBFS RMS` + *hard limiter*), namun paras bunyi fizikal tetap bergantung pada DAC/amp, sensitiviti IEM, dan tetapan kelantangan sistem anda.

Dilesenkan di bawah [MIT License](./LICENSE).

### Smart Loop dan My Sound

Pilih hingga tiga fail serentak. Set berbilang lagu kekal dalam sesi semasa. Buka **Lagu dimuatkan** untuk nama dan ranking setiap kategori. Full ialah petikan seimbang. Lagu penuh dan anjakan manual boleh membaca semula fail. Seret untuk pratonton kedudukan dalam loop dan lepaskan untuk seek sekali.

- **Smooth** ialah sasaran eksport 48 PPO. AutoEQ menggunakan pelicinan sama dengan pemberat berasingan untuk tona dan resonans. **Raw** memaparkan preference sebelum smoothing. **Realized** mengekalkan anggaran respons selepas Layer 0 dan A. Jalur ±σ untuk Raw dan Smooth menunjukkan variasi tonal sebelum potongan peak dan pelicinan. Realized menunjukkan variasi respons IEM.
- Bagi sesi IEF, gunakan respons Layer A relatif kepada 1 kHz. Sesi bermula daripada My Sound tiada salinan lengkap sasaran permulaan dalam backup. Gunakan anggaran respons Layer 0 bersama FR asal dan kurangkan sumbangannya antara 8 dan 10 kHz. Gaussian pada delta beralih daripada 1/6 ke 1/3, 1/2 dan 1 oktaf. Ini parameter eksperimen.
- **Personal Resonance** menyenaraikan peak atau dip aktif sejenis dalam 1/6 oktaf pada sekurang-kurangnya dua IEM berbeza dalam rig sama. Smooth dan eksport memasukkan purata potongan peak berulang, termasuk yang sementara. Dip kekal setempat. Semasa refit, peak aktif bertindih dikecualikan daripada sasaran AutoEQ untuk mengelakkan potongan berganda.
- Diagnostik mengukur masa decode, analisis, persediaan dan penukaran dalam aplikasi. Saiz cache mengira PCM dan spektrum petikan sahaja. Masa ke output fizikal dan jumlah RAM Android tidak diukur.

- **AutoEQ** memerlukan dua IEM bebas yang sepadan. Pada 6 kHz ke atas, kedua-duanya mesti disahkan melalui Re-Seat. Edit frekuensi, gain atau Q membatalkan pengesahan tersebut. Sesi yang hanya menerima My Sound tanpa pelarasan bermakna tidak mengesahkan dirinya sendiri.
- **Pemberat eksperimen** untuk 2 / 3+ IEM ialah 60% / 100% bagi peak disahkan, atau 25% / 60% bagi peak sementara di bawah 6 kHz. Darabkan dengan bahagian IEM yang menyokong peak dalam kalangan IEM yang meliputi julatnya. Selepas dua pengesahan, hanya potongan disahkan digunakan untuk AutoEQ. Ini bukan kebarangkalian klinikal.
- **Eksport Android** disimpan dalam Downloads/BijakLaras pada Android 10 ke atas. Versi lebih lama membuka pemilih lokasi. Jika berpindah daripada APK beta, eksport sandaran JSON dahulu dan pulihkan dalam aplikasi stabil yang dipasang berasingan.
