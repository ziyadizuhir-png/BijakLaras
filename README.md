# Bijak Laras

**Neutralkan ke IEF Preference 2025, laras 3 kawalan ortogonal mengikut telinga, dapat Personal PEQ mesra perkakasan (5–10 band), dan bina profil bunyi peribadi merentas pelbagai IEM — terus dari telefon anda.**

**Buka Terus (PWA):** [https://ziyadizuhir-png.github.io/BijakLaras/](https://ziyadizuhir-png.github.io/BijakLaras/)

**Bijak Laras** (`v2.0.0`) ialah aplikasi penalaan IEM *local-first* berreka bentuk **Soundprint (*Quiet Precision*)** — tema gelap lembut **Space Graphite** yang direka untuk kegunaan satu tangan pada telefon pintar. Ia berjalan sebagai **Offline PWA** (GitHub Pages) dan **Android APK natif (Capacitor 8)**. Semua pemprosesan audio Cytomic TPT SVF / RBJ biquad, analisis spektrum FFT, pengiraan AutoEQ, dan penyimpanan profil dijalankan secara lokal pada peranti tanpa menghantar fail muzik atau data ke internet.

---

## Mengapa Bijak Laras?

Kebanyakan alat EQ terus memaksa IEM anda mengikut satu graf sasaran generik atau membiarkan anda melaras terlalu banyak slider bertindih di atas *stock tuning* yang sangat berbeza. **Bijak Laras** membalikkan proses ini:

1. Semua IEM disamakan dahulu ke asas **IEF Preference 2025** (diasingkan secara ketat bagi rig **B&K 5128** dan **IEC-711**) dengan penjajaran **Midband Median (`200–3,000 Hz`)** supaya titik mula terus sedap didengar, konsisten, dan jimat *headroom*.
2. Anda melaras mengikut telinga menggunakan **3 kawalan ortogonal besar sahaja** (tanpa graf atau angka dB yang mempengaruhi persepsi).
3. Sistem memisahkan **citarasa umum (`Layer A`)** daripada **pembetulan *Peak & Dip* khusus IEM (`Layer B`)**, sambil tetap menjana **Personal PEQ siap guna** yang diselaraskan dengan had perkakasan anda (10-band, TWS 5-band PK, atau profil tersuai seperti Moondrop Pudding).

---

## Aliran Kerja Utama

### 1. Samakan Secara Senyap (`Asas IEF 2025` & Purata `L + R`)
- Import **1 fail** atau **2 fail (`L + R`)** data *Frequency Response* (`.txt` / `.csv` daripada Squiglink, REW, atau AutoEq) beserta label rig pengukuran (`B&K 5128`, `IEC-711`, atau `Lain-lain`) yang diasingkan sepenuhnya.
- Apabila 2 fail dipilih, aplikasi menyelaraskan paras median `300–3,000 Hz`, mempuratakan L + R dalam domain dB, dan mengeluarkan **amaran ketidakseimbangan saluran** jika perbezaan melebihi **`2.5 dB`** di bawah `4 kHz`.
- Di belakang tabir, aplikasi memadankan respons ke sasaran **IEF Preference 2025** pada grid **48 PPO** menggunakan enjin **RBJ Biquad** dengan penjajaran **Midband Median (`200–3,000 Hz`)**, penalaan penuh di bawah **5.5 kHz**, dan *weight taper* licin sehingga **10 kHz** (`0` di atas 10 kHz).

### 2. Laras 3 Kawalan Ortogonal — Telinga Dahulu, Mata Kemudian
Mainkan fail muzik lokal (FLAC, WAV, MP3) terus dalam aplikasi bersama **Smart Loop** (analisis FFT lokal melalui Web Worker memilih segmen bass/vokal/treble yang jelas untuk diulang lancar). Tanpa graf FR dan tanpa angka dB di skrin utama, laras hanya 3 kawalan bebas pertindihan (Hibrid C) dengan butang *reset* per-slider:
- **Bass** (*Ringan · Neutral · Padat*) — `LSC 85 Hz`, `Q 0.707` (`-6.0` hingga `+5.0 dB`) untuk kawalan sub-bass dan *kick punch* yang bersih tanpa mengorek *lower-mids* (`150–400 Hz`)
- **Vokal** (*Santai · Neutral · Dekat*) — `PK 2000 Hz`, `Q 0.8` (`-3.5` hingga `+3.5 dB`) untuk kehadiran vokal semula jadi dengan peralihan sekata ke *treble*
- **Treble** (*Lembut · Neutral · Cerah*) — `HSC 4800 Hz`, `Q 0.707` (`-5.0` hingga `+6.0 dB`) untuk liputan penuh *lower-treble* hingga *air* tanpa *dead zone* `4.5–8 kHz` dan hampir sifar *bleed* pada vokal (`+0.09 dB` @ 2 kHz)

**Enjin Audio Cytomic TPT SVF & Kawalan Volume Konsisten:**
- **AudioWorklet Cytomic TPT SVF (`Float64Array`):** Menjamin padanan magnitud/fasa 1:1 dengan RBJ Bilinear (`< 0.01 dB`) untuk kesemua `PK`/`LSC`/`HSC` (*custom Q*) sambil kekal pasif dan bebas bunyi *click/zipper* semasa melaras slider secara langsung.
- **Master Volume Slider (Enjin Sahaja):** Pelaras logaritma (`-40 dB` hingga `0 dB`) dengan **Track Loudness Trim** (`-14 dBFS RMS`) dan simpanan `listeningTrimDb` per-IEM. Nilai volume ini **tidak pernah dimasukkan** ke dalam DSP, `Auto-Preamp`, `My Sound`, atau fail eksport.

### 3. Semak Peak & Dip (Post-EQ — Smartphone-First)
Helaian **Peak & Dip** direka untuk kegunaan satu tangan tanpa *scroll* ulang-alik:
- **Sticky Top Dock:** *Frequency Scrubber* (`4–12 kHz` lalai atau `20–16 kHz`), paparan Hz, butang pantas `Main Nada` / `Henti`, `Auto-Sweep`, dan `Jiran A·B·C` sentiasa melekat di bahagian atas.
- **Suis 2-Mod (`1. Cari & Tanda` / `2. Laras Halus`):** Penandaan 3-titik (`Mula · Puncak · Tamat`) dengan anggaran `Q` RBJ digital, butang `Potong Peak` (utama) dan `Isi Dip` (konservatif), serta ruang `Laras Halus` untuk `Uji Local Sweep`, `Filter ON/OFF`, `Gain`, `Q`, `Fc`, dan kawalan kekuatan global `0–100%`.
- **Pengesahan *Re-Seat* 1-Ketik (Pilihan):** Menandakan penapis puncak `6–14 kHz` sebagai `Re-Seat ✓` selepas pengguna mencabut dan memasang semula IEM bagi membezakan resonans sebenar daripada kesan kedalaman sisipan.
- **Analisa Pertindihan Gabungan (`Layer 0 + A + B`) & Stale Detection:** Mengesan pertindihan merentas keseluruhan bandwidth `-3 dB`, *cumulative boost*, *excessive cut*, dan pembatalan penapis berlawanan arah tanpa memadam penapis secara automatik.

### 4. Personal PEQ Mesra Perkakasan & Eksport Pelbagai Format
- **Pratonton & Eksport Selari:** Audio pratonton, preamp, metrik ralat (`RMSE`, `Weighted RMSE`, `Max Error`, `Local Resonance Error`), dan fail eksport sentiasa menggunakan hasil konsolidasi serta had perkakasan yang sama.
- **Profil Perkakasan Fleksibel (Disimpan Automatik):** `Standard 10-Band`, `TWS 5-Band PK`, dan **Tersuai** dengan kawalan berasingan bagi bilangan band (`1–10`), `PK Sahaja` vs `PK + Shelf`, **Gain Minimum / Maksimum berasingan**, serta **Q Minimum / Maksimum berasingan** (cth. Moondrop Pudding: `−12` hingga `+3 dB`, `Q 0.3–10`, PK sahaja).
- **Hybrid + Adaptive Band Allocation (`cd-rbj-v1.2`) & Kuantisasi Perkakasan:** Mengekalkan laluan pantas Hybrid pada 10-band biasa, mengaktifkan Adaptive Band Allocation secara automatik pada perkakasan kekangan (`<= 6 band`), dan menyokong kuantisasi langkah perkakasan (`quantizePEQForHardware`).
- **3 Mod & 4 Cara Eksport:** `Penuh` | `Laras` | `Peak/Dip` → **Salin PEQ**, **AutoEq `.txt`**, **Wavelet 127-band GraphicEQ `.txt`**, dan **Poweramp Equalizer `.json`** (dengan Android Share Sheet pada APK).

### 5. Ujian Buta A/B (Pilihan) & Enjin Statistik `My Sound`
- **Blind A/B Bebas Penalti (Bukan Wajib):** Ujian buta A/B berfungsi sebagai pengesahan pendengaran pilihan tanpa mengenakan penalti pemberat terhadap sesi biasa. Menyokong 5 pusingan berimbangan & rawak + **1 catch trial**, potongan Smart Loop automatik, tempoh dengar minimum **3.0 saat** per slot, pilihan **Tiada Beza**, serta mod padanan kelantangan (`Auto` K-Weighting / `Off` / `Manual`).
- **Enjin Statistik `My Sound`:** Menggunakan **Huber Robust Averaging**, **Effective Sample Size ($N_{\text{eff}}$)**, **Unbiased Weighted Standard Deviation (Bessel)**, **Confidence Band**, **Leave-One-Out Cross-Validation (LOOCV)**, **Circular Learning Protection**, dan deduplikasi peringkat IEM (mengasingkan `Layer B`, sesi legasi JM-1, dan `listeningTrimDb` sepenuhnya).

### 6. Keupayaan Natif Android (Capacitor 8)
Apabila dibina sebagai aplikasi Android (tanpa menjejaskan Web/PWA):
- **Android `AudioGuard`:** Plugin natif rasmi (`ACTION_AUDIO_BECOMING_NOISY`, `AudioDeviceCallback`, `AudioFocusRequest`) yang menghentikan nada *sweep* serta menjeda muzik serta-merta apabila USB DAC / kabel 3.5mm tercabut atau panggilan masuk, serta memaparkan lencana laluan audio (`USB DAC` / `3.5mm Wired` / `Bluetooth` / `Speaker`).
- **Trek Rujukan Kekal & Storan Terlindung:** Trek rujukan terakhir beserta tetingkap Smart Loop disimpan secara automatik dalam storan aplikasi, bersama cermin pemulihan automatik (`Directory.Data`) bagi pangkalan data IEM & sesi.
- **Integrasi Sistem:** `KeepAwake` semasa *sweep* aktif, maklum balas **Haptics** lembut, `StatusBar` gelap Space Graphite, dan **Android Share Sheet** untuk eksport terus ke Wavelet / Poweramp / AutoEq.

---

## Seni Bina Ringkas

| Komponen | Teknologi |
| :--- | :--- |
| **Antaramuka** | Vite + React 19 + TypeScript (Strict) + Tailwind CSS 4 (*Soundprint / Quiet Precision*) |
| **Enjin DSP** | Pure TypeScript (`48 PPO`, RBJ Biquad, Midband Median AutoEQ, L/R Averager, Hybrid + Adaptive Consolidator `cd-rbj-v1.2`, ITU-R BS.1770-4 K-Weighting, Huber + LOOCV My Sound) |
| **Enjin Audio** | Web Audio API + AudioWorklet **Cytomic TPT SVF (`Float64Array`)**, Shared Post-EQ Bus, Track Loudness Trim, Log Master Volume, Limiter, Smart Loop Web Worker |
| **Storan & Natif** | IndexedDB (`Dexie.js`) + Capacitor 8 Android Shell (`AudioGuard`, Filesystem Mirror, Share, Haptics, KeepAwake, StatusBar) |
| **Ujian Unit** | Vitest (`21` fail ujian / `173` ujian lulus meliputi DSP, TPT SVF, Audio, DB/Backup, Native Mirror, dan i18n `ms`/`en`) |

---

## Pembangunan & Ujian Lokal

```bash
npm install
npm run typecheck
npm test

# Bina Web PWA (GitHub Pages)
npm run build

# Bina & segerakkan projek Android (Capacitor 8)
npm run cap:sync
npm run cap:open
```

---

## Pasang Sebagai App (Offline PWA)
1. Buka [https://ziyadizuhir-png.github.io/BijakLaras/](https://ziyadizuhir-png.github.io/BijakLaras/) sekali semasa ada sambungan internet supaya fail aplikasi disimpan ke cache.
2. **Android (Chrome):** Buka ikon tetapan (gear) → **Pasang Aplikasi** *(atau menu Chrome → Install app)*.
3. **iOS (Safari):** Tekan **Share → Add to Home Screen**.

---

## Amaran Keselamatan Pendengaran & Lesen
Sentiasa mulakan ujian *sweep* atau *warble* pada paras kelantangan rendah. Aplikasi mengehadkan isyarat ujian secara perisian (`-28 dBFS RMS` + *hard limiter*), namun paras bunyi fizikal tetap bergantung pada DAC/amp, sensitiviti IEM, dan tetapan kelantangan sistem anda.

Dilesenkan di bawah [MIT License](./LICENSE).
