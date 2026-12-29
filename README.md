# Bijak Laras

**Neutralkan ke IEF Preference 2025, laras 3 kawalan ortogonal mengikut telinga, dapat Personal PEQ mesra perkakasan (5–10 band), dan bina profil bunyi peribadi merentas pelbagai IEM — terus dari telefon anda.**

**Buka Terus (PWA):** [https://ziyadizuhir-png.github.io/BijakLaras/](https://ziyadizuhir-png.github.io/BijakLaras/)

**Bijak Laras** (`v2.0.0`) ialah aplikasi web lokal (*local-first PWA*) berreka bentuk **Space Graphite** gelap lembut minimalis yang direka untuk kegunaan satu tangan pada telefon pintar. Semua pemprosesan audio RBJ biquad, analisis spektrum FFT, pengiraan AutoEQ, dan penyimpanan profil dijalankan secara lokal pada peranti tanpa menghantar fail muzik atau data ke internet.

---

## Mengapa Bijak Laras?

Kebanyakan alat EQ terus memaksa IEM anda mengikut satu graf sasaran generik atau membiarkan anda melaras terlalu banyak slider bertindih di atas *stock tuning* yang sangat berbeza. **Bijak Laras** membalikkan proses ini:

1. Semua IEM disamakan dahulu ke asas **IEF Preference 2025** (diasingkan secara ketat bagi rig **B&K 5128** dan **IEC-711**) supaya titik mula terus sedap didengar dan konsisten.
2. Anda melaras mengikut telinga menggunakan **3 kawalan ortogonal besar sahaja** (tanpa graf atau angka dB yang mempengaruhi persepsi).
3. Sistem memisahkan **citarasa umum (`Layer A`)** daripada **pembetulan *Peak & Dip* khusus IEM (`Layer B`)**, sambil tetap menjana **Personal PEQ siap guna** yang diselaraskan dengan had perkakasan anda (10-band, TWS 5-band PK, atau profil tersuai seperti Moondrop Pudding).

---

## Aliran Kerja Utama

### 1. Samakan Secara Senyap (`Asas IEF 2025`)
- Import fail data *Frequency Response* (`.txt` / `.csv` daripada Squiglink, REW, atau AutoEq) beserta label rig pengukuran (`B&K 5128`, `IEC-711`, atau `Lain-lain`) yang diasingkan sepenuhnya.
- Di belakang tabir, aplikasi memadankan respons ke sasaran **IEF Preference 2025** pada grid **48 PPO** menggunakan enjin **RBJ Biquad**.
- Penalaan AutoEQ penuh dijalankan di bawah **5.5 kHz**, disusuli *weight taper* licin sehingga **10 kHz** dan `0` di atas 10 kHz supaya tidak mengejar ralat *coupler* atau variasi *ear tip*.

### 2. Laras 3 Kawalan Ortogonal — Telinga Dahulu, Mata Kemudian
Mainkan fail muzik lokal (FLAC, WAV, MP3) terus dalam aplikasi bersama **Smart Loop** (analisis FFT lokal memilih segmen bass/vokal/treble yang jelas untuk diulang lancar). Tanpa graf FR dan tanpa angka dB di skrin utama, laras hanya 3 kawalan bebas pertindihan (Hibrid C) dengan label `Rendah · Neutral · Tinggi`:
- **Bass** (*Ringan · Neutral · Padat*) — `LSC 85 Hz`, `Q 0.707` (`-6.0` hingga `+5.0 dB`) untuk kawalan sub-bass dan *kick punch* yang bersih tanpa mengorek *lower-mids* (`150–400 Hz`)
- **Vokal** (*Santai · Neutral · Dekat*) — `PK 2000 Hz`, `Q 0.8` (`-3.5` hingga `+3.5 dB`) untuk kehadiran vokal semula jadi dengan peralihan sekata ke *treble*
- **Treble** (*Lembut · Neutral · Cerah*) — `HSC 4800 Hz`, `Q 0.707` (`-5.0` hingga `+6.0 dB`) untuk liputan penuh *lower-treble* hingga *air* tanpa *dead zone* `4.5–8 kHz` dan hampir sifar *bleed* pada vokal (`+0.09 dB` @ 2 kHz)

**Kawalan Volume Konsisten (Enjin Sahaja):**
- Satu **Master Volume Slider** nipis berstruktur logaritma (`-40 dB` hingga `0 dB`, *mute* di hujung kiri) diletakkan di zon pasif atas dan juga dalam helaian **Peak & Dip**.
- Menyokong **Track Loudness Trim** (`-14 dBFS RMS`) serta menyimpan `listeningTrimDb` mengikut IEM. Muzik dijeda secara automatik apabila bertukar IEM untuk mengelakkan lonjakan kelantangan mengejut.
- Nilai volume ini **tidak pernah dimasukkan** ke dalam matematik DSP, `Auto-Preamp`, `My Sound`, atau fail `.txt` eksport.

### 3. Semak Peak & Dip (Post-EQ — Smartphone-First)
Helaian **Peak & Dip** direka semula supaya tiada *scroll* ulang-alik pada skrin telefon:
- **Sticky Top Dock:** *Frequency Scrubber* (`4–12 kHz` lalai atau `20–16 kHz`), paparan Hz, butang pantas `Main Nada` / `Henti`, `Jiran A·B·C`, dan jalur fasa langsung `A · B · C` sentiasa melekat di bahagian atas.
- **Suis 2-Mod (`1. Cari & Tanda` / `2. Laras Halus`):** Penandaan 3-titik (`Mula · Puncak · Tamat`) dengan anggaran `Q` RBJ digital, butang `Potong Peak` (utama) dan `Isi Dip` (pilihan konservatif), serta ruang `Laras Halus` yang meletakkan `Uji Local Sweep`, `Filter ON/OFF`, `Gain`, `Q`, dan `Fc` tepat di bawah Scrubber dalam satu skrin.
- **Analisa Pertindihan Gabungan (`Layer 0 + A + B`):** Mengesan pertindihan merentas keseluruhan bandwidth `-3 dB`, *cumulative boost*, *excessive cut*, dan pembatalan penapis berlawanan arah tanpa memadam penapis secara automatik.
- **Stale Detection Merentas Bandwidth:** Mengesan perubahan lengkung asas merentas `[fLow, fc, fHigh]` dan memisahkan tindakan edit parameter daripada pengesahan pendengaran sebenar (*Sahkan Penapis*).
- **Pemulihan Ralat Sweep:** Kegagalan memulakan sweep memulihkan *Tuned Sweep Lock*, routing audio, *headroom lock*, dan status playback secara bersih.

### 4. Personal PEQ Mesra Perkakasan & Adaptive Band Allocation
- **Pratonton & Eksport Selari:** Audio pratonton, preamp, metrik ralat (`RMSE`, `Weighted RMSE`, `Max Error`, `Local Resonance Error`), dan fail eksport sentiasa menggunakan hasil konsolidasi serta had perkakasan yang sama.
- **Profil Perkakasan Fleksibel (Disimpan Automatik):** `Standard 10-Band`, `TWS 5-Band PK`, dan **Tersuai** dengan kawalan berasingan bagi bilangan band (`1–10`), `PK Sahaja` vs `PK + Shelf`, **Gain Minimum / Maksimum berasingan**, serta **Q Minimum / Maksimum berasingan** (cth. Moondrop Pudding: `−12` hingga `+3 dB`, `Q 0.3–10`, PK sahaja).
- **Hybrid + Adaptive Band Allocation (`cd-rbj-v1.2`):** Mengekalkan laluan pantas Hybrid pada 10-band biasa, dan mengaktifkan Adaptive Band Allocation secara automatik pada perkakasan kekangan (`<= 6 band` atau clamping hardware) untuk mengelakkan kebuluran tona sambil memelihara resonans penting.
- **3 Mod & Format Eksport:** `Penuh` | `Laras Sahaja` | `Peak/Dip Sahaja` → **Salin PEQ**, **AutoEq `.txt`**, dan **Wavelet 127-band GraphicEQ `.txt`**.

### 5. Ujian Buta A/B (Pilihan) & Pembinaan `My Sound`
- **Blind A/B Pilihan (Bukan Wajib):** Pengguna boleh terus menyimpan sesi dan mengeksport Personal PEQ tanpa ujian buta (`pemberat 0.5`), atau memilih untuk menjalankan **Ujian Buta A/B** bagi status **Disahkan (`pemberat 1.0`)**: 5 pusingan utama berimbangan & rawak (Fisher-Yates) + **1 catch trial** (EQ sama pada A & B), potongan Smart Loop automatik, tempoh dengar aktif minimum **3.0 saat** per slot, pilihan **Tiada Beza**, serta padanan kelantangan **ITU-R BS.1770-4 K-Weighting**.
- **Enjin Statistik `My Sound`:** Menggunakan **Huber Robust Averaging**, **Effective Sample Size ($N_{\text{eff}}$)**, **Unbiased Weighted Standard Deviation (Bessel)**, **Confidence Band**, **Circular Learning Protection**, dan deduplikasi peringkat IEM (mengasingkan `Layer B` dan `listeningTrimDb` sepenuhnya).

---

## Seni Bina Ringkas

| Komponen | Teknologi |
| :--- | :--- |
| **Antaramuka** | Vite + React 19 + TypeScript (Strict) + Tailwind CSS 4 |
| **Enjin DSP** | Pure TypeScript (`48 PPO`, RBJ Biquad, Layer 0 solver, Hybrid + Adaptive Consolidator `cd-rbj-v1.2`, ITU-R BS.1770-4 K-Weighting) |
| **Enjin Audio** | Web Audio API + AudioWorklet RBJ (Shared Post-EQ Bus, Track Loudness Trim, Log Master Volume, Limiter, `OfflineAudioContext` FFT Smart Loop) |
| **Storan Lokal** | IndexedDB (`Dexie.js`) + `localStorage` (profil eksport) + Backup/Restore JSON bertransaksi |
| **Ujian Unit** | Vitest (`130+` ujian meliputi DSP, Audio, DB/Backup, dan i18n `ms`/`en`) |

---

## Pembangunan & Ujian Lokal

```bash
npm install
npm run typecheck
npm test
npm run build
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
