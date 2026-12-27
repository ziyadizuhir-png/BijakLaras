/**
 * Kamus UI Bahasa Melayu semula jadi untuk Bijak Laras.
 * Istilah audio standard dikekalkan (JM-1, PEQ, Peak, Dip, Bass, Tona, Vokal, Air,
 * AutoEQ, Preamp, Gain, Q, FLAC, WAV, MP3).
 */

export const ms = {
  appName: 'Bijak Laras',

  tabs: {
    laras: 'Laras',
    iem: 'IEM',
    mysound: 'My Sound',
  },

  header: {
    selectIem: 'Pilih IEM',
    badgeJm1Base: 'Asas JM-1',
    badgeNeedsTarget: (rigLabel: string) => `Perlu Target ${rigLabel}`,
    badgeDirectEq: 'EQ Terus',
    settingsAria: 'Buka Tetapan',
  },

  laras: {
    loadTrack: 'Muat Lagu',
    changeTrack: 'Tukar Lagu',
    noTrackTitle: 'Tiada lagu dimuatkan',
    noTrackHint: 'Pilih fail audio lokal (FLAC, WAV, MP3, M4A, OGG)',
    playAria: 'Mainkan audio',
    pauseAria: 'Jeda audio',
    seekAria: 'Kedudukan lagu',
    masterVolumeAria: 'Paras kelantangan utama',
    loopPresets: {
      full: 'Penuh',
      bass: 'Bass',
      vocal: 'Vokal',
      treble: 'Treble',
    },
    smartLoopPhase3Toast: 'Smart Loop FFT tersedia pada Fasa 3.',
    sliders: {
      bass: { label: 'Bass', low: 'Ringan', high: 'Padat' },
      tilt: { label: 'Tona', low: 'Hangat', high: 'Terang' },
      vocal: { label: 'Vokal', low: 'Santai', high: 'Dekat' },
      air: { label: 'Air', low: 'Lembut', high: 'Terbuka' },
    },
    sliderResetHint: 'Dwi-ketik untuk pulang ke tengah',
    checkPeakDip: 'Semak Peak & Dip',
    confirmSound: 'Sahkan Bunyi',
  },

  confirmSheet: {
    title: 'Pratonton & Pengesahan',
    closeAria: 'Tutup helaian pengesahan',
    blindNote: 'Ujian Buta A vs B (3 pusingan berpadanan kelantangan) akan ditambah dalam Fasa 3.',
    engineBranchLabel: 'Laluan Pemprosesan Audio',
    branchFull: 'Enjin Penuh',
    branch10Band: 'Pratonton PEQ 10-Band',
    auditionLabel: 'Banding Mod',
    modeRaw: 'Asal',
    modeJm1: 'Asas JM-1',
    modeTuned: 'Talaan',
    bandsLabel: 'Personal PEQ',
    bandsValue: (count: number, max: number) => `${count}/${max} Band`,
    preampLabel: 'Auto-Preamp',
    headroomWarning:
      'Auto-Preamp melebihi -6.0 dB. Pertimbangkan untuk kurangkan boost supaya headroom kekal selesa.',
    exportPhase5Note: 'Eksport AutoEq .txt dan Wavelet GraphicEQ tersedia pada Fasa 5.',
    doneButton: 'Kembali ke Laras',
  },

  peakDipSheet: {
    title: 'Peak & Dip',
    closeAria: 'Tutup helaian Peak & Dip',
    postEqPill: 'EQ Talaan Aktif',
    volumeCaption: 'Kelantangan Dengar (Enjin Sahaja)',
    phase3Body:
      'Penjana sweep post-EQ (Warble, 1/3-Octave Narrowband Noise, Sine, dan Banding Jiran ±1/2 oktav) akan diaktifkan dalam Fasa 3 melalui bas EQ kongsi yang sudah sedia.',
    busReadyNote:
      'Bas input sweep sedang bersambung terus ke laluan EQ talaan aktif pada paras keselamatan -28 dBFS RMS dan penghadang -0.5 dBFS.',
    closeButton: 'Tutup',
  },

  settingsSheet: {
    title: 'Tetapan',
    closeAria: 'Tutup Tetapan',
    audioEngineHeading: 'Enjin Audio',
    sampleRateLabel: 'Sample Rate',
    sampleRateIdle: 'Belum aktif (tekan Main)',
    dspModeLabel: 'Pemprosesan EQ',
    dspModeWorklet: 'AudioWorklet RBJ',
    dspModeFallback: 'Fallback Biquad Native',
    trackNormLabel: 'Track Loudness Trim',
    trackNormDesc: 'Samakan paras digital antara lagu (~ -19 dBFS RMS) dengan had puncak -1.0 dBFS.',
    targetHeading: 'Sasaran Asas JM-1 & Rujukan DF',
    targetDesc:
      'Target JM-1 rasmi (-1 tilt, +2 dB bass) terbina luar talian untuk B&K 5128 dan IEC-711. Import fail .txt tersuai di bawah hanya jika ingin mengganti atau menguji target lain.',
    rigLabel: 'Rig Rujukan',
    sourceUserProvided: 'Disediakan (Luar Talian)',
    sourceCustomImport: 'Import Tersuai',
    sourcePlaceholder: 'Placeholder (Perlu Target)',
    kindFinalBase: 'Base Target Siap',
    kindRawDf: 'DF Mentah + Modifier',
    targetSourceLabel: 'Sumber',
    targetKindLabel: 'Jenis Target',
    customKindPrompt: 'Jenis fail yang ingin diimport:',
    importDfButton: 'Ganti / Import Target (.txt / .csv)',
    resetTargetButton: 'Pulih Target Lalai',
    importDfSuccess: (rig: string, name: string) => `Target ${rig} dikemas kini: ${name}`,
  },

  iemScreen: {
    title: 'IEM Aktif',
    subtitle: 'Muat naik fail FR (.txt / .csv) untuk terus aktifkan Asas JM-1 bersama 4 kawalan Laras.',
    nameLabel: 'Nama IEM',
    namePlaceholder: 'Contoh: Moondrop Blessing 3',
    rigLabel: 'Rig Pengukuran',
    uploadFrButton: 'Import Fail FR (.txt / .csv)',
    replaceFrButton: 'Tukar Fail FR',
    clearFrButton: 'Kosongkan FR',
    activeFrTitle: 'Data FR Dimuatkan',
    layer0ActiveText: (bands: number) =>
      `Asas JM-1 aktif secara senyap (${bands} penapis Layer 0 dijana pada grid 48 PPO, had HpTF 5 kHz).`,
    layer0WaitingTargetText: (rigLabel: string) =>
      `FR berjaya dinormalisasi (48 PPO, 1 kHz = 0 dB). Perlu Target ${rigLabel} — import fail rujukan .txt dalam Tetapan untuk aktifkan Asas JM-1.`,
    noFrTitle: 'Tiada FR IEM dimuatkan',
    noFrBody:
      'Anda masih boleh melaras 4 kawalan terus di tab Laras (EQ Terus), atau import fail FR Squiglink / REW / AutoEq di sini.',
    phase4Note: 'Koleksi & storan lokal kekal (IndexedDB) ditambah dalam Fasa 4.',
  },

  mySoundScreen: {
    title: 'My Sound',
    emptyTitle: 'Profil Bunyi Peribadi Anda',
    emptyBody:
      'Apabila anda mengesahkan talaan merentas beberapa IEM dalam rig yang sama, Bijak Laras akan membina lengkung citarasa peribadi beserta Confidence Band di sini.',
    phase45Note:
      'Pengagregatan My Sound, graf FR Canvas 2D, dan AutoEQ untuk IEM baharu diaktifkan dalam Fasa 4–5.',
  },

  rigs: {
    'BK-5128': 'B&K 5128',
    'IEC-711': 'IEC-711',
    OTHER: 'Lain-lain',
  },
} as const;
