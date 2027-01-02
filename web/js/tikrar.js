'use strict';

/* ==========================================================================
   Rafeequl Hifz — TIKRAR_AMS Yesterday's Consolidation Gauntlet

   3-Step Mastery Flow:
     1. "What Comes Next?" Test (اختبار ما الآية التي بعدها؟):
        The student answers the forward-sequencing test for the full page,
        repeated 10 times (10 complete passes from the first to the last
        verse). Reaching the last verse counts as one round. A wrong answer
        or timeout restarts only the current round from the first verse.
     2. Voice Recitation (التسميع والتسجيل الصوتي غيباً):
        Student records yesterday's complete page from memory without looking.
        (Single stop button, no duplicates, no Mushaf peeking).
     3. Mushaf Audit & Verification (المطابقة والاستماع مع المصحف):
        The full Mushaf page is revealed for the first time. Student listens
        to their recording, verifies word by word, and confirms consolidation.
   ========================================================================== */

(function () {
  const AUDIO_BASE = 'https://everyayah.com/data/Alafasy_128kbps/';

  function t(key, params, fallback) {
    try {
      if (window.I18N && typeof I18N.t === 'function') {
        const val = I18N.t(key, params || {});
        if (val != null && val !== key) return val;
      }
    } catch (e) {}
    return fallback;
  }

  function escHtml(value) {
    if (typeof esc === 'function') return esc(value);
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function isEnglish() {
    return !!(window.I18N && I18N.lang === 'en');
  }

  function surahName(id) {
    if (window.I18N && typeof I18N.getSurahName === 'function') {
      const name = I18N.getSurahName(Number(id));
      if (name) return name;
    }
    const list = window.SURAHS_DATA || [];
    const surah = list.find((s) => s.id === Number(id));
    return surah ? (surah.name_ar || surah.name || String(id)) : String(id);
  }

  function audioUrl(surah, ayah) {
    const pad = (n) => String(n).padStart(3, '0');
    return AUDIO_BASE + pad(Number(surah)) + pad(Number(ayah)) + '.mp3';
  }

  function promptWords(text, count = 4) {
    if (!text) return [];
    return text.trim().split(/\s+/).slice(0, count);
  }

  function shuffle(array) {
    const arr = array.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const temp = arr[i];
      arr[i] = arr[j];
      arr[j] = temp;
    }
    return arr;
  }

  const GENERIC_QURAN_ENDINGS = [
    'إِنَّ اللَّهَ غَفُورٌ رَّحِيمٌ',
    'وَاللَّهُ عَلِيمٌ حَكِيمٌ',
    'إِنَّ اللَّهَ عَلَىٰ كُلِّ شَيْءٍ قَدِيرٌ',
    'وَكَانَ اللَّهُ بِمَا تَعْمَلُونَ بَصِيرًا',
    'وَاللَّهُ بِمَا تَعْمَلُونَ خَبِيرٌ',
    'إِنَّ فِي ذَٰلِكَ لَآيَاتٍ لِّقَوْمٍ يَعْقِلُونَ',
    'إِنَّ اللَّهَ شَدِيدُ الْعِقَابِ',
    'وَهُوَ الْعَزِيزُ الْحَكِيمُ',
  ];

  const QUESTION_TIME_LIMIT_MS = 30000;

  /**
   * The "What Comes Next?" test is one complete pass from the first ayah to
   * the last ayah of the page. This pass must be done TOTAL_ROUNDS times
   * before the student may proceed to voice recitation.
   */
  const TOTAL_ROUNDS = 10;

  const TikrarPage = {
    task: null,
    page: 0,
    verses: [],
    prevVerse: null,
    quran: null,
    loading: false,
    stage: 'ordering', // 'ordering' | 'reciting' | 'audit' | 'complete'

    // "What Comes Next?" oral recitation test ("ما الآية التي بعدها؟") — full page repeated 10 times
    orderingSteps: [],
    orderingIndex: 0,
    orderingAttempts: 0,
    orderingPhase: 'ready', // 'ready' | 'recording' | 'review'
    orderingChain: [],
    roundsCompleted: 0,
    orderingRecordingPending: false,
    orderingRecording: false,
    orderingRecordingStopping: false,
    orderingAutoRecordAttempted: false,
    orderingPreReciting: false,
    orderingPrevAnchorRecited: false,
    orderingTimedOut: false,
    orderingRecordedUrl: null,
    orderingMediaRecorder: null,
    orderingMediaStream: null,
    orderingRecordingChunks: [],
    orderingRecordingSession: 0,
    orderingWaveCtrl: null,
    orderingStopWatchdogTimer: null,

    // Shared 30s per-verse challenge timer
    questionTimerId: null,
    questionTransitionId: null,
    questionDeadline: 0,

    // Recording engine (unified V2 Studio engine)
    recording: false,
    recordingPaused: false,
    recordingPending: false,
    mediaRecorder: null,
    mediaStream: null,
    recordingChunks: [],
    recordingTimerId: null,
    recordingStartTime: 0,
    pausedAccumulatedMs: 0,
    pauseStartedAt: 0,
    recordedAudioUrl: null,
    recordingSession: 0,
    playbackRate: 1,
    _waveCtrl: null,

    // Qari playback
    audio: null,
    playingIndex: -1,
    playing: false,

    render(task) {
      const container = document.getElementById('task-content');
      if (!container || !task) return;

      this.task = task;
      this.page = Number(task.start_page) || 0;

      if (task.is_completed) {
        this.clearChallengeTimers();
        this.stage = 'complete';
        this.loadQuran().then(() => {
          this.verses = this.buildVerses(this.page);
        }).catch(() => {});
        this.paintCompleted();
        return;
      }

      this.mount();
    },

    async mount() {
      const container = document.getElementById('task-content');
      if (!container || !this.task) return;

      this.clearChallengeTimers();
      this.loading = true;
      container.innerHTML = `
        <div class="consolidation-loading">
          <div class="consolidation-spinner" aria-hidden="true"></div>
          <p>${escHtml(t('page_loading', {}, 'جاري تجهيز صفحة تكرار الأمس…'))}</p>
        </div>`;

      try {
        await this.loadQuran();
        this.verses = this.buildVerses(this.page);
        if (!this.verses.length) {
          throw new Error(t('hifz_error_no_verses', {}, 'لم يتم العثور على آيات لهذه الصفحة.'));
        }
        this.prevVerse = this.getPreviousPageLastVerse(this.page);

        // Initialize the timed "What comes after?" challenge
        this.orderingAttempts = 0;
        this.startOrderingTest(true, false);
        this.loading = false;
        this.paint();
      } catch (error) {
        this.loading = false;
        this.paintError(error);
      }
    },

    buildVerses(page) {
      const sections = (typeof getPageVerseSections === 'function') ? getPageVerseSections(page) : [];
      const verses = [];
      let idx = 0;
      sections.forEach((section) => {
        for (let ayah = Number(section.fromAyah); ayah <= Number(section.toAyah); ayah++) {
          const sId = Number(section.surahId);
          const text = this.getVerseText(sId, ayah);
          const sName = surahName(sId);
          if (typeof expandAyahSegments === 'function') {
            const segs = expandAyahSegments(sId, ayah, text, page, sName);
            segs.forEach((seg) => {
              seg.index = idx++;
              verses.push(seg);
            });
          } else {
            verses.push({
              index: idx++,
              page,
              surah: sId,
              ayah,
              surahName: sName,
              text,
              key: `${sId}:${ayah}`,
            });
          }
        }
      });
      return verses;
    },

    getPreviousPageLastVerse(page) {
      if (!page || page <= 1) return null;
      const prevPage = page - 1;
      const sections = (typeof getPageVerseSections === 'function') ? getPageVerseSections(prevPage) : [];
      if (!sections || !sections.length) return null;
      const lastSection = sections[sections.length - 1];
      const surah = Number(lastSection.surahId);
      const ayah = Number(lastSection.toAyah);
      const text = this.getVerseText(surah, ayah);
      const sName = surahName(surah);
      if (typeof expandAyahSegments === 'function') {
        const segs = expandAyahSegments(surah, ayah, text, prevPage, sName, { isPrevPage: true });
        return segs[segs.length - 1] || null;
      }
      return {
        page: prevPage,
        surah,
        ayah,
        surahName: sName,
        text,
        key: `${surah}:${ayah}`,
        isPrevPage: true,
      };
    },

    async loadQuran() {
      if (this.quran) return this.quran;
      if (window.__quranUthmaniCache) {
        this.quran = window.__quranUthmaniCache;
        return this.quran;
      }
      const response = await fetch('data/quran-uthmani.json', { credentials: 'same-origin' });
      if (!response.ok) {
        throw new Error(t('hifz_load_error', {}, 'تعذر تحميل نص الآيات.'));
      }
      this.quran = await response.json();
      window.__quranUthmaniCache = this.quran;
      return this.quran;
    },

    getVerseText(surah, ayah) {
      if (!this.quran) return '';
      const s = this.quran[String(surah)];
      return (s && s[ayah - 1]) || '';
    },

    /* ---------------------------------------------------------------------
     * Shared 30-Second Countdown Timer Engine
     * ------------------------------------------------------------------ */

    clearChallengeTimers() {
      if (this.questionTimerId) {
        clearInterval(this.questionTimerId);
        this.questionTimerId = null;
      }
      if (this.questionTransitionId) {
        clearTimeout(this.questionTransitionId);
        this.questionTransitionId = null;
      }
    },

    startQuestionTimer() {
      this.clearChallengeTimers();
      this.questionDeadline = Date.now() + QUESTION_TIME_LIMIT_MS;

      const updateDom = () => {
        const pill = document.getElementById('tikrar-timer-pill');
        const numEl = document.getElementById('tikrar-timer-num');
        const barEl = document.getElementById('tikrar-timer-bar');
        if (!pill || !numEl || !barEl) {
          this.clearChallengeTimers();
          return;
        }
        const remMs = Math.max(0, this.questionDeadline - Date.now());
        const remSec = Math.ceil(remMs / 1000);
        const pct = Math.max(0, Math.min(100, (remMs / QUESTION_TIME_LIMIT_MS) * 100));

        numEl.textContent = isEnglish() ? `${remSec}s` : `${remSec} ث`;
        barEl.style.width = `${pct.toFixed(1)}%`;
        pill.classList.toggle('is-warn', remSec <= 10 && remSec > 5);
        pill.classList.toggle('is-danger', remSec <= 5);
        barEl.classList.toggle('is-warn', remSec <= 10 && remSec > 5);
        barEl.classList.toggle('is-danger', remSec <= 5);

        if (remMs <= 0 && this.orderingRecording) {
          this.stopOrderingRecording(true);
        }
      };

      updateDom();
      this.questionTimerId = setInterval(updateDom, 100);
    },

    /* ---------------------------------------------------------------------
     * "What Comes Next?" Oral Recitation Test ("ما الآية التي بعدها؟")
     * ------------------------------------------------------------------ */

    cleanupOrderingRecording() {
      this.orderingRecordingSession += 1;
      this.clearChallengeTimers();
      if (this.orderingWaveCtrl && typeof this.orderingWaveCtrl.stop === 'function') {
        this.orderingWaveCtrl.stop();
      }
      this.orderingWaveCtrl = null;
      if (this.orderingStopWatchdogTimer) {
        clearTimeout(this.orderingStopWatchdogTimer);
        this.orderingStopWatchdogTimer = null;
      }
      const recorder = this.orderingMediaRecorder;
      this.orderingMediaRecorder = null;
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        if (recorder.state !== 'inactive') {
          try { recorder.stop(); } catch (e) {}
        }
      }
      if (this.orderingMediaStream) {
        this.orderingMediaStream.getTracks().forEach((track) => track.stop());
        this.orderingMediaStream = null;
      }
      if (this.orderingRecordedUrl) {
        URL.revokeObjectURL(this.orderingRecordedUrl);
        this.orderingRecordedUrl = null;
      }
      this.orderingRecordingPending = false;
      this.orderingRecording = false;
      this.orderingRecordingStopping = false;
      this.orderingPreReciting = false;
      this.orderingRecordingChunks = [];
    },

    buildSequenceSteps() {
      const verses = this.verses || [];
      if (!verses.length) return [];
      const steps = [];
      if (this.prevVerse) {
        steps.push({ anchor: this.prevVerse, expected: verses[0], isPrevPageAnchor: true });
      }
      for (let i = 0; i < verses.length - 1; i++) {
        steps.push({ anchor: verses[i], expected: verses[i + 1], isPrevPageAnchor: false });
      }
      return steps;
    },

    startOrderingTest(resetRounds = false, shouldPaint = true) {
      this.cleanupOrderingRecording();
      this.stopAudio();
      this.cleanupRecording();
      if (resetRounds) this.roundsCompleted = 0;
      this.orderingSteps = this.buildSequenceSteps();
      this.orderingIndex = 0;
      this.orderingPhase = 'ready';
      this.orderingAutoRecordAttempted = false;
      this.orderingPreReciting = false;
      this.orderingPrevAnchorRecited = false;
      this.orderingTimedOut = false;
      this.orderingChain = this.orderingSteps.length ? [this.orderingSteps[0].anchor] : [];
      this.stage = 'ordering';
      if (shouldPaint) this.paint();
    },

    playOrderingPrevAnchorThenRecord(anchor) {
      if (!anchor || !this.orderingPreReciting) return;
      const audio = this.ensureAudio();
      const session = this.orderingRecordingSession;
      this.playing = true;

      const proceedToRecord = () => {
        if (session !== this.orderingRecordingSession || !this.orderingPreReciting) return;
        this.orderingPreReciting = false;
        this.playing = false;
        audio.onended = null;
        audio.onerror = null;
        this.orderingAutoRecordAttempted = true;
        if (this.stage === 'ordering' && this.orderingPhase === 'ready') {
          this.startOrderingRecording();
        }
      };

      if (typeof playQuranAudioSegment === 'function') {
        playQuranAudioSegment(
          audio,
          audioUrl(anchor.surah, anchor.ayah),
          anchor.audioStartSec,
          anchor.audioEndSec,
          proceedToRecord,
          proceedToRecord
        );
      } else {
        audio.onended = proceedToRecord;
        audio.onerror = proceedToRecord;
        audio.src = audioUrl(anchor.surah, anchor.ayah);
        try {
          const p = audio.play();
          if (p && typeof p.catch === 'function') {
            p.catch(() => proceedToRecord());
          }
        } catch (e) {
          proceedToRecord();
        }
      }
    },

    skipOrderingPreRecite() {
      if (!this.orderingPreReciting) return;
      this.orderingPreReciting = false;
      this.stopAudio();
      this.orderingAutoRecordAttempted = true;
      this.startOrderingRecording();
    },

    async startOrderingRecording() {
      if (this.orderingRecording || this.orderingRecordingPending || this.orderingPhase !== 'ready') return;
      if (!this.isRecordingSupported()) {
        showToast(t('page_mic_unsupported', {}, 'التسجيل الصوتي غير مدعوم في هذا المتصفح.'), true);
        return;
      }
      this.stopAudio();
      this.cleanupOrderingRecording();
      this.orderingTimedOut = false;

      const session = this.orderingRecordingSession;
      this.orderingRecordingPending = true;
      this.paint();

      let stream;
      try {
        stream = await this.requestMic();
      } catch (err) {
        if (session === this.orderingRecordingSession) {
          this.orderingRecordingPending = false;
          showToast(t('page_mic_permission_denied', {}, 'تعذر الوصول إلى الميكروفون. يرجى السماح بالإذن لبدء التسميع.'), true);
          this.paint();
        }
        return;
      }

      this.orderingRecordingPending = false;
      if (session !== this.orderingRecordingSession) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      this.orderingMediaStream = stream;
      const chunks = this.orderingRecordingChunks = [];
      const mimeType = this.getBestMimeType();
      let recorder;
      try {
        recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
      } catch (e) {
        try {
          recorder = new MediaRecorder(stream);
        } catch (err) {
          stream.getTracks().forEach((track) => track.stop());
          this.orderingMediaStream = null;
          showToast(t('page_recording_failed', {}, 'تعذر بدء التسجيل. يمكنك إعادة المحاولة.'), true);
          this.paint();
          return;
        }
      }
      this.orderingMediaRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (session !== this.orderingRecordingSession) return;
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onerror = () => {
        if (session !== this.orderingRecordingSession) return;
        this.cleanupOrderingRecording();
        this.orderingPhase = 'ready';
        showToast(t('page_recording_failed', {}, 'حدث خطأ أثناء التسجيل.'), true);
        this.paint();
      };

      let finished = false;
      const finalizeOrderingRecording = (blob) => {
        if (finished || session !== this.orderingRecordingSession) return;
        finished = true;
        if (this.orderingStopWatchdogTimer) {
          clearTimeout(this.orderingStopWatchdogTimer);
          this.orderingStopWatchdogTimer = null;
        }
        stream.getTracks().forEach((track) => track.stop());
        if (this.orderingMediaStream === stream) this.orderingMediaStream = null;
        if (this.orderingMediaRecorder === recorder) this.orderingMediaRecorder = null;
        if (this.orderingWaveCtrl && typeof this.orderingWaveCtrl.stop === 'function') {
          this.orderingWaveCtrl.stop();
        }
        this.orderingWaveCtrl = null;

        if (blob && blob.size > 0) {
          this.orderingRecordedUrl = URL.createObjectURL(blob);
        }
        this.orderingRecording = false;
        this.orderingRecordingStopping = false;
        this.orderingPhase = 'review';
        this.paint();

        const player = document.getElementById('tikrar-quiz-recorded-audio');
        if (this.orderingRecordedUrl && player) {
          player.src = this.orderingRecordedUrl;
          player.playbackRate = this.playbackRate || 1;
          try {
            const p = player.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch (e) {}
        }
      };

      recorder.onstop = () => {
        if (session !== this.orderingRecordingSession) {
          stream.getTracks().forEach((track) => track.stop());
          if (this.orderingMediaStream === stream) this.orderingMediaStream = null;
          return;
        }
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: finalMime });
        finalizeOrderingRecording(blob);
      };

      this.orderingRecording = true;
      this.orderingPhase = 'recording';
      try {
        recorder.start(250);
      } catch (e) {
        stream.getTracks().forEach((track) => track.stop());
        this.orderingMediaStream = null;
        this.orderingMediaRecorder = null;
        this.orderingRecording = false;
        this.orderingPhase = 'ready';
        showToast(t('page_recording_failed', {}, 'تعذر بدء التسجيل.'), true);
        this.paint();
        return;
      }

      this.paint();
      if (window.StudioRecorderUI && typeof StudioRecorderUI.startWaveform === 'function') {
        this.orderingWaveCtrl = StudioRecorderUI.startWaveform(
          'tikrar-quiz-recording-wave',
          stream,
          () => false,
          () => this.orderingRecording
        );
      }
      this.startQuestionTimer();
    },

    stopOrderingRecording(isTimeout = false) {
      if (this.orderingRecordingStopping || !this.orderingRecording) return;
      this.orderingTimedOut = !!isTimeout;
      this.orderingRecordingStopping = true;
      this.clearChallengeTimers();
      if (this.orderingWaveCtrl && typeof this.orderingWaveCtrl.stop === 'function') {
        this.orderingWaveCtrl.stop();
      }
      this.orderingWaveCtrl = null;
      const stopBtn = document.getElementById('btn-tikrar-quiz-stop-record');
      if (stopBtn) {
        stopBtn.disabled = true;
        stopBtn.textContent = '⏳ ' + t('page_recording_finishing', {}, 'جارٍ تجهيز التسجيل…');
      }
      this.orderingRecording = false;
      const recorder = this.orderingMediaRecorder;
      const stopSession = this.orderingRecordingSession;
      if (recorder && recorder.state !== 'inactive') {
        if (this.orderingStopWatchdogTimer) clearTimeout(this.orderingStopWatchdogTimer);
        this.orderingStopWatchdogTimer = setTimeout(() => {
          if (stopSession === this.orderingRecordingSession && this.orderingRecordingStopping) {
            try {
              if (typeof recorder.onstop === 'function') recorder.onstop();
            } catch (err) {
              this.orderingRecordingStopping = false;
              this.orderingPhase = 'review';
              this.paint();
            }
          }
        }, 1200);
        try {
          recorder.stop();
        } catch (e) {
          try { recorder.onstop(); } catch (err) {
            this.orderingRecordingStopping = false;
            this.orderingPhase = 'review';
            this.paint();
          }
        }
        return;
      }
      if (this.orderingMediaStream) {
        this.orderingMediaStream.getTracks().forEach((track) => track.stop());
        this.orderingMediaStream = null;
      }
      this.orderingRecordingStopping = false;
      this.orderingPhase = 'review';
      this.paint();
    },

    onOrderingConfirmCorrect() {
      const step = this.orderingSteps[this.orderingIndex];
      if (!step || this.orderingPhase !== 'review') return;
      this.stopAudio();
      this.cleanupOrderingRecording();
      this.orderingChain.push(step.expected);
      if (window.AudioEngine && typeof AudioEngine.playSuccess === 'function') {
        AudioEngine.playSuccess();
      }

      const isEn = isEnglish();
      this.orderingIndex += 1;
      this.orderingPhase = 'ready';
      this.orderingAutoRecordAttempted = false;
      this.orderingPreReciting = false;
      this.orderingTimedOut = false;

      if (this.orderingIndex >= this.orderingSteps.length) {
        this.roundsCompleted += 1;
        if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') {
          AudioEngine.playCelebration();
        }

        if (this.roundsCompleted >= TOTAL_ROUNDS) {
          showToast(
            isEn
              ? `Completed all ${TOTAL_ROUNDS} passes! Proceeding to voice recitation.`
              : `أتممت جميع الجولات (${TOTAL_ROUNDS})! انتقال إلى التسميع الصوتي.`,
            false
          );
          this.stage = 'reciting';
          this.paint();
        } else {
          showToast(
            isEn
              ? `Pass ${this.roundsCompleted} of ${TOTAL_ROUNDS} complete — starting the next pass.`
              : `أتممت الجولة ${this.roundsCompleted} من ${TOTAL_ROUNDS} — ابدأ الجولة التالية.`,
            false
          );
          this.startOrderingTest(false, true);
        }
      } else {
        this.paint();
      }
    },

    onOrderingConfirmWrong() {
      if (this.orderingPhase !== 'review') return;
      this.stopAudio();
      this.cleanupOrderingRecording();
      this.orderingAttempts += 1;
      if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') {
        AudioEngine.playUndo();
      }
      const isEn = isEnglish();
      showToast(
        isEn
          ? '❌ Incorrect! Restarting pass from the first verse...'
          : '❌ تلاوة غير صحيحة! سيتم إعادة الجولة من أول آية...',
        true
      );
      this.startOrderingTest(false, true);
    },

    onOrderingHelp() {
      if (this.orderingPhase !== 'recording') return;
      this.stopAudio();
      this.cleanupOrderingRecording();
      this.orderingPhase = 'help';
      this.paint();
    },

    onOrderingHelpDone() {
      if (this.orderingPhase !== 'help') return;
      this.stopAudio();
      this.cleanupOrderingRecording();
      this.orderingAttempts += 1;
      if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') {
        AudioEngine.playUndo();
      }
      const isEn = isEnglish();
      showToast(
        isEn
          ? '🔄 Restarting pass from the first verse...'
          : '🔄 سيتم إعادة الجولة من أول آية...',
        false
      );
      this.startOrderingTest(false, true);
    },

    /* ---------------------------------------------------------------------
     * Voice Recording Engine (Single Stop Button, No Mushaf Help)
     * ------------------------------------------------------------------ */

    isRecordingSupported() {
      return typeof navigator !== 'undefined'
        && !!navigator.mediaDevices
        && typeof navigator.mediaDevices.getUserMedia === 'function'
        && typeof MediaRecorder !== 'undefined';
    },

    async requestMic() {
      if (!this.isRecordingSupported()) throw new Error('unsupported');
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch (err) {
        if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) throw err;
        return navigator.mediaDevices.getUserMedia({ audio: true });
      }
    },

    getBestMimeType() {
      if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
        return '';
      }
      const candidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/aac',
        'audio/ogg;codecs=opus',
        'audio/ogg',
      ];
      for (const candidate of candidates) {
        if (MediaRecorder.isTypeSupported(candidate)) return candidate;
      }
      return '';
    },

    cleanupRecording() {
      this.recordingSession += 1;
      this.stopWaveformVisualizer();
      if (this.recordingTimerId) {
        clearInterval(this.recordingTimerId);
        this.recordingTimerId = null;
      }
      const recorder = this.mediaRecorder;
      this.mediaRecorder = null;
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        if (recorder.state !== 'inactive') {
          try { recorder.stop(); } catch (e) {}
        }
      }
      if (this.mediaStream) {
        this.mediaStream.getTracks().forEach((track) => track.stop());
        this.mediaStream = null;
      }
      if (this.recordedAudioUrl) {
        URL.revokeObjectURL(this.recordedAudioUrl);
        this.recordedAudioUrl = null;
      }
      this.recording = false;
      this.recordingPaused = false;
      this.recordingPending = false;
      this.pausedAccumulatedMs = 0;
      this.pauseStartedAt = 0;
      this.recordingChunks = [];
    },

    startWaveformVisualizer(stream) {
      this.stopWaveformVisualizer();
      if (window.StudioRecorderUI && typeof StudioRecorderUI.startWaveform === 'function') {
        this._waveCtrl = StudioRecorderUI.startWaveform(
          'stage-recording-wave',
          stream,
          () => this.recordingPaused,
          () => this.recording
        );
      }
    },

    stopWaveformVisualizer() {
      if (this._waveCtrl && typeof this._waveCtrl.stop === 'function') {
        this._waveCtrl.stop();
      }
      this._waveCtrl = null;
    },

    supportsPause() {
      return !!(this.mediaRecorder && typeof this.mediaRecorder.pause === 'function' && typeof this.mediaRecorder.resume === 'function');
    },

    getElapsedRecordingSeconds() {
      if (!this.recordingStartTime) return 0;
      const endRef = this.recordingPaused ? (this.pauseStartedAt || Date.now()) : Date.now();
      return Math.max(0, Math.floor((endRef - this.recordingStartTime - this.pausedAccumulatedMs) / 1000));
    },

    togglePauseRecording() {
      if (!this.recording || !this.mediaRecorder) return;
      const isEn = isEnglish();
      if (!this.supportsPause()) {
        showToast(isEn ? 'Browser does not support pausing audio.' : 'المتصفح لا يدعم الإيقاف المؤقت لهذا المسجل.', true);
        return;
      }
      try {
        if (this.recordingPaused) {
          if (this.mediaRecorder.state === 'paused') this.mediaRecorder.resume();
          if (this.pauseStartedAt > 0) this.pausedAccumulatedMs += Math.max(0, Date.now() - this.pauseStartedAt);
          this.pauseStartedAt = 0;
          this.recordingPaused = false;
          showToast(isEn ? 'Recording resumed ▶️' : 'تمت متابعة التسجيل في نفس المحاولة ▶️', false);
        } else {
          if (this.mediaRecorder.state === 'recording') this.mediaRecorder.pause();
          this.pauseStartedAt = Date.now();
          this.recordingPaused = true;
          showToast(isEn ? 'Recording paused ⏸️' : 'تم إيقاف التسجيل مؤقتاً ⏸️', false);
        }
        if (window.StudioRecorderUI && typeof StudioRecorderUI.updateActiveConsoleDom === 'function') {
          StudioRecorderUI.updateActiveConsoleDom({
            paused: this.recordingPaused,
            liveLabel: isEn ? 'Live Recording' : 'جارٍ التسجيل المباشر',
            pausedLabel: isEn ? 'Recording paused' : 'التسجيل متوقف مؤقتاً',
            pauseLabel: isEn ? 'Pause' : 'إيقاف مؤقت',
            resumeLabel: isEn ? 'Resume' : 'متابعة التسجيل',
          });
        }
      } catch (e) {
        showToast(isEn ? 'Could not pause/resume recording.' : 'تعذر الإيقاف المؤقت للتسجيل.', true);
      }
    },

    setPlaybackRate(rate) {
      const num = Number(rate) || 1;
      this.playbackRate = num;
      const player = document.getElementById('recorded-audio');
      if (player) player.playbackRate = num;
      document.querySelectorAll('[data-stage-speed]').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.stageSpeed) === num);
      });
    },

    async startRecording() {
      if (this.recording || this.recordingPending) return;
      if (!this.isRecordingSupported()) {
        showToast(t('page_mic_unsupported', {}, 'التسجيل الصوتي غير مدعوم في هذا المتصفح.'), true);
        return;
      }
      this.stopAudio();
      this.cleanupRecording();

      const session = this.recordingSession;
      this.recordingPending = true;
      this.stage = 'reciting';
      this.paint();

      let stream;
      try {
        stream = await this.requestMic();
      } catch (err) {
        if (session === this.recordingSession) {
          this.recordingPending = false;
          showToast(t('page_mic_permission_denied', {}, 'تعذر الوصول إلى الميكروفون. يرجى السماح بالإذن أو كشف الصفحة مباشرة.'), true);
          this.paint();
        }
        return;
      }

      this.recordingPending = false;
      if (session !== this.recordingSession) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      this.mediaStream = stream;
      this.recordingChunks = [];

      const mimeType = this.getBestMimeType();
      let recorder;
      try {
        recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      } catch (err) {
        try {
          recorder = new MediaRecorder(stream);
        } catch (e2) {
          stream.getTracks().forEach((track) => track.stop());
          this.mediaStream = null;
          showToast(t('page_recorder_init_failed', {}, 'تعذر تهيئة المسجل الصوتي.'), true);
          this.paint();
          return;
        }
      }

      this.mediaRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (e && e.data && e.data.size > 0) {
          this.recordingChunks.push(e.data);
        }
      };

      recorder.onerror = () => {
        showToast(t('page_recording_error', {}, 'حدث خطأ أثناء التسجيل.'), true);
        this.cleanupRecording();
        this.paint();
      };

      recorder.onstop = () => {
        const type = (recorder && recorder.mimeType) || mimeType || 'audio/webm';
        if (this.recordingChunks.length) {
          const blob = new Blob(this.recordingChunks, { type });
          if (this.recordedAudioUrl) URL.revokeObjectURL(this.recordedAudioUrl);
          this.recordedAudioUrl = URL.createObjectURL(blob);
        }
        if (this.mediaStream) {
          this.mediaStream.getTracks().forEach((track) => track.stop());
          this.mediaStream = null;
        }
        this.mediaRecorder = null;
        this.recording = false;
        this.recordingPaused = false;
        this.pausedAccumulatedMs = 0;
        this.pauseStartedAt = 0;

        this.stage = 'audit';
        this.paint();
        this.scrollAuditReveal();

        const player = document.getElementById('recorded-audio');
        if (this.recordedAudioUrl && player) {
          player.src = this.recordedAudioUrl;
          player.playbackRate = this.playbackRate || 1;
          try {
            const p = player.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch (e) {}
        }
      };

      this.recordingStartTime = Date.now();
      this.pausedAccumulatedMs = 0;
      this.pauseStartedAt = 0;
      this.recordingPaused = false;
      this.recording = true;
      try {
        recorder.start(250);
      } catch (e) {
        stream.getTracks().forEach((track) => track.stop());
        this.mediaStream = null;
        this.mediaRecorder = null;
        this.recording = false;
        this.recordingPaused = false;
        showToast(t('page_recording_failed', {}, 'تعذر بدء التسجيل.'), true);
        this.paint();
        return;
      }

      this.paint();
      this.startWaveformVisualizer(stream);

      if (this.recordingTimerId) clearInterval(this.recordingTimerId);
      this.recordingTimerId = setInterval(() => {
        const elapsed = this.getElapsedRecordingSeconds();
        const m = Math.floor(elapsed / 60);
        const s = elapsed % 60;
        const timerEl = document.getElementById('stage-recording-timer') || document.getElementById('recording-timer');
        if (timerEl) {
          timerEl.textContent = String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
        }
      }, 250);
    },

    stopRecording() {
      this.stopWaveformVisualizer();
      if (this.recordingTimerId) {
        clearInterval(this.recordingTimerId);
        this.recordingTimerId = null;
      }
      this.recording = false;
      this.recordingPaused = false;
      const recorder = this.mediaRecorder;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch (e) {
          try { recorder.onstop(); } catch (err) {}
        }
        return;
      }
      if (this.mediaStream) {
        this.mediaStream.getTracks().forEach((track) => track.stop());
        this.mediaStream = null;
      }
      this.stage = 'audit';
      this.paint();
      this.scrollAuditReveal();
    },

    rerecord() {
      this.recordingPending = false;
      this.cleanupRecording();
      this.startRecording();
    },

    revealDirectly() {
      this.stopAudio();
      this.cleanupRecording();
      this.stage = 'audit';
      this.paint();
      this.scrollAuditReveal();
    },

    scrollAuditReveal() {
      requestAnimationFrame(() => {
        setTimeout(() => {
          const pageEl = document.getElementById('recitation-page');
          if (pageEl && typeof pageEl.scrollIntoView === 'function') {
            try { pageEl.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) {}
          }
        }, 45);
      });
    },

    /* ---------------------------------------------------------------------
     * Qari Audio & Completion
     * ------------------------------------------------------------------ */

    ensureAudio() {
      if (!this.audio) {
        this.audio = new Audio();
        this.audio.preload = 'none';
      }
      return this.audio;
    },

    stopAudio() {
      this.playing = false;
      this.playingIndex = -1;
      if (this.audio) {
        if (typeof stopQuranAudioSegment === 'function') stopQuranAudioSegment(this.audio);
        this.audio.onended = null;
        this.audio.onerror = null;
        try { this.audio.pause(); } catch (e) {}
      }
      const recPlayer = document.getElementById('recorded-audio');
      if (recPlayer) {
        try { recPlayer.pause(); } catch (e) {}
      }
      const quizRecPlayer = document.getElementById('tikrar-quiz-recorded-audio');
      if (quizRecPlayer) {
        try { quizRecPlayer.pause(); } catch (e) {}
      }
      const quizStopQariBtn = document.getElementById('btn-tikrar-quiz-stop-qari');
      if (quizStopQariBtn) quizStopQariBtn.classList.add('hidden');
      const quizQariBtn = document.getElementById('btn-tikrar-quiz-qari');
      if (quizQariBtn) quizQariBtn.classList.remove('hidden');
      document.querySelectorAll('.consolidation-ayah.is-playing').forEach((el) => {
        el.classList.remove('is-playing');
      });
      const stopQariBtn = document.getElementById('btn-stop-qari');
      if (stopQariBtn) stopQariBtn.classList.add('hidden');
      const qariBtn = document.getElementById('btn-qari-audio');
      if (qariBtn) qariBtn.classList.remove('hidden');
      const playForwardBtn = document.getElementById('btn-play-forward-chain');
      if (playForwardBtn) {
        playForwardBtn.innerHTML = '🔊 ' + escHtml(isEnglish() ? 'Listen Sequence' : 'استماع للتسلسل');
      }
    },

    playQariRange(versesList) {
      if (!versesList || !versesList.length) return;
      const recPlayer = document.getElementById('recorded-audio');
      if (recPlayer) {
        try { recPlayer.pause(); } catch (e) {}
      }
      const quizRecPlayer = document.getElementById('tikrar-quiz-recorded-audio');
      if (quizRecPlayer) {
        try { quizRecPlayer.pause(); } catch (e) {}
      }
      const quizQariBtn = document.getElementById('btn-tikrar-quiz-qari');
      if (quizQariBtn) quizQariBtn.classList.add('hidden');
      const quizStopQariBtn = document.getElementById('btn-tikrar-quiz-stop-qari');
      if (quizStopQariBtn) quizStopQariBtn.classList.remove('hidden');
      this.playing = true;
      this.playingIndex = 0;
      const audio = this.ensureAudio();

      const qariBtn = document.getElementById('btn-qari-audio');
      if (qariBtn) qariBtn.classList.add('hidden');
      const stopQariBtn = document.getElementById('btn-stop-qari');
      if (stopQariBtn) stopQariBtn.classList.remove('hidden');

      const playAt = (index) => {
        if (!this.playing || index >= versesList.length) {
          this.stopAudio();
          return;
        }
        this.playingIndex = index;
        const verse = versesList[index];
        document.querySelectorAll('.consolidation-ayah.is-playing').forEach((el) => {
          el.classList.remove('is-playing');
        });
        const current = document.querySelector(`.consolidation-ayah[data-ayah-key="${String(verse.key).replace(/"/g, '\\"')}"]`);
        if (current) current.classList.add('is-playing');

        const onSegErr = () => {
          showToast(t('page_audio_error', {}, 'تعذر تشغيل التلاوة. تأكد من الاتصال.'), true);
          this.stopAudio();
        };
        if (typeof playQuranAudioSegment === 'function') {
          playQuranAudioSegment(
            audio,
            audioUrl(verse.surah, verse.ayah),
            verse.audioStartSec,
            verse.audioEndSec,
            () => playAt(index + 1),
            onSegErr
          );
        } else {
          audio.onended = () => playAt(index + 1);
          audio.onerror = onSegErr;
          audio.src = audioUrl(verse.surah, verse.ayah);
          const p = audio.play();
          if (p && typeof p.catch === 'function') {
            p.catch(() => this.stopAudio());
          }
        }
      };

      playAt(0);
    },

    async confirmConsolidation() {
      this.clearChallengeTimers();
      this.stopAudio();
      this.cleanupRecording();
      const completeBtn = document.getElementById('btn-confirm-tikrar');
      if (completeBtn) completeBtn.disabled = true;

      try {
        await API.call('tasks/update_progress.php', {
          method: 'POST',
          body: {
            task_type: 'TIKRAR_AMS',
            completed_page: this.page,
            repetition_count: 10,
          },
          redirectOn401: true,
        });

        if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') {
          AudioEngine.playCelebration();
        }
        showToast(t('tikrar_celebration_toast', {}, 'ما شاء الله! أتممت تثبيت وتكرار صفحة الأمس بنجاح وانضمت لنطاق الربط مباركاً 🎉'), false);
        this.stage = 'complete';
        await loadSharedData();
        this.paintCompleted();
      } catch (err) {
        if (completeBtn) completeBtn.disabled = false;
        showToast(err.message, true);
      }
    },

    /* ---------------------------------------------------------------------
     * HTML Generators
     * ------------------------------------------------------------------ */

    heroHtml() {
      const isDone = this.stage === 'complete';
      let percent = 0;
      if (isDone) {
        percent = 100;
      } else if (this.stage === 'ordering') {
        const oTotal = this.orderingSteps.length || 1;
        const roundProgress = this.roundsCompleted + Math.min(1, this.orderingIndex / oTotal);
        percent = Math.round((roundProgress / TOTAL_ROUNDS) * 70);
      } else if (this.stage === 'reciting') {
        percent = 82;
      } else if (this.stage === 'audit') {
        percent = 92;
      }

      const circ = 2 * Math.PI * 18;
      const offset = circ * (1 - percent / 100);
      const taskTitle = (isEnglish() && this.task.title_en) ? this.task.title_en : (this.task.title_ar || 'تكرار حفظ الأمس');
      const rangeHint = (typeof formatPageVerseSummary === 'function')
        ? formatPageVerseSummary(this.page, isEnglish())
        : '';

      return `
        <section class="consolidation-hero">
          <div class="consolidation-hero-main">
            <div class="consolidation-eyebrow">🟠 ${escHtml(taskTitle)}</div>
            <h1 class="consolidation-title">${escHtml(t('hifz_page_title', { page: this.page }, `صفحة ${this.page}`))}</h1>
            <div class="consolidation-refs">${rangeHint ? escHtml(rangeHint) : ''}</div>
          </div>
          <div class="consolidation-ring" role="img" aria-label="${percent}%">
            <svg viewBox="0 0 44 44" aria-hidden="true">
              <circle class="consolidation-ring-bg" cx="22" cy="22" r="18"></circle>
              <circle class="consolidation-ring-fg" cx="22" cy="22" r="18"
                      style="stroke-dasharray: ${circ.toFixed(1)}; stroke-dashoffset: ${offset.toFixed(1)};"></circle>
            </svg>
            <strong>${percent}%</strong>
          </div>
        </section>`;
    },

    stepsNavHtml() {
      const isEn = isEnglish();
      const stageOrder = ['ordering', 'reciting', 'audit', 'complete'];
      const curIdx = stageOrder.indexOf(this.stage);

      const steps = [
        { id: 'ordering', num: isEn ? '1' : '١', label: t('tikrar_step_order', {}, isEn ? 'What Comes Next?' : 'ما الآية التي بعدها؟') },
        { id: 'reciting', num: isEn ? '2' : '٢', label: t('tikrar_step_recite', {}, isEn ? 'Recite' : 'التسميع الصوتي') },
        { id: 'audit', num: isEn ? '3' : '٣', label: t('tikrar_step_audit', {}, isEn ? 'Mushaf Audit' : 'مطابقة المصحف') },
      ];

      return `
        <section class="consolidation-steps tikrar-steps-3" aria-label="${escHtml(isEn ? 'Consolidation steps' : 'مراحل التثبيت')}">
          ${steps.map((s, idx) => {
            const isActive = this.stage === s.id;
            const isDone = curIdx > idx;
            const canJump = s.id !== 'audit';
            return `
              <button type="button" class="consolidation-step tikrar-step-btn ${isActive ? 'is-active' : ''} ${isDone ? 'is-done' : ''}"
                      ${canJump ? `data-jump-stage="${s.id}"` : 'disabled'}>
                <span>${isDone ? '✓' : s.num}</span><em>${escHtml(s.label)}</em>
              </button>`;
          }).join('')}
        </section>`;
    },

    sequenceChallengeHtml() {
      const isEn = isEnglish();
      const steps = this.orderingSteps;
      const idx = this.orderingIndex;
      const attempts = this.orderingAttempts;
      const chain = this.orderingChain;
      const totalLinks = steps.length;

      const title = t('tikrar_challenge_title', {}, isEn ? 'Ayah Test (What Comes Next?)' : 'اختبار ما الآية التي بعدها؟');

      if (totalLinks === 0) {
        return `
          <section class="consolidation-stage">
            <div class="consolidation-stage-head">
              <div>
                <h2>${escHtml(title)}</h2>
                <p class="hint">${escHtml(isEn ? 'This page contains a single verse, so you can proceed directly.' : 'تحتوي هذه الصفحة على آية واحدة فقط، لذا يمكنك الانتقال مباشرة للمرحلة التالية.')}</p>
              </div>
            </div>
            <div class="consolidation-actions" style="justify-content:center; margin-top:1rem;">
              <button type="button" class="btn btn-primary btn-record-main" id="btn-proceed-recite" style="background:#b45309; border-color:#b45309;">
                🎙️ ${escHtml(isEn ? 'Proceed to Voice Recitation ←' : 'الانتقال إلى التسميع الصوتي ←')}
              </button>
            </div>
          </section>`;
      }

      const isDone = idx >= totalLinks;
      if (isDone) {
        return `
          <section class="consolidation-stage">
            <div class="consolidation-stage-head">
              <div>
                <h2>${escHtml(isEn ? 'What Comes Next? Pass Complete!' : 'أتممت جولة «ما الآية التي بعدها؟» بنجاح!')}</h2>
                <p class="hint">${escHtml(isEn
                  ? `You completed pass ${this.roundsCompleted + 1} of ${TOTAL_ROUNDS}.`
                  : `أتممت الجولة ${this.roundsCompleted + 1} من ${TOTAL_ROUNDS}.`)}</p>
              </div>
            </div>

            <div class="consolidation-success" style="padding:1.35rem 0.75rem; text-align:center;">
              <div class="consolidation-success-icon" style="background:#166534; color:#fff; width:52px; height:52px; font-size:1.8rem; border-radius:50%; display:inline-grid; place-items:center; margin-bottom:0.75rem;">✓</div>
              <h3 style="margin:0 0 0.35rem; color:#166534; font-size:1.22rem;">
                ${escHtml(isEn ? `Pass ${this.roundsCompleted + 1} / ${TOTAL_ROUNDS} complete!` : `أتممت الجولة ${this.roundsCompleted + 1} / ${TOTAL_ROUNDS} ✓`)}
              </h3>
              ${attempts > 0 ? `
                <p class="hint" style="margin:0 0 0.9rem; font-size:0.86rem;">
                  ${escHtml(isEn ? `Restarts before mastery: ${attempts}` : `عدد مرات إعادة المحاولة قبل الإتقان: ${attempts}`)}
                </p>
              ` : `
                <p class="hint" style="margin:0 0 0.9rem; font-size:0.88rem;">
                  ${escHtml(isEn ? 'Flawless run on the very first attempt! 🎉' : 'إنجاز متقن من المحاولة الأولى دون أي خطأ! 🎉')}
                </p>
              `}

              <div class="consolidation-actions" style="justify-content:center; gap:0.7rem; flex-wrap:wrap;">
                <button type="button" class="btn btn-primary btn-record-main" id="btn-proceed-recite" style="background:#b45309; border-color:#b45309;">
                  🎙️ ${escHtml(isEn ? 'Next: Voice Recitation ←' : 'الانتقال إلى التسميع والتسجيل الصوتي ←')}
                </button>
                <button type="button" class="btn btn-ghost" id="btn-retry-ordering">
                  🔄 ${escHtml(isEn ? 'Retry Test' : 'إعادة الاختبار')}
                </button>
              </div>
            </div>

            <div class="tikrar-backward-chain" dir="rtl">
              <div class="tikrar-backward-chain-head">
                <span>🔗 ${escHtml(isEn ? 'Verified Chain (First → Last)' : 'السلسلة المكتملة (من الأولى إلى الأخيرة)')}</span>
                <button type="button" class="btn btn-ghost btn-sm" id="btn-play-forward-chain">
                  ${this.playing
                    ? '⏹️ ' + escHtml(t('page_stop_audio', {}, 'إيقاف'))
                    : '🔊 ' + escHtml(isEn ? 'Listen Sequence' : 'استماع للتسلسل')}
                </button>
              </div>
              <div class="tikrar-backward-chain-list">
                ${chain.map((v, cIdx) => `
                  <div class="tikrar-backward-chain-item">
                    <span class="tikrar-backward-chain-badge">${escHtml(v.surahName)} · ${escHtml(typeof formatWaqfArabicLabel === 'function' && v.isWaqfSegment ? formatWaqfArabicLabel(v, null, false) : `${t('page_ayah_word', {}, 'آية')} ${v.ayah}`)}</span>
                    <p>${escHtml(v.text)}</p>
                    ${cIdx < chain.length - 1 ? `<div class="tikrar-backward-arrow" aria-hidden="true">↓ بعدها</div>` : ''}
                  </div>
                `).join('')}
              </div>
            </div>
          </section>`;
      }

      const step = steps[idx];
      const pct = Math.round((idx / totalLinks) * 100);
      const anchor = step.anchor;
      const hintText = isEn
        ? `Complete pass ${this.roundsCompleted + 1} of ${TOTAL_ROUNDS}. Recite the next ayah within 30s, then compare with the correct verse. Any mistake resets the pass!`
        : `الجولة ${this.roundsCompleted + 1} من ${TOTAL_ROUNDS}. سمّع الآية التالية غيباً خلال ٣٠ ثانية ثم طابق تسجيلك مع الآية الصحيحة. أي خطأ يُعيد الجولة من البداية!`;

      const anchorBadge = step.isPrevPageAnchor
        ? `<span class="tikrar-backward-tag" style="background:#fef3c7; color:#b45309;">📖 ${escHtml(isEn ? 'Last ayah of previous page' : 'آخر آية من الصفحة السابقة')}</span>`
        : (idx === 0 ? `<span class="tikrar-backward-tag">${escHtml(isEn ? 'First ayah on page' : 'أول آية في الصفحة')}</span>` : '');

      let phaseHtml = '';
      if (this.orderingPreReciting) {
        phaseHtml = `
          <div class="attn-quiz-rec-box">
            <div class="recording-pulse-badge" style="background:var(--accent-soft); color:var(--accent); border-color:var(--accent-soft-border); margin-bottom:0.65rem;">
              <span>🔊</span>
              <span>${escHtml(isEn ? 'Listening to the last ayah of the previous page...' : 'جارٍ تلاوة آخر آية من الصفحة السابقة...')}</span>
            </div>
            <p class="hint" style="margin:0 0 0.75rem; text-align:center;">
              ${escHtml(isEn ? 'Recording will start automatically right after the Qari finishes.' : 'سيبدأ التسجيل تلقائياً فور انتهاء القارئ.')}
            </p>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-tikrar-quiz-skip-prerecite">
              ⏭️ ${escHtml(isEn ? 'Skip & Record Now' : 'تخطي وبدء التسجيل الآن')}
            </button>
          </div>`;
      } else if (this.orderingRecordingPending) {
        phaseHtml = `
          <div class="attn-quiz-rec-box">
            <div class="consolidation-spinner" aria-hidden="true"></div>
            <p class="hint" style="margin:0.5rem 0 0;">${escHtml(t('page_mic_requesting', {}, 'جارٍ تجهيز الميكروفون…'))}</p>
          </div>`;
      } else if (this.orderingPhase === 'recording') {
        phaseHtml = `
          <div class="attn-quiz-rec-box is-recording">
            <div class="recording-pulse-badge" style="margin-bottom:0.5rem;">
              <span class="recording-dot"></span>
              <span>${escHtml(isEn ? 'Recite the next ayah now (30s limit)...' : 'سمّع الآية التالية غيباً الآن (٣٠ ثانية)...')}</span>
            </div>
            <div class="studio-wave-wrap" style="width:100%; max-width:360px; margin:0.4rem auto;">
              <canvas id="tikrar-quiz-recording-wave" class="studio-wave-canvas" width="360" height="52"></canvas>
            </div>
            <div class="rh-rec-primary-zone">
              <button type="button" class="btn btn-danger btn-stop-record rh-btn-stop-main" id="btn-tikrar-quiz-stop-record">
                ⏹️ ${escHtml(isEn ? 'Done Reciting' : 'تم التسميع')}
              </button>
            </div>
            <div class="rh-rec-help-zone">
              <button type="button" class="btn rh-btn-help-safe" id="btn-tikrar-quiz-help">
                💡 ${escHtml(isEn ? 'Stuck? Show Ayah' : 'تعثرت؟ كشف الآية')}
              </button>
            </div>
          </div>`;
      } else if (this.orderingPhase === 'help') {
        phaseHtml = `
          <div class="studio-autostop-banner" role="status" style="margin-bottom:0.85rem;">
            <span class="studio-autostop-icon">💡</span>
            <div class="studio-autostop-copy">
              <strong>${escHtml(isEn ? 'Ayah revealed (Timer stopped)' : 'تم كشف الآية (توقف المؤقت)')}</strong>
              <span>${escHtml(isEn ? 'Review the verse below. When you are done, the pass will restart from the beginning.' : 'راجع الآية أدناه، وعند الانتهاء ستُعاد الجولة من البداية.')}</span>
            </div>
          </div>
          <div class="attn-quiz-reveal-box" dir="rtl">
            <div class="attn-quiz-reveal-label">
              <span>📖 ${escHtml(isEn ? 'Next ayah:' : 'الآية التالية:')}</span>
              <span class="tikrar-attempt-chip">${escHtml(step.expected.surahName)} · ${escHtml(typeof formatWaqfArabicLabel === 'function' && step.expected.isWaqfSegment ? formatWaqfArabicLabel(step.expected, null, false) : (isEn ? `v.${step.expected.ayah}` : `آية ${step.expected.ayah}`))}</span>
            </div>
            <p class="attn-quiz-reveal-text">﴿ ${escHtml(step.expected.text)} ﴾</p>
          </div>
          <div class="attn-quiz-qari-row">
            <button type="button" class="btn btn-ghost btn-sm${this.playing ? ' hidden' : ''}" id="btn-tikrar-quiz-qari">
              🔊 ${escHtml(isEn ? 'Listen to Qari' : 'استمع للقارئ')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm${!this.playing ? ' hidden' : ''}" id="btn-tikrar-quiz-stop-qari">
              ⏹️ ${escHtml(isEn ? 'Stop Qari' : 'إيقاف القارئ')}
            </button>
          </div>
          <div class="consolidation-actions" style="justify-content:center; margin-top:0.9rem;">
            <button type="button" class="btn btn-primary btn-record-main" id="btn-tikrar-quiz-help-done">
              ✓ ${escHtml(isEn ? 'Done — Restart Pass' : 'تمت المراجعة — إعادة الجولة من البداية')}
            </button>
          </div>`;
      } else if (this.orderingPhase === 'review') {
        const timeoutBanner = this.orderingTimedOut
          ? `<div class="studio-autostop-banner" role="status" style="margin-bottom:0.85rem;">
               <span class="studio-autostop-icon">⏱️</span>
               <div class="studio-autostop-copy">
                 <strong>${escHtml(isEn ? '30 seconds elapsed' : 'انتهت الـ ٣٠ ثانية')}</strong>
                 <span>${escHtml(isEn ? 'Recording stopped automatically. Compare your recitation with the verse below.' : 'توقف التسجيل تلقائياً. استمع لتلاوتك وطابقها مع الآية الصحيحة أدناه.')}</span>
               </div>
             </div>`
          : '';
        const speedPills = [1, 1.25, 1.5].map((sp) => `
          <button type="button" class="studio-speed-pill${(this.playbackRate || 1) === sp ? ' active' : ''}" data-tikrar-quiz-speed="${sp}">${sp}x</button>
        `).join('');
        const audioPlayerHtml = this.orderingRecordedUrl
          ? `<div class="attn-quiz-player-wrap">
               <div class="attn-quiz-player-head">
                 <span>🎧 ${escHtml(isEn ? 'Your recitation:' : 'تسجيل تلاوتك:')}</span>
                 <div class="studio-speed-pills">${speedPills}</div>
               </div>
               <audio id="tikrar-quiz-recorded-audio" class="studio-audio-el" controls src="${escHtml(this.orderingRecordedUrl)}"></audio>
             </div>`
          : `<p class="hint" style="text-align:center;">${escHtml(isEn ? 'No audio captured.' : 'لم يتم التقاط صوت.')}</p>`;

        phaseHtml = `
          ${timeoutBanner}
          <div class="attn-quiz-reveal-box" dir="rtl">
            <div class="attn-quiz-reveal-label">
              <span>📖 ${escHtml(isEn ? 'Correct next ayah:' : 'الآية الصحيحة التالية:')}</span>
              <span class="tikrar-attempt-chip">${escHtml(step.expected.surahName)} · ${escHtml(typeof formatWaqfArabicLabel === 'function' && step.expected.isWaqfSegment ? formatWaqfArabicLabel(step.expected, null, false) : (isEn ? `v.${step.expected.ayah}` : `آية ${step.expected.ayah}`))}</span>
            </div>
            <p class="attn-quiz-reveal-text">﴿ ${escHtml(step.expected.text)} ﴾</p>
          </div>
          ${audioPlayerHtml}
          <div class="attn-quiz-qari-row">
            <button type="button" class="btn btn-ghost btn-sm${this.playing ? ' hidden' : ''}" id="btn-tikrar-quiz-qari">
              🔊 ${escHtml(isEn ? 'Listen to Qari' : 'استمع للقارئ')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm${!this.playing ? ' hidden' : ''}" id="btn-tikrar-quiz-stop-qari">
              ⏹️ ${escHtml(isEn ? 'Stop Qari' : 'إيقاف القارئ')}
            </button>
          </div>
          <div class="attn-quiz-judge-row">
            <button type="button" class="btn btn-primary attn-quiz-judge-btn is-correct" id="btn-tikrar-quiz-correct">
              ✓ ${escHtml(isEn ? 'Correct — Next' : 'صحيح — التالي')}
            </button>
            <button type="button" class="btn btn-danger attn-quiz-judge-btn is-wrong" id="btn-tikrar-quiz-wrong">
              ✕ ${escHtml(isEn ? 'Wrong — Reset' : 'خطأ — إعادة من الأول')}
            </button>
          </div>`;
      } else {
        phaseHtml = `
          <div class="attn-quiz-rec-box">
            <p class="hint" style="margin:0 0 0.85rem; text-align:center;">
              ${escHtml(isEn
                ? 'Tap below to open the microphone and recite the next ayah within 30 seconds.'
                : 'اضغط أدناه لفتح الميكروفون وتسميع الآية التالية خلال ٣٠ ثانية.')}
            </p>
            <button type="button" class="btn btn-primary btn-record-main" id="btn-tikrar-quiz-start-record">
              🎙️ ${escHtml(isEn ? 'Open Recorder & Recite (30s)' : 'افتح المسجل وابدأ التسميع (٣٠ ث)')}
            </button>
          </div>`;
      }

      return `
        <section class="consolidation-stage">
          <div class="consolidation-stage-head">
            <div>
              <h2>${escHtml(title)}</h2>
              <p class="hint">${escHtml(hintText)}</p>
            </div>
          </div>

          <div class="tikrar-timer-box">
            <div class="tikrar-timer-top">
              <span class="tikrar-timer-label">
                ${escHtml(isEn ? `Pass ${this.roundsCompleted + 1} / ${TOTAL_ROUNDS}` : `الجولة ${this.roundsCompleted + 1} / ${TOTAL_ROUNDS}`)}
                <em class="tikrar-attempt-chip">${escHtml(isEn ? `Ayah ${idx + 1}/${totalLinks}` : `آية ${idx + 1}/${totalLinks}`)}</em>
                ${attempts > 0 ? `<em class="tikrar-attempt-chip">${escHtml(isEn ? `Attempt ${attempts + 1}` : `المحاولة ${attempts + 1}`)}</em>` : ''}
              </span>
              <span class="tikrar-timer-pill" id="tikrar-timer-pill">
                ⏱️ <strong id="tikrar-timer-num">${isEn ? '30s' : '٣٠ ث'}</strong>
              </span>
            </div>
            <div class="tikrar-timer-track" aria-hidden="true">
              <div class="tikrar-timer-bar" id="tikrar-timer-bar" style="width: 100%;"></div>
            </div>
          </div>

          <div class="consolidation-progress-line" style="margin-top:0.55rem;">
            <span>${escHtml(isEn ? 'Progress' : 'التقدم')}</span>
            <strong>${pct}%</strong>
          </div>
          <div class="consolidation-progress" style="margin: 0.35rem 0 0.9rem;">
            <span style="width: ${pct}%; background: #d97706;"></span>
          </div>

          <div class="tikrar-drill-box" dir="rtl">
            <div class="tikrar-drill-head">
              <span class="tikrar-drill-pill">
                🔗 ${escHtml(isEn ? 'What comes AFTER this ayah?' : 'ما الآية التي بعدها؟')}
              </span>
              <span class="tikrar-drill-pill" style="background:var(--accent-soft); color:var(--accent); border-color:var(--accent-soft-border);">
                ${escHtml(anchor.surahName)} · ${escHtml(typeof formatWaqfArabicLabel === 'function' && anchor.isWaqfSegment ? formatWaqfArabicLabel(anchor, null, false) : (isEn ? `v.${anchor.ayah}` : `آية ${anchor.ayah}`))}
              </span>
            </div>

            <div class="tikrar-drill-card tikrar-backward-card">
              <div class="tikrar-backward-anchor-label">
                <span>📍 ${escHtml(isEn ? 'Anchor Verse' : 'الآية الحالية')}</span>
                ${anchorBadge}
              </div>
              <div class="tikrar-drill-prompt-box tikrar-backward-anchor-box">
                <p class="tikrar-drill-prompt-text">﴿ ${escHtml(anchor.text)} ﴾</p>
              </div>

              <div class="tikrar-backward-q-title">
                ${escHtml(isEn ? 'Recite the verse that comes immediately AFTER this verse:' : 'سمّع الآية التي تأتي بعدها مباشرة:')}
              </div>

              ${phaseHtml}

              <div class="consolidation-actions" style="margin-top:0.85rem; justify-content:space-between;">
                <button type="button" class="btn btn-ghost btn-sm" id="btn-retry-ordering">
                  🔄 ${escHtml(isEn ? 'Restart' : 'إعادة من البداية')}
                </button>
              </div>
            </div>
          </div>

          ${chain.length > 1 ? `
            <div class="tikrar-backward-trail" dir="rtl">
              <div class="tikrar-backward-trail-title">
                🔗 ${escHtml(isEn ? 'Connected forward so far:' : 'ما تم ربطه حتى الآن:')}
              </div>
              <div class="tikrar-backward-trail-chips">
                ${chain.map((v) => `<span>${escHtml(typeof formatWaqfArabicLabel === 'function' ? formatWaqfArabicLabel(v, null, true) : `${v.surahName} ${v.ayah}`)}</span>`).join(' <em aria-hidden="true">→</em> ')}
              </div>
            </div>
          ` : ''}
        </section>`;
    },

    orderingStageHtml() {
      return this.sequenceChallengeHtml();
    },

    recitingStageHtml() {
      const first = this.verses[0];
      const words = promptWords(first ? first.text : '', 5);
      const isEn = isEnglish();
      const pillLabel = first
        ? `${first.surahName} · ${isEn ? `p.${this.page}` : `ص ${this.page}`}`
        : (isEn ? `Page ${this.page}` : `ص ${this.page}`);

      let recorderBox = '';
      if (this.recording && window.StudioRecorderUI) {
        recorderBox = StudioRecorderUI.renderActiveConsole({
          paused: this.recordingPaused,
          elapsedSeconds: this.getElapsedRecordingSeconds(),
          statusText: this.recordingPaused ? (isEn ? 'Recording paused' : 'التسجيل متوقف مؤقتاً') : (isEn ? 'Live Recording' : 'جارٍ التسجيل المباشر'),
          pagePillText: pillLabel,
          pauseLabel: this.recordingPaused ? (isEn ? 'Resume' : 'متابعة التسجيل') : (isEn ? 'Pause' : 'إيقاف مؤقت'),
          stopLabel: t('page_stop_recording', {}, 'إيقاف التسجيل ومطابقة المصحف'),
          pauseNote: isEn ? 'Pause anytime during interruptions without losing progress.' : 'يمكنك الإيقاف المؤقت عند أي انشغال ثم المتابعة في نفس التسجيل',
          stopBtnId: 'btn-stop-record',
        });
      } else if (window.StudioRecorderUI) {
        recorderBox = StudioRecorderUI.renderIdleConsole({
          topPillsHtml: `<span class="studio-page-pill">${escHtml(pillLabel)}</span>`,
          title: t('tikrar_recitation_title', {}, 'التسميع الصوتي غيباً'),
          hint: t('tikrar_recitation_hint', {}, 'سمّع الصفحة كاملة غيباً من أولها إلى آخرها أثناء التسجيل:'),
          startBtnHtml: `
            <button type="button" class="btn btn-primary btn-record-main" id="btn-start-record"${this.recordingPending ? ' disabled' : ''}>
              🎙️ ${escHtml(t('page_start_recording', {}, 'ابدأ تسجيل التلاوة الآن'))}
            </button>`,
          revealBtnHtml: `
            <button type="button" class="btn btn-ghost studio-reveal-btn" id="btn-reveal-direct">
              📖 ${escHtml(t('page_reveal_without_record', {}, 'كشف المصحف مباشرة بدون تسجيل'))}
            </button>`,
        });
      }

      return `
        <section class="consolidation-stage">
          <div class="consolidation-stage-head">
            <div>
              <h2>${escHtml(t('tikrar_recitation_title', {}, 'التسميع الصوتي غيباً'))}</h2>
              <p class="hint">${escHtml(t('tikrar_recitation_hint', {}, 'سمّع الصفحة كاملة غيباً من أولها إلى آخرها أثناء التسجيل:'))}</p>
            </div>
          </div>

          <div class="consolidation-prompt">
            <span class="consolidation-prompt-label">${escHtml(t('page_start_from', {}, 'ابدأ من هنا:'))}</span>
            <div class="consolidation-prompt-words" dir="rtl">
              ${words.map((w) => `<span>${escHtml(w)}</span>`).join('')}
              <span>…</span>
            </div>
          </div>

          ${recorderBox}
        </section>`;
    },

    auditStageHtml() {
      const subActionsHtml = `
        <button type="button" class="btn btn-ghost btn-sm" id="btn-rerecord">
          🔄 ${escHtml(t('page_rerecord', {}, 'إعادة التسجيل'))}
        </button>
        <button type="button" class="btn btn-ghost btn-sm${this.playing ? ' hidden' : ''}" id="btn-qari-audio">
          🔊 ${escHtml(t('page_listen_qari', {}, 'استمع للقارئ (مشاري العفاسي)'))}
        </button>
        <button type="button" class="btn btn-ghost btn-sm${!this.playing ? ' hidden' : ''}" id="btn-stop-qari">
          ⏹️ ${escHtml(t('page_stop_qari', {}, 'إيقاف تلاوة القارئ'))}
        </button>`;

      const playbackCard = window.StudioRecorderUI ? StudioRecorderUI.renderPlaybackCard({
        title: t('page_my_recording_label', {}, 'تسجيل تلاوتك:'),
        url: this.recordedAudioUrl,
        audioId: 'recorded-audio',
        playbackRate: this.playbackRate || 1,
        speedAttr: 'data-stage-speed',
        subActionsHtml,
        noticeText: t('tikrar_audit_notice', {}, 'استمع لتلاوتك وتابع في نص المصحف أدناه كلمة بكلمة لتدقيق أي خطأ أو سقط:'),
      }) : '';

      return `
        <section class="consolidation-stage">
          <div class="consolidation-stage-head">
            <div>
              <h2>${escHtml(t('tikrar_audit_title', {}, 'المطابقة والاستماع مع المصحف'))}</h2>
              <p class="hint">${escHtml(t('tikrar_audit_hint', {}, 'استمع لتسجيلك وقارنه بنص المصحف أدناه للتأكد من إتقان حفظ الأمس:'))}</p>
            </div>
          </div>

          ${playbackCard}

          <!-- Full Mushaf Page Revealed ONLY at Audit Stage -->
          <div id="recitation-page" class="consolidation-page-text" dir="rtl" style="margin-top:1rem;">
            ${this.verses.map((v) => `
              <div class="consolidation-ayah" data-ayah-key="${escHtml(v.key)}">
                <div class="consolidation-ayah-ref">${escHtml(v.surahName)} • ${escHtml(typeof formatWaqfArabicLabel === 'function' && v.isWaqfSegment ? formatWaqfArabicLabel(v, null, false) : `${t('page_ayah_word', {}, 'آية')} ${v.ayah}`)}</div>
                <p>${escHtml(v.text || '…')}</p>
              </div>
            `).join('')}
          </div>
        </section>`;
    },

    actionsHtml() {
      const isAudit = this.stage === 'audit';

      let primaryBtn = '';
      if (isAudit) {
        primaryBtn = `
          <button type="button" id="btn-confirm-tikrar" class="btn btn-success hifz-main-action" style="background:#047857;">
            ✓ ${escHtml(t('tikrar_btn_confirm_done', {}, 'أتممت التسميع والتدقيق — تثبيت الصفحة'))}
          </button>`;
      }

      // Note: btn-view-mushaf is removed to prevent peeking.
      // During reciting, only the single button in the recorder box exists (no duplicate).
      return `
        <div class="stage-actions is-sticky hifz-actions">
          <div class="stage-primary-actions">${primaryBtn}</div>
          <div class="hifz-sub-actions">
            <button type="button" id="btn-direct-complete" class="btn btn-ghost stage-icon-btn" title="${escHtml(t('btn_complete_all_rep', {}, 'إتمام التثبيت مباشرة'))}">
              ✓ ${escHtml(t('btn_complete_all_rep', {}, 'إتمام التثبيت مباشرة'))}
            </button>
            <button type="button" id="btn-focus" class="btn btn-ghost btn-focus-toggle stage-icon-btn" title="${escHtml(t('focus_mode_title', {}, 'التركيز'))}">
              <span class="focus-enter-label">🎯 ${escHtml(t('focus_mode', {}, 'التركيز'))}</span>
              <span class="focus-exit-label">✅ ${escHtml(t('focus_exit', {}, 'خروج'))}</span>
            </button>
            <button type="button" id="btn-open-mistake" class="btn btn-danger stage-icon-btn" title="${escHtml(t('btn_open_mistake', {}, 'تسجيل خطأ'))}">
              ${escHtml(t('btn_open_mistake', {}, 'تسجيل خطأ'))}
            </button>
          </div>
        </div>`;
    },

    paint() {
      const container = document.getElementById('task-content');
      if (!container) return;

      this.clearChallengeTimers();

      let stageHtml = '';
      if (this.stage === 'ordering') {
        stageHtml = this.orderingStageHtml();
      } else if (this.stage === 'reciting') {
        stageHtml = this.recitingStageHtml();
      } else if (this.stage === 'audit') {
        stageHtml = this.auditStageHtml();
      } else {
        this.paintCompleted();
        return;
      }

      container.innerHTML = `
        ${this.heroHtml()}
        ${this.stepsNavHtml()}
        ${stageHtml}
        ${this.recording || this.recordingPending ? '' : this.actionsHtml()}
      `;

      this.bindEvents();

      if (this.stage !== 'ordering') {
        this.cleanupOrderingRecording();
      } else if (
        this.orderingPhase === 'ready' &&
        !this.orderingRecording &&
        !this.orderingRecordingPending &&
        !this.orderingRecordingStopping &&
        !this.orderingPreReciting &&
        this.orderingSteps.length > 0 &&
        this.orderingIndex < this.orderingSteps.length
      ) {
        const curStep = this.orderingSteps[this.orderingIndex];
        if (curStep && curStep.isPrevPageAnchor && !this.orderingPrevAnchorRecited) {
          this.orderingPrevAnchorRecited = true;
          this.orderingPreReciting = true;
          this.paint();
          this.playOrderingPrevAnchorThenRecord(curStep.anchor);
        } else if (!this.orderingAutoRecordAttempted) {
          this.orderingAutoRecordAttempted = true;
          setTimeout(() => {
            if (
              this.stage === 'ordering' &&
              this.orderingPhase === 'ready' &&
              !this.orderingRecording &&
              !this.orderingRecordingPending &&
              !this.orderingPreReciting
            ) {
              this.startOrderingRecording();
            }
          }, 0);
        }
      }
    },

    paintCompleted() {
      const container = document.getElementById('task-content');
      if (!container) return;
      this.clearChallengeTimers();
      const total = this.verses.length;

      container.innerHTML = `
        ${this.heroHtml()}
        <section class="consolidation-stage">
          <div class="consolidation-success" role="status" style="text-align:center; padding:2rem 1rem;">
            <div class="consolidation-success-icon" style="background:#166534; color:#fff; width:58px; height:58px; font-size:2rem; border-radius:50%; display:inline-grid; place-items:center; margin:0 auto 1rem;">✓</div>
            <h2 style="color:#166534; font-size:1.45rem;">${escHtml(t('tikrar_done_title', {}, 'بارك الله فيك، أتممت تثبيت صفحة الأمس'))}</h2>
            <p class="hint" style="font-size:1rem; margin:0.5rem 0 1.5rem;">
              ${escHtml(t('tikrar_done_desc', { page: this.page, total }, `انتقلت صفحة ${this.page} بنجاح إلى نطاق الربط المستمر لتلاوتها مع محفوظك.`))}
            </p>
            <div class="consolidation-actions" style="justify-content: center; gap:0.75rem; flex-wrap:wrap;">
              <a href="rabt.html" class="btn btn-primary" style="background:#0f766e; border-color:#0f766e;">
                ${escHtml(t('btn_go_to_rabt', {}, 'الانتقال إلى نافذة الربط ←'))}
              </a>
              <a href="dashboard.html" class="btn btn-ghost">
                ${escHtml(t('back_to_dashboard', {}, 'العودة لدفتر اليوم'))}
              </a>
            </div>
          </div>
        </section>`;
    },

    paintError(error) {
      const container = document.getElementById('task-content');
      if (!container) return;
      const message = (error && error.message) ? error.message : t('hifz_load_error', {}, 'تعذر تحميل الآيات.');
      container.innerHTML = `
        <div class="task-page-head hifz-head">
          <h2>${escHtml(t('hifz_load_error', {}, 'تعذر تحميل نص الآيات.'))}</h2>
          <p class="hint">${escHtml(message)}</p>
          <button type="button" id="tikrar-retry" class="btn btn-primary">${escHtml(t('hifz_retry', {}, 'إعادة المحاولة'))}</button>
        </div>`;
      const retry = document.getElementById('tikrar-retry');
      if (retry) retry.addEventListener('click', () => this.mount());
    },

    bindEvents() {
      // Stepper jump buttons
      document.querySelectorAll('.tikrar-step-btn[data-jump-stage]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.dataset.jumpStage;
          if (!target || target === this.stage) return;
          this.clearChallengeTimers();
          this.stopAudio();
          this.cleanupRecording();
          if (target === 'ordering') {
            this.startOrderingTest(true, true);
          } else {
            this.stage = target;
            this.paint();
          }
        });
      });

      // Oral "What Comes Next?" challenge bindings
      const quizSkipPreBtn = document.getElementById('btn-tikrar-quiz-skip-prerecite');
      if (quizSkipPreBtn) quizSkipPreBtn.addEventListener('click', () => this.skipOrderingPreRecite());

      const quizStartRecBtn = document.getElementById('btn-tikrar-quiz-start-record');
      if (quizStartRecBtn) quizStartRecBtn.addEventListener('click', () => this.startOrderingRecording());

      const quizStopRecBtn = document.getElementById('btn-tikrar-quiz-stop-record');
      if (quizStopRecBtn) quizStopRecBtn.addEventListener('click', () => this.stopOrderingRecording(false));

      const quizHelpBtn = document.getElementById('btn-tikrar-quiz-help');
      if (quizHelpBtn) quizHelpBtn.addEventListener('click', () => this.onOrderingHelp());

      const quizHelpDoneBtn = document.getElementById('btn-tikrar-quiz-help-done');
      if (quizHelpDoneBtn) quizHelpDoneBtn.addEventListener('click', () => this.onOrderingHelpDone());

      const quizQariBtn = document.getElementById('btn-tikrar-quiz-qari');
      if (quizQariBtn) {
        quizQariBtn.addEventListener('click', () => {
          const step = this.orderingSteps[this.orderingIndex];
          if (step && step.expected) this.playQariRange([step.expected]);
        });
      }

      const quizStopQariBtn = document.getElementById('btn-tikrar-quiz-stop-qari');
      if (quizStopQariBtn) quizStopQariBtn.addEventListener('click', () => this.stopAudio());

      const quizCorrectBtn = document.getElementById('btn-tikrar-quiz-correct');
      if (quizCorrectBtn) quizCorrectBtn.addEventListener('click', () => this.onOrderingConfirmCorrect());

      const quizWrongBtn = document.getElementById('btn-tikrar-quiz-wrong');
      if (quizWrongBtn) quizWrongBtn.addEventListener('click', () => this.onOrderingConfirmWrong());

      document.querySelectorAll('[data-tikrar-quiz-speed]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const num = Number(btn.dataset.tikrarQuizSpeed) || 1;
          this.playbackRate = num;
          const qp = document.getElementById('tikrar-quiz-recorded-audio');
          if (qp) qp.playbackRate = num;
          document.querySelectorAll('[data-tikrar-quiz-speed]').forEach((b) => {
            b.classList.toggle('active', Number(b.dataset.tikrarQuizSpeed) === num);
          });
        });
      });
      const quizPlayer = document.getElementById('tikrar-quiz-recorded-audio');
      if (quizPlayer && this.playbackRate && this.playbackRate !== 1) {
        quizPlayer.playbackRate = this.playbackRate;
      }

      const retryOrderingBtn = document.getElementById('btn-retry-ordering');
      if (retryOrderingBtn) {
        retryOrderingBtn.addEventListener('click', () => this.startOrderingTest(true, true));
      }

      const playForwardChainBtn = document.getElementById('btn-play-forward-chain');
      if (playForwardChainBtn) {
        playForwardChainBtn.addEventListener('click', () => {
          if (this.playing) {
            this.stopAudio();
            playForwardChainBtn.innerHTML = '🔊 ' + escHtml(isEnglish() ? 'Listen Sequence' : 'استماع للتسلسل');
            return;
          }
          playForwardChainBtn.innerHTML = '⏹️ ' + escHtml(t('page_stop_audio', {}, 'إيقاف'));
          this.playQariRange(this.orderingChain);
        });
      }

      // Transition to Voice Recitation
      const proceedReciteBtn = document.getElementById('btn-proceed-recite');
      if (proceedReciteBtn) {
        proceedReciteBtn.addEventListener('click', () => {
          this.stage = 'reciting';
          this.paint();
        });
      }

      // Voice recording buttons
      const startRecBtn = document.getElementById('btn-start-record');
      if (startRecBtn) startRecBtn.addEventListener('click', () => this.startRecording());

      const pauseRecBtn = document.getElementById('btn-pause-record');
      if (pauseRecBtn) pauseRecBtn.addEventListener('click', () => this.togglePauseRecording());

      const stopRecBtn = document.getElementById('btn-stop-record');
      if (stopRecBtn) stopRecBtn.addEventListener('click', () => this.stopRecording());

      const revealBtn = document.getElementById('btn-reveal-direct');
      if (revealBtn) revealBtn.addEventListener('click', () => this.revealDirectly());

      // Playback speed pills
      document.querySelectorAll('[data-stage-speed]').forEach((btn) => {
        btn.addEventListener('click', () => this.setPlaybackRate(btn.dataset.stageSpeed));
      });
      const player = document.getElementById('recorded-audio');
      if (player && this.playbackRate && this.playbackRate !== 1) {
        player.playbackRate = this.playbackRate;
      }

      // Playback & Audit
      const rerecordBtn = document.getElementById('btn-rerecord');
      if (rerecordBtn) rerecordBtn.addEventListener('click', () => this.rerecord());

      const qariBtn = document.getElementById('btn-qari-audio');
      if (qariBtn) qariBtn.addEventListener('click', () => this.playQariRange(this.verses));

      const stopQariBtn = document.getElementById('btn-stop-qari');
      if (stopQariBtn) stopQariBtn.addEventListener('click', () => this.stopAudio());

      // Confirm consolidation
      const confirmBtn = document.getElementById('btn-confirm-tikrar');
      if (confirmBtn) confirmBtn.addEventListener('click', () => this.confirmConsolidation());

      // Direct complete fallback
      const directCompleteBtn = document.getElementById('btn-direct-complete');
      if (directCompleteBtn) {
        directCompleteBtn.addEventListener('click', async () => {
          const msg = t('tikrar_direct_complete_confirm', {}, 'هل تريد إتمام تثبيت صفحة الأمس مباشرة؟');
          const ok = window.RHDialog
            ? await window.RHDialog.confirm({
                message: msg,
                trigger: directCompleteBtn,
                fallbackFocus: directCompleteBtn,
              })
            : window.confirm(msg);
          if (ok) this.confirmConsolidation();
        });
      }

      // Mistake Logger Modal
      const mistake = document.getElementById('btn-open-mistake');
      if (mistake) mistake.addEventListener('click', () => openMistakeModal(this.page));
    },
  };

  window.TikrarPage = TikrarPage;
})();
