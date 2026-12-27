# Rujukan Sasaran Diffuse Field (`src/dsp/targets/`)

Bijak Laras **tidak** menyertakan angka rekaan yang dilabel sebagai data sebenar `JM-1 DF (B&K 5128)` atau `IEC-711 DF`. Setiap slot rig (`BK-5128`, `IEC-711`, `OTHER`) bermula dengan bendera `isPlaceholder: true` sehingga fail rujukan `.txt` sebenar dimasukkan atau diimport oleh pengguna.

## Lokasi Fail Cadangan
Letakkan fail rujukan DF mentah (tanpa tilt dan tanpa bass shelf tambahan) di dalam folder ini atau import terus melalui fungsi `parseCustomDFTarget()` / helaian Tetapan:

- `jm1_df_5128.txt` — Lengkung **JM-1 Diffuse Field** mentah untuk rig pengukuran **B&K 5128** (`rigType: 'BK-5128'`).
- `iec711_neutral_df.txt` — Lengkung **Neutral Diffuse Field** (atau sasaran kompensasi setara) khusus untuk rig **IEC-711 / 711 clone** (`rigType: 'IEC-711'`).

> **Pengasingan Rig Ketat:** Jangan sekali-kali guna fail `JM-1 DF (5128)` secara terus pada ukuran IEM `IEC-711` tanpa kompensasi rig.

## Format Fail `.txt` / `.csv` yang Disokong
- Format Squiglink `.txt`, REW `.txt`, atau AutoEq `.csv`.
- Baris komen bermula dengan `*` atau `#` akan diabaikan secara automatik.
- Lajur minimum: `<Frekuensi_Hz> <SPL_dB>` (pemisah ruang, tab, koma, atau koma bertitik; lajur fasa ke-3 diabaikan).
- Sekurang-kurangnya 20 titik frekuensi sah yang meliputi minimum `100 Hz` hingga `8,000 Hz`.

Contoh ringkas:
```text
* Sumber: JM-1 Diffuse Field (B&K 5128)
20.00 0.00
25.00 0.00
...
1000.00 0.00
...
20000.00 0.00
```

## Pengiraan Sasaran Asas Automatik
Setelah rujukan DF dimuatkan, `buildBaseTarget()` akan mengira sasaran asas **JM-1 (-1 Tilt, +2 dB Bass)** secara automatik dan menormalisasikannya semula ke `1,000 Hz = 0 dB`:
- `Tilt(f) = -1.0 * log2(f / 1000)`
- `BassShelf(f)` = RBJ Low Shelf (`Fc = 105 Hz`, `Q = 0.707`, `Gain = +2.0 dB`)
