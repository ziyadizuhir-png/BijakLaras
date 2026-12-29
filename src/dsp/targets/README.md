# Rujukan Sasaran IEF Preference 2025 (`src/dsp/targets/`)

Bijak Laras **tidak** menyertakan angka rekaan. Fail target rasmi **IEF Preference 2025** yang dibekalkan pengguna dimuatkan secara 100% lokal (offline) melalui import Vite `?raw` dalam `registry.ts`:

## Fail Target Aktif (`source: 'user_provided'`, `targetKind: 'final_base_target'`)
- `ief-preference-2025-5128.txt` — Sasaran asas siap **IEF Preference 2025** untuk rig **B&K 5128** (`rigType: 'BK-5128'`).
- `ief-preference-2025-711.txt` — Sasaran asas siap **IEF Preference 2025** untuk rig **IEC-711** (`rigType: 'IEC-711'`).
- Slot **`OTHER` (`Lain-lain`)** kekal `isPlaceholder: true` sehingga pengguna mengimport fail `.txt` rujukan sendiri di Tetapan.

> **Pengasingan Rig & Anti Double-Tilt:**
> - `BK-5128` dan `IEC-711` diasingkan secara ketat dan tidak pernah disilang-guna.
> - Fail dengan `targetKind: 'final_base_target'` digunakan terus oleh `resolveBaseTarget()` **tanpa** menambah modifier `tilt` atau `bassShelf` sekali lagi.
> - Fail dengan `targetKind: 'raw_df'` mentah yang diimport pengguna akan diproses melalui `buildBaseTarget()` (`-1.0 dB/oct tilt` + `+2.0 dB` low shelf `105 Hz Q 0.707`, dinormalisasi ke `1,000 Hz = 0 dB`).
