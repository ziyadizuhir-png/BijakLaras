# Rujukan Sasaran JM-1 (`src/dsp/targets/`)

Bijak Laras **tidak** menyertakan angka rekaan. Fail target JM-1 rasmi yang dibekalkan pengguna dimuatkan secara 100% lokal (offline) melalui import Vite `?raw` dalam `registry.ts`:

## Fail Target Aktif (`source: 'user_provided'`, `targetKind: 'final_base_target'`)
- `jm1-df-5128-tilt-n1-b105-p2.txt` — Sasaran asas siap **JM-1 (-1 dB/oct tilt, +2 dB bass shelf @ 105 Hz)** untuk rig **B&K 5128** (`rigType: 'BK-5128'`).
- `jm1-df-711-tilt-n1-b105-p2.txt` — Sasaran asas siap **JM-1 (-1 dB/oct tilt, +2 dB bass shelf @ 105 Hz)** untuk rig **IEC-711** (`rigType: 'IEC-711'`).
- Slot **`OTHER` (`Lain-lain`)** kekal `isPlaceholder: true` sehingga pengguna mengimport fail `.txt` rujukan sendiri di Tetapan.

> **Pengasingan Rig & Anti Double-Tilt:**
> - `BK-5128` dan `IEC-711` diasingkan secara ketat dan tidak pernah disilang-guna.
> - Fail dengan `targetKind: 'final_base_target'` digunakan terus oleh `resolveBaseTarget()` **tanpa** menambah modifier `tilt` atau `bassShelf` sekali lagi.
> - Fail dengan `targetKind: 'raw_df'` mentah akan diproses melalui `buildBaseTarget()` (`-1.0 dB/oct tilt` + `+2.0 dB` low shelf `105 Hz Q 0.707`, dinormalisasi ke `1,000 Hz = 0 dB`).
