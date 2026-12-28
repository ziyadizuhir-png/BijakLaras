# Bijak Laras

**Neutralkan ke JM-1, laras 4 kawalan mengikut telinga, dapat Personal PEQ (maks 10 band), dan bina profil bunyi peribadi merentas pelbagai IEM — terus dari telefon anda.**

**Buka Terus (PWA):** [https://ziyadizuhir-png.github.io/BijakLaras/](https://ziyadizuhir-png.github.io/BijakLaras/)

**Bijak Laras** ialah aplikasi web lokal (*local-first PWA*) berreka bentuk gelap minimalis yang direka untuk kegunaan satu tangan pada telefon pintar. Semua pemprosesan audio, analisis spektrum FFT, pengiraan AutoEQ, dan penyimpanan profil dijalankan secara lokal pada peranti tanpa menghantar fail muzik atau data ke internet.

---

## Mengapa Bijak Laras?

Kebanyakan alat EQ terus memaksa IEM anda mengikut satu graf sasaran generik atau membiarkan anda melaras terlalu banyak slider di atas *stock tuning* yang sangat berbeza. **Bijak Laras** membalikkan proses ini:

1. Semua IEM disamakan dahulu ke asas neutral **JM-1 (-1 dB/oct tilt, +2 dB bass)** supaya titik mula lebih konsisten.
2. Anda melaras mengikut telinga menggunakan **4 kawalan besar sahaja** (tanpa graf atau angka dB yang mempengaruhi persepsi).
3. Sistem memisahkan **citarasa umum** daripada **pembetulan *Peak & Dip* khusus IEM**, sambil tetap memberi **Personal PEQ ≤ 10 band** siap guna bagi setiap IEM.

---

## Aliran Kerja Utama

### 1. Neutralkan Secara Senyap (`Asas JM-1`)
- Import fail data *Frequency Response* (`.txt` / `.csv` daripada Squiglink, REW, atau AutoEq) beserta label rig pengukuran (`B&K 5128`, `IEC-711`, atau `Lain-lain`).
- Di belakang tabir, aplikasi memadankan respons ke sasaran neutral **JM-1 (-1 dB/oct tilt, +2 dB bass shelf)** pada grid **48 PPO**.
- Penalaan AutoEQ penuh dihadkan sehingga **5 kHz**; di atas **5.5 kHz**, hanya pembetulan lembut ber-Q rendah digunakan untuk mengurangkan risiko mengejar ralat *coupler* atau variasi *ear tip*.

### 2. Laras 4 Kawalan — Telinga Dahulu, Mata Kemudian
Mainkan fail muzik lokal (FLAC, WAV, MP3) terus dalam aplikasi bersama **Smart Loop** (analisis FFT lokal memilih segmen bass/vokal/treble yang jelas untuk diulang lancar). Tanpa graf FR dan tanpa angka dB di skrin utama, laras hanya 4 kawalan:
- **Bass** (*Ringan ↔ Padat*) — rak sub & mid-bass (`105 Hz`, `Q 0.707`)
- **Tona** (*Hangat ↔ Terang*) — pasangan *tilt* seimbang di sekitar 1 kHz
- **Vokal** (*Santai ↔ Dekat*) — kejelasan & *pinna presence* (`2.5 kHz`)
- **Air** (*Lembut ↔ Terbuka*) — kilauan & ruang atas (`8 kHz`)

**Kawalan Volume Konsisten (Enjin Sahaja):**
- Satu **Master Volume Slider** nipis berstruktur logaritma (`-40 dB` hingga `0 dB`, *mute* di hujung kiri) diletakkan di zon pasif atas untuk memudahkan pelarasan paras dengar sebelum mula menala (dan boleh dicapai terus dalam helaian **Peak & Dip**).
- Aplikasi boleh menyamakan paras digital antara lagu (*Track Loudness Trim*, sekitar `-18` hingga `-20 dBFS RMS`) dan menyimpan `listeningTrimDb` mengikut IEM supaya lebih mudah mengekalkan kelantangan serupa apabila bertukar peranti.
- Nilai volume ini **tidak dimasukkan** ke dalam matematik DSP, `Auto-Preamp`, `My Sound`, atau fail `.txt` eksport. Aplikasi juga tidak menyuntik kompensasi *ISO 226* automatik kerana pelayar tidak dapat mengukur SPL fizikal sebenar daripada DAC dan sensitiviti IEM.

### 3. Semak Peak & Dip (Post-EQ — Jika Perlu)
Jika terasa ada puncak tajam (*peak*) atau lekuk mendap (*dip*) selepas tuning, buka helaian **Peak & Dip** (lalai **4–12 kHz**, pilihan *Warble Tone*, *1/3-Octave Narrowband Noise*, atau *Sine*, dihadkan pada **-28 dBFS RMS**):
- **Berjalan di atas EQ talaan:** Isyarat *sweep* dijalankan **terus melalui EQ hasil talaan semasa** (*Layer 0 + Layer A*) supaya masalah yang ditanda menyerupai bunyi ketika mendengar muzik sebenar.
- **Banding Jiran (`±1/2` oktav / `1 kHz`):** Membantu bezakan anomali setempat daripada kesan sensitiviti telinga (*equal-loudness*).
- **Peraturan tidak simetri:** *Peak* boleh dipotong lebih sempit (`-1.0` hingga `-8.0 dB`, `Q 3.0–10.0`); *Dip* diisi secara konservatif dengan *Q* lebih lebar (`+1.0` hingga `+4.0 dB`, `Q 2.0–5.0`) supaya tidak membazir *headroom* pada *null* akustik.
- **Kawalan tambahan:** Petunjuk lembut apabila `Air` sudah dinaikkan (`>= +2.0 dB`) lalu pengguna menambah `Isi Dip` di atas 6 kHz, amaran *headroom* jika `Auto-Preamp` turun bawah `-6.0 dB`, pilihan offset *Paras Sweep* selamat jika `Master Volume` diset terlalu rendah, dan peringatan semak semula jika slider `Laras` diubah `>= 1.0 dB` selepas *sweep*.
- Perbandingan *Sebelum vs Selepas* pada muzik sebenar hanya mematikan *Peak/Dip* sementara talaan kekal aktif. Semua *filter* ini dikunci pada IEM tersebut sahaja (disarankan 3–4 *filter*, had keras **10 band**) dan tidak dicampur ke dalam **My Sound**.

### 4. Personal PEQ Terus (Maks 10 Band)
Bagi setiap IEM yang diuji — termasuk IEM pertama — Bijak Laras terus menjana **Personal PEQ** yang dipadatkan kepada **maksimum 10 band**:
- **Agihan Hibrid 10-Band:** Apabila wujud potongan/isian *Peak & Dip*, nilainya dikekalkan tepat dan baki slot daripada 10 band digunakan untuk memadatkan gabungan tona (`Layer 0 + Layer A`).
- **3 Mod Eksport:** `Penuh` (*Laras + Peak/Dip*, lalai jika ada Layer B) | `Laras Sahaja` | `Peak/Dip Sahaja`.
- **Pratonton & Format:** Dilengkapi suis **`Enjin Penuh` vs `Pratonton PEQ 10-Band`**, kiraan semula `Preamp` automatik (merangkumi *boost* Dip dan bebas daripada `Master Volume`), butang **Salin PEQ**, muat turun **AutoEq `.txt`** (Poweramp EQ, Equalizer APO, Qudelix, DAP), dan **Wavelet GraphicEQ `.txt`** (127-band).

### 5. Pengesahan Buta & Pembinaan `My Sound`
- Sebelum simpan, uji pilihan anda melalui **Ujian Buta A vs B** yang dipadankan kelantangannya (~±0.5 dB di julat midband).
- **Anti-Dominasi & Pengasingan Rig:** Setiap IEM unik menyumbang satu profil konsolidasi dalam kumpulan rig yang sama. **My Sound** dikira daripada respons sebenar selepas EQ (`Raw FR + Layer 0 + Layer A`, **mengecualikan Layer B** dan `listeningTrimDb`) beserta **Confidence Band** (`Tinggi` / `Sederhana` / `Rendah`).
- **Beli IEM Baru:** Masukkan FR IEM baru untuk mendapatkan cadangan AutoEQ ke arah **My Sound** (dengan redaman automatik di zon berkeyakinan rendah) serta **Personal PEQ ≤ 10 band** sedia pakai.

---

## Falsafah Reka Bentuk & Privasi
- **OLED Dark Minimalis:** Latar hitam pekat (`#000000`), tipografi tegas, satu warna aksen utama (`#0A84FF`).
- **Mesra Satu Tangan:** 3 tab bawah sahaja (`Laras`, `IEM`, `My Sound`), zon ibu jari di bahagian bawah (`100dvh`), dengan *detent* neutral. Bar `Master Volume` nipis (`2–3px`) berada di zon atas supaya tidak mengganggu 4 slider utama.
- **Privasi Penuh:** Fail muzik kekal dalam memori peranti; pangkalan data (termasuk `listeningTrimDb` setiap IEM) disimpan dalam IndexedDB (`Dexie.js`) lengkap dengan backup & restore JSON.
- **Rujukan Target Telus:** Aplikasi tidak menyertakan data JM-1 DF rekaan — pengguna boleh meletakkan atau mengimport fail `.txt` rujukan `JM-1 DF (5128)` dan neutral `IEC-711` sebenar dalam skrin Tetapan atau folder `src/dsp/targets/`.

---

## Seni Bina Ringkas

| Komponen | Teknologi |
| :--- | :--- |
| **Antaramuka** | Vite + React 18+ + TypeScript (Strict) + Tailwind CSS |
| **Enjin DSP** | Pure TypeScript (`48 PPO`, RBJ Biquad, Layer 0 solver, Hybrid 10-Band Consolidator) |
| **Enjin Audio** | Web Audio API (Shared Post-EQ Bus, Track Loudness Trim, Log Master Volume, Limiter, `OfflineAudioContext` FFT Smart Loop) |
| **Storan Lokal** | IndexedDB (`Dexie.js`, termasuk `listeningTrimDb`) + Backup/Restore JSON |
| **Ujian Unit** | Vitest |

---

## Pelan Pembangunan
- [x] Muktamad spesifikasi DSP JM-1, 4 kawalan teras, *Peak & Dip* post-EQ, Master Volume enjin sahaja, had Personal PEQ 10-band, ujian buta & UI gelap mobile-first (`AGENT.md`)
- [x] **Fasa 1:** Asas projek Vite/TS/Tailwind & enjin DSP `/src/dsp/` (`grid`, `parser`, `biquad`, `targets`, `layerA`, `layerB`, `autoeq`, `consolidator`, `formatter`, `mysound`) + Vitest
- [x] **Fasa 2:** Enjin Web Audio API bas kongsi (muzik + sweep, track loudness trim, auto-preamp, loudness match, log Master Volume sebelum limiter, pratonton 10-band), 4 slider mobile & UI gelap `Laras`
- [x] **Fasa 3:** *Smart Loop* FFT lokal, helaian *Peak & Dip* (4–12 kHz, *Warble/1/3-Oct/Sine*, *Banding Jiran*, offset paras sweep selamat, had 10 band) & *Blind A/B Gate*
- [x] **Fasa 4:** Storan IndexedDB (`Dexie.js`, termasuk `listeningTrimDb` per IEM), pengasingan rig, enjin *My Sound* & *Confidence Band*
- [x] **Fasa 5:** AutoEQ IEM baru, kad **Personal PEQ** (`Penuh`/`Laras`/`Peak/Dip` + Salin/Muat turun `.txt`), eksport Wavelet, eksport target `My Sound` & PWA offline install

---

## Pasang Sebagai App (Offline PWA)
1. Buka [https://ziyadizuhir-png.github.io/BijakLaras/](https://ziyadizuhir-png.github.io/BijakLaras/) sekali semasa ada sambungan internet supaya fail aplikasi disimpan ke cache.
2. **Android (Chrome):** Buka ikon tetapan (gear) → **Pasang Aplikasi** *(atau menu Chrome → Install app)*.
3. **iOS (Safari):** Tekan **Share → Add to Home Screen**.
4. Selepas dipasang, aplikasi boleh dibuka dari skrin utama dalam mod offline / *Airplane Mode* bersama data IEM dan lagu lokal anda.

---

## Amaran Keselamatan Pendengaran
Sentiasa mulakan ujian *sweep* atau *warble* pada paras kelantangan rendah. Aplikasi mengehadkan isyarat ujian secara perisian (`-28 dBFS RMS` + *hard limiter*), namun paras bunyi fizikal tetap bergantung pada DAC/amp, sensitiviti IEM, dan tetapan kelantangan sistem anda.

