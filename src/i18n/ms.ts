/**
 * Kamus UI Bahasa Melayu semula jadi untuk Bijak Laras.
 * Istilah audio standard dikekalkan (JM-1, PEQ, Peak, Dip, Bass, Tona, Vokal, Air,
 * AutoEQ, Preamp, Gain, Q, Warble, Sine, FLAC, WAV, MP3).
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
    smartLoopNeedTrackToast: 'Muat naik lagu lokal dahulu untuk gunakan Smart Loop.',
    smartLoopAnalyzingToast: 'Menganalisis segmen Smart Loop FFT...',
    sliders: {
      bass: { label: 'Bass', low: 'Ringan', high: 'Padat' },
      tilt: { label: 'Tona', low: 'Hangat', high: 'Terang' },
      vocal: { label: 'Vokal', low: 'Santai', high: 'Dekat' },
      air: { label: 'Air', low: 'Lembut', high: 'Terbuka' },
    },
    sliderResetHint: 'Dwi-ketik untuk pulang ke tengah',
    checkPeakDip: 'Semak Peak & Dip',
    peakDipStaleHint: 'Semak semula',
    confirmSound: 'Sahkan Bunyi',
  },

  blindAB: {
    title: 'Ujian Buta A vs B',
    subtitle: 'Dengar dan pilih bunyi yang lebih semula jadi tanpa mengetahui labelnya.',
    trialProgress: (current: number, total: number) => `Pusingan ${current}/${total}`,
    optionA: 'Pilihan A',
    optionB: 'Pilihan B',
    confirmPick: 'Pilih Ini',
    pickHint: 'Ketik Pilihan A atau Pilihan B untuk dengar secara langsung dahulu.',
    noTrackWarning: 'Tiada lagu sedang dimuatkan — muat naik lagu di tab Laras atau langkau ujian buta.',
    startMusicButton: 'Mainkan Lagu Untuk Banding',
    skipButton: 'Langkau ujian buta',
    outcomeTuned: (wins: number, total: number) =>
      `Talaan anda dipilih ${wins}/${total} kali — keyakinan tinggi.`,
    outcomeBaseline: (wins: number, total: number) =>
      `Rujukan asal dipilih ${wins}/${total} kali — mungkin asas neutral sudah paling selesa.`,
    outcomeSkipped: 'Disimpan tanpa ujian buta · pemberat 0.5',
    saveNeutralButton: 'Simpan Sebagai Neutral (Layer A = 0)',
    keepTunedButton: 'Kekalkan Talaan Semasa',
  },

  confirmSheet: {
    title: 'Sahkan Bunyi',
    revealTitle: 'Hasil & Pratonton PEQ',
    closeAria: 'Tutup helaian pengesahan',
    engineBranchLabel: 'Laluan Pemprosesan Audio',
    branchFull: 'Enjin Penuh',
    branch10Band: 'Pratonton PEQ 10-Band',
    auditionLabel: 'Banding Mod',
    modeRaw: 'Asal',
    modeJm1: 'Asas JM-1',
    modeTuned: 'Talaan',
    consolidationModeLabel: 'Mod Personal PEQ',
    modeFull: 'Penuh',
    modeTasteOnly: 'Laras Sahaja',
    modeSweepOnly: 'Peak/Dip Sahaja',
    dialedOnTunedCurveNote:
      'Potongan dan isian Peak/Dip ini ditala di atas lengkung talaan aktif. Mod Penuh memberi padanan bunyi yang tepat.',
    bandsLabel: 'Personal PEQ',
    bandsValue: (count: number, max: number) => `${count}/${max} Band`,
    preampLabel: 'Auto-Preamp',
    headroomWarning:
      'Auto-Preamp melebihi -6.0 dB. Pertimbangkan untuk kurangkan boost supaya headroom kekal selesa.',
    exportPhase5Note: 'Eksport AutoEq .txt dan Wavelet GraphicEQ tersedia pada Fasa 5.',
    saveSessionButton: 'Simpan Sesi',
    savedToast: (count: number) => `Sesi disahkan & disimpan dalam memori (${count} sesi).`,
    doneButton: 'Kembali ke Laras',
  },

  peakDipSheet: {
    title: 'Peak & Dip',
    closeAria: 'Tutup helaian Peak & Dip',
    postEqPill: 'EQ Talaan Aktif',
    preview10Pill: 'Pratonton 10-Band',
    volumeCaption: 'Kelantangan Dengar (Enjin Sahaja)',
    sweepOffsetToggle: 'Paras Sweep',
    sweepOffsetHint: 'Hanya jika Master Volume terlalu rendah (0 hingga +12 dB)',
    fullRangeToggle: 'Julat Penuh (20 Hz – 16 kHz)',
    defaultRangeLabel: 'Julat Lalai (4 – 12 kHz)',
    pinnaCaution: 'Berhati-hati di 2–4 kHz — ini kawasan pinna gain semula jadi.',
    toneModes: {
      warble: 'Warble',
      thirdOctNoise: '1/3 Oct',
      sine: 'Sine',
    },
    playTone: 'Main Nada',
    stopTone: 'Henti Nada',
    neighborToggle: 'Banding Jiran',
    neighborModes: {
      lowerHalfOct: '-½ Okt',
      upperHalfOct: '+½ Okt',
      ref1k: '1 kHz',
    },
    playingTargetTag: 'Sasaran',
    playingNeighborTag: 'Jiran',
    cutPeakButton: 'Potong Peak',
    fillDipButton: 'Isi Dip',
    dipCaution:
      'Elakkan isi null akustik sempit — simpan hanya jika jelas membantu pada muzik.',
    activeFiltersHeading: 'Penapis Peak & Dip Aktif',
    noFiltersEmpty: 'Belum ada potongan Peak atau isian Dip.',
    peakTag: 'Peak',
    dipTag: 'Dip',
    gainLabel: 'Gain',
    qLabel: 'Q',
    fcLabel: 'Fc',
    deleteFilterAria: 'Padam penapis',
    musicCheckHeading: 'Semak Muzik (Layer B Sahaja)',
    beforeAfterBefore: 'Sebelum (Tanpa Peak/Dip)',
    beforeAfterAfter: 'Selepas (Peak/Dip Aktif)',
    musicCheckNoTrack: 'Muat naik lagu di tab Laras untuk semakan muzik Sebelum vs Selepas.',
    staleBanner:
      'Slider Laras berubah >= 1.0 dB sejak semakan Peak & Dip terakhir. Cadangan: semak semula secara ringkas.',
    markReviewedButton: 'Sudah Disemak',
    slotSummaryHeading: 'Ringkasan Personal PEQ',
    tonalSlotsExhaustedNote:
      'Semua 10/10 slot digunakan oleh Peak & Dip (0 slot tona berbaki dalam mod Penuh).',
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
    confirmedCountNote: (count: number) => `${count} sesi disahkan dalam memori sesi ini.`,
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
