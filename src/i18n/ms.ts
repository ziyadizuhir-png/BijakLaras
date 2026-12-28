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

  storage: {
    fallbackBanner:
      'Storan IndexedDB tidak dapat dicapai pada pelayar ini. Aplikasi berjalan dalam memori sementara.',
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
    noTrackWarning:
      'Tiada lagu sedang dimuatkan — muat naik lagu di tab Laras atau langkau ujian buta.',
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
    savedToast: (count: number) => `Sesi disahkan & disimpan lokal (${count} sesi).`,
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
      'Target JM-1 rasmi (-1 tilt, +2 dB bass) terbina luar talian untuk B&K 5128 dan IEC-711. Import fail .txt tersuai disimpan terus ke IndexedDB.',
    rigLabel: 'Rig Rujukan',
    sourceUserProvided: 'Disediakan (Luar Talian)',
    sourceCustomImport: 'Import Tersuai',
    sourcePlaceholder: 'Placeholder (Perlu Target)',
    kindFinalBase: 'Base Target Siap',
    kindRawDf: 'DF Mentah + Modifier',
    targetSourceLabel: 'Sumber',
    targetKindLabel: 'Jenis Target',
    targetChecksumLabel: 'Checksum',
    customKindPrompt: 'Jenis fail yang ingin diimport:',
    importDfButton: 'Ganti / Import Target (.txt / .csv)',
    resetTargetButton: 'Pulih Target Lalai',
    backupHeading: 'Backup & Pulihkan',
    backupDesc: 'Semua profil IEM, sesi, volume per-IEM, dan target tersuai disimpan secara lokal.',
    exportBackupButton: 'Eksport Backup JSON',
    importBackupButton: 'Import Backup JSON',
    backupPreviewTitle: 'Pratonton Backup JSON',
    backupPreviewCounts: (iems: number, sessions: number, targets: number) =>
      `${iems} IEM · ${sessions} sesi · ${targets} target tersuai`,
    restoreMergeButton: 'Gabung Data',
    restoreReplaceButton: 'Ganti Semua',
    restoreCancelButton: 'Batal',
    restoreSuccessToast: (mode: 'merge' | 'replace', iems: number, sessions: number) =>
      mode === 'merge'
        ? `Backup digabung (${iems} IEM · ${sessions} sesi).`
        : `Semua data dipulihkan (${iems} IEM · ${sessions} sesi).`,
    resetHeading: 'Zon Bahaya',
    resetAllButton: 'Reset Semua Data',
    resetConfirmPrompt:
      'Tindakan ini akan memadam semua IEM, sejarah sesi, target tersuai, dan tetapan dari peranti ini. Teruskan?',
    resetConfirmFinalButton: 'Ya, Padam Semua',
    resetDoneToast: 'Semua data lokal telah ditetapkan semula.',
  },

  iemScreen: {
    title: 'IEM',
    countSubtitle: (total: number, confirmedIems: number) =>
      `${total} IEM · ${confirmedIems} disahkan`,
    addButton: '+ IEM Baru',
    activePill: 'Aktif',
    draftPill: 'Draf',
    sessionsSingle: '1 sesi',
    sessionsMulti: (count: number) => `${count} sesi · 1 dikira`,
    layerBPill: (count: number) => `${count} Peak/Dip`,
    emptyTitle: 'Belum ada IEM disimpan',
    emptyBody:
      'Tambah IEM pertama anda dengan fail FR (.txt / .csv) daripada Squiglink, REW, atau AutoEq. Setiap IEM menyimpan talaan dan paras volume tersendiri.',
    addEditTitleNew: 'Tambah IEM Baru',
    addEditTitleEdit: 'Sunting IEM',
    nameLabel: 'Nama IEM',
    namePlaceholder: 'Contoh: Moondrop Blessing 3',
    rigLabel: 'Rig Pengukuran',
    notesLabel: 'Nota Ringkas (Pilihan)',
    notesPlaceholder: 'Contoh: Ear tip silikon M, nozzle standard',
    frFileLabel: 'Fail Data FR (.txt / .csv)',
    uploadFrButton: 'Pilih Fail FR (.txt / .csv)',
    replaceFrButton: 'Tukar Fail FR',
    frLoadedBadge: 'FR 48 PPO Sedia',
    rigChangeNotice:
      'IEM ini sudah mempunyai sesi disahkan. Sesi lama kekal pada rig asalnya, manakala Layer 0 akan dikira semula mengikut rig baharu.',
    placeholderTargetNotice: (rigLabel: string) =>
      `Perlu Target ${rigLabel} — IEM ini akan disimpan dalam mod tanpa asas (Layer 0 kosong) sehingga target rig diimport.`,
    saveIemButton: 'Simpan IEM',
    detailTitle: 'Butiran IEM',
    detailCloseAria: 'Tutup butiran IEM',
    detailRig: 'Rig',
    detailTargetStatus: 'Asas Sasaran',
    detailVolumeTrim: 'Volume Sesi (Enjin)',
    detailVolumeMute: 'Bisu',
    detailLayerA: 'Citarasa Laras (Layer A)',
    detailLayerB: 'Peak & Dip (Layer B)',
    detailPeqSummary: 'Ringkasan Personal PEQ',
    detailPeqPhase5Note: 'Salin/eksport penuh PEQ .txt & Wavelet ditambah dalam Fasa 5.',
    tuneNowButton: 'Laras Sekarang',
    editButton: 'Sunting / Kemas Kini FR',
    deleteButton: 'Padam IEM',
    deleteConfirmTitle: 'Padam IEM ini?',
    deleteKeepSessions: 'Padam IEM sahaja (simpan sejarah sesi)',
    deleteCascadeSessions: 'Padam IEM & semua sejarah sesi',
    sessionHistoryHeading: 'Sejarah Sesi Disahkan',
    sessionEmpty: 'Belum ada sesi disahkan untuk IEM ini.',
    usedInMySoundPill: 'Digunakan dalam My Sound',
    blindVerifiedTag: 'Ujian Buta',
    unverifiedTag: 'Tanpa Ujian Buta',
    mismatchTag: 'Target Berbeza',
    deleteSessionButton: 'Padam',
  },

  mySoundScreen: {
    title: 'My Sound',
    needsTargetTitle: (rigLabel: string) => `Perlu Rujukan Target ${rigLabel}`,
    needsTargetBody:
      'Rig ini belum mempunyai fail rujukan target sebenar. Import fail .txt target atau DF dalam Tetapan untuk membina profil My Sound.',
    openSettingsButton: 'Buka Tetapan Target',
    emptyTitle: 'Belum Ada Profil My Sound',
    emptyBody: (rigLabel: string) =>
      `Sahkan sekurang-kurangnya satu IEM pada rig ${rigLabel} melalui tab Laras untuk melihat lengkung My Sound dan Confidence Band anda di sini.`,
    goToLarasButton: 'Pergi ke Laras',
    dedupeBadge: (uniqueIems: number, totalSessions: number) =>
      totalSessions > uniqueIems
        ? `${uniqueIems} IEM unik · ${totalSessions} sesi direkod`
        : `${uniqueIems} IEM unik`,
    mismatchBanner: (mismatch: number, total: number) =>
      `${mismatch} daripada ${total} sesi menggunakan versi target yang berbeza daripada target aktif semasa.`,
    viewDelta: 'Delta vs JM-1',
    viewFull: 'FR Penuh',
    overlayRawIem: 'Asal IEM',
    overlayTunedIem: 'Talaan IEM',
    legendMySound: 'My Sound',
    legendBaseTarget: 'Asas JM-1',
    confidenceHigh: 'Tinggi',
    confidenceMedium: 'Sederhana',
    confidenceLow: 'Rendah',
    scrubHint: 'Sentuh atau seret graf untuk periksa nilai mengikut frekuensi',
    phase5Teaser:
      'AutoEQ automatik untuk IEM baru & eksport .txt (PEQ / Wavelet) diaktifkan dalam Fasa 5.',
  },

  rigs: {
    'BK-5128': 'B&K 5128',
    'IEC-711': 'IEC-711',
    OTHER: 'Lain-lain',
  },

  rigShort: {
    'BK-5128': '5128',
    'IEC-711': '711',
    OTHER: 'Lain',
  },
} as const;
