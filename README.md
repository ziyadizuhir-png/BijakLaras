# Bijak Laras

Laras bunyi IEM dengan muzik sendiri, semak resonans mengikut telinga dan eksport **Personal PEQ** mengikut had peranti. Aplikasi memproses muzik, data respons frekuensi (FR) dan profil secara tempatan.

**Android:** [Muat turun APK rasmi terkini](https://github.com/ziyadizuhir-png/BijakLaras/releases/latest/download/BijakLaras.apk) · [Semua releases](https://github.com/ziyadizuhir-png/BijakLaras/releases)

**Buka Terus (PWA):** [https://ziyadizuhir-png.github.io/BijakLaras/](https://ziyadizuhir-png.github.io/BijakLaras/)

## Pilih versi

| Platform | Kod dan penerbitan |
| --- | --- |
| Android APK | [main](https://github.com/ziyadizuhir-png/BijakLaras/tree/main) · React dalam WebView Capacitor 8 · [GitHub Releases](https://github.com/ziyadizuhir-png/BijakLaras/releases) |
| PWA v2.4 | [pwa](https://github.com/ziyadizuhir-png/BijakLaras/tree/pwa) · GitHub Pages · penerbitan manual |

Panduan ini mengikut kod Android di `main`. Semak [keluaran rasmi terkini](https://github.com/ziyadizuhir-png/BijakLaras/releases/latest) untuk versi APK yang diterbitkan. Ciri Android mungkin berbeza daripada PWA. [Workflow Pages](.github/workflows/deploy.yml) dijalankan secara manual dari `main` dan mengambil kod `pwa`.

## Semakan sebelum kemas kini

Simpan sandaran JSON sebelum mengemas kini aplikasi. Semak semula trim pendengaran selepas menggabungkan sandaran. Untuk pratetap shelf yang diimport, semak preamp dan had Q pada pemain destinasi. Kekalkan kelantangan rendah semasa menyemak saluran kiri dan kanan.

Apabila dua lagu mempunyai nama fail yang sama, aplikasi menyimpan trek rujukan mengikut turutan import. Jika storan penuh atau import gagal, salinan lama mungkin masih digunakan pada pelancaran seterusnya. Elakkan menutup aplikasi secara paksa ketika menyimpan perubahan.

## Dari import hingga eksport

### 1. Tambah IEM

Import satu fail FR atau dua fail L/R dalam format TXT atau CSV. Gunakan **titik perpuluhan**, contohnya `63.2,80.5` untuk 63.2 Hz dan 80.5 dB. Jika import menolak baris seperti `63,2;80,5`, eksport semula dengan titik perpuluhan. Kekalkan pemisah antara lajur.

Pilih rig yang digunakan semasa pengukuran. **B&K 5128** dan **IEC-711** mempunyai [rujukan IEF Preference 2025](src/dsp/targets/registry.ts) berasingan. Rig lain memerlukan rujukan yang sepadan. Sesi lama JM-1 kekal berasingan daripada profil IEF.

**Layer 0** membetulkan respons IEM terhadap rujukan. [AutoEQ](src/dsp/autoeq.ts) menggunakan grid 48 titik setiap oktaf dan penjajaran median 200–3,000 Hz. Pembetulan penuh beralih kepada padanan lebih konservatif antara 5 dan 5.5 kHz. Pemberat pembetulan peranti jatuh ke sifar pada 10 kHz. Kawalan manual masih boleh mempengaruhi treble di atasnya.

### 2. Laras dengan muzik

Pilih sehingga tiga fail muzik untuk sesi semasa. Buka **Lagu dimuatkan** untuk melihat ranking Smart Loop mengikut kategori. *Full* memilih petikan seimbang. Untuk mendengar keseluruhan trek, pilih lagu penuh. Seret untuk melihat kedudukan dan lepaskan untuk berpindah ke titik itu.

**Layer A** menyimpan tiga kawalan Hibrid C.

| Kawalan | Penapis | Q | Julat gain |
| --- | --- | ---: | ---: |
| Bass | Low shelf 85 Hz | 0.707 | −6 hingga +5 dB |
| Vokal | Peak 2 kHz | 0.8 | ±3.5 dB |
| Treble | High shelf 4.8 kHz | 0.707 | −5 hingga +6 dB |

Blind A/B dan ABX ialah semakan pilihan. Padanan kelantangan menggunakan Auto semasa ujian dan kembali kepada tetapan sebelumnya selepas tamat, langkau atau tutup helaian. Trim manual dikekalkan. Volume, trim pendengaran dan padanan kelantangan tidak masuk ke dalam PEQ atau My Sound.

### 3. Semak Peak & Dip (Post-EQ — Smartphone-First)
**Layer B** menyimpan pembetulan setempat selepas EQ. Mulakan dengan volume rendah. Jika talaan asas berubah, semak semula penapis yang ditanda lapuk sebelum menambah pembetulan lain.

- **Sticky Top Dock:** *Frequency Scrubber* (`4–12 kHz` lalai atau `20–16 kHz`), paparan Hz, butang pantas `Main Nada` / `Henti`, `Auto-Sweep`, dan `Jiran A·B·C` sentiasa melekat di bahagian atas.
- **Suis 2-Mod (`1. Cari & Tanda` / `2. Laras Halus`):** Penandaan 3-titik (`Mula · Puncak · Tamat`) dengan anggaran `Q` RBJ digital, butang `Potong Peak` (utama) dan `Isi Dip` (konservatif), serta ruang `Laras Halus` untuk `Uji Local Sweep`, `Filter ON/OFF`, `Gain`, `Q`, `Fc`, dan kawalan kekuatan global `0–100%`.
- **Pengesahan *Re-Seat* 1-Ketik (Pilihan):** Menandakan penapis puncak `6–14 kHz` sebagai `Re-Seat ✓` selepas pengguna mencabut dan memasang semula IEM bagi membezakan resonans sebenar daripada kesan kedalaman sisipan.
- **Analisa Pertindihan Gabungan (`Layer 0 + A + B`) & Stale Detection:** Mengesan pertindihan merentas keseluruhan bandwidth `-3 dB`, *cumulative boost*, *excessive cut*, dan pembatalan penapis berlawanan arah tanpa memadam penapis secara automatik.

### 4. Dengar PEQ sebelum mengeksport

**Enjin Penuh** memainkan lapisan EQ aktif. **Pratonton PEQ** memainkan penapis yang telah dipadankan mengikut had perkakasan. Kedua-duanya boleh kedengaran sama apabila ralat padanan kecil. Pilih pratonton untuk menyemak hasil yang hendak dipindahkan ke peranti.

Kaedah padanan menentukan apa yang cuba dicapai oleh penapis.

- **Joint Fit** membina [sasaran akhir](src/dsp/intended.ts) daripada pembetulan peranti, cita rasa dan Peak/Dip aktif. RMSE merujuk kepada sasaran itu.
- **Padanan enjin** cuba meniru respons enjin bagi mod pilihan. Aplikasi boleh kembali kepada laluan ini jika Joint Fit tidak sesuai, contohnya apabila sasaran awal sesi My Sound lama tiada. Semak kaedah yang tertera sebelum membandingkan ralat.

[Consolidator](src/dsp/consolidator.ts) menggunakan `cd-rbj-v1.11`. Pilih profil berdasarkan keupayaan pemain atau DAC.

| Profil | Band | Jenis | Gain (dB) | Q | Langkah preamp |
| --- | ---: | --- | --- | --- | --- |
| Standard | 10 | PK + shelf | −12 hingga +10 | 0.35–10 | 0.1 dB |
| Protocol Micro | 8 | PK + shelf | −10 hingga +10 | 0.1–10 | 1 dB |
| TWS | 5 | PK sahaja | −12 hingga +12 | 0.5–8 | 0.1 dB |
| Tersuai | 1–10 | Pilihan pengguna | Boleh ditetapkan | Boleh ditetapkan | 0.1 atau 1 dB |

Jika peranti hanya menyokong peaking, pilih **Padan semula dengan PK sahaja**. Semak baki slot selepas Peak/Dip dan bandingkan ralat mengikut bilangan band. Pastikan preamp turut digunakan pada pemain destinasi.

Pilih **Penuh**, **Laras Sahaja** atau **Peak/Dip Sahaja** mengikut pembetulan yang diperlukan. Salin PEQ atau eksport AutoEq TXT, Wavelet GraphicEQ 127 band atau Poweramp Equalizer JSON. Android 10 ke atas menyimpan fail dalam `Downloads/BijakLaras`. Android terdahulu membuka pemilih lokasi.

### 5. Bina My Sound

[My Sound](src/dsp/mysound.ts) menggabungkan sesi mengikut rig, liputan pengukuran dan IEM berbeza. Simpanan berulang untuk IEM yang sama tidak menambah bilangan IEM bebas.

| Paparan | Cara membacanya |
| --- | --- |
| Raw | Anggaran cita rasa sebelum pelicinan. |
| Smooth | Sasaran eksport yang dilicinkan, termasuk potongan peak berulang yang layak. |
| Realized | Anggaran FR selepas Layer 0 dan A, termasuk baki ralat padanan peranti. |

Sesi yang bermula dengan My Sound menyimpan sasaran awal, asas dan komponen resonans dalam `startingTarget`. Sesi lama tanpa salinan yang sepadan tidak menyumbang kepada anggaran cita rasa baharu. Menerima sasaran sedia ada tanpa perubahan bermakna tidak mengesahkan sasaran itu semula.

**Personal Resonance** mengumpulkan tanda sejenis dalam 1/6 oktaf pada sekurang-kurangnya dua IEM berlainan. Dip kekal setempat. Untuk memindahkan potongan peak melalui AutoEQ, sekurang-kurangnya dua IEM bebas perlu menyokongnya. Jika hujung atas kumpulan mencapai 6 kHz, dua IEM mesti mempunyai pengesahan Re-Seat. Potongan tempatan yang bertindih boleh menghalang pemindahan berganda. Oleh itu, sasaran Smooth dan sasaran AutoEQ untuk IEM baharu boleh berbeza.

## Diagnostik dan pembangunan

Semakan digital boleh membandingkan respons stereo dan preamp dengan jangkaan. Bezakan semakan fail, render dalaman dan respons digital yang diimport daripada pemain luar. Keputusan ini tidak mengukur SPL di telinga. Saiz cache petikan audio juga tidak mewakili jumlah RAM Android.

- **Antara muka** — React 19, TypeScript, Vite dan Tailwind CSS 4. [App store](src/store/appStore.tsx) menyelaras sesi, talaan dan main balik.
- **Audio** — [Web Audio](src/audio/audioEngine.ts), [AudioWorklet Cytomic TPT SVF](src/audio/rbjEqWorklet.ts), laluan IIR dan Smart Loop Worker. [AudioGuard](src/native/audioGuard.ts) menyelaras fokus dan perubahan output Android.
- **Data** — [Dexie dan IndexedDB](src/db/database.ts), sandaran JSON dan [salinan pemulihan Android](src/native/storageMirror.ts). Eksport sandaran sebelum berpindah antara pemasangan.

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run build:android
```

`npm run lint` menjalankan ESLint (konfigurasi rata dalam `eslint.config.js`) dengan peraturan TypeScript, React Hooks dan React Refresh. Peraturan menumpu kepada ketepatan — `rules-of-hooks`, `exhaustive-deps`, pemboleh ubah tidak digunakan dan `no-explicit-any` — tanpa peraturan gaya, supaya kod sedia ada tidak ditulis semula. Fail ujian dikecualikan daripada `no-explicit-any` kerana ujian sandaran sengaja membina bentuk data yang salah untuk membuktikan penghurai menolaknya.

`build:android` membina aset web untuk Android. Jalankan `npm run cap:sync` untuk membina aset dan menyegerakkan projek, kemudian `npm run cap:android` untuk membuka Android Studio. [Workflow Android](.github/workflows/android-apk.yml) membina APK dan menyemak identiti pakej serta sijil.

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
Sentiasa mulakan ujian *sweep* atau *warble* pada paras kelantangan rendah. Aplikasi mengehadkan isyarat ujian secara perisian (had digital dan limiter), namun paras bunyi fizikal tetap bergantung pada DAC/amp, sensitiviti IEM, dan tetapan kelantangan sistem anda.

Dilesenkan di bawah [MIT License](./LICENSE). Lihat [notis pihak ketiga](THIRD_PARTY_NOTICES.md).
