'use strict';

/* ==========================================================================
   Rafeequl Hifz — TIKRAR_AMS Yesterday's Consolidation Gauntlet
   
   4-Step Mastery Flow:
     1. Ayah Sequencing Challenge (تحدي ترتيب تسلسل الآيات):
        Student reconstructs the correct order of the scrambled page's ayat
        from memory.
     2. Endings & Transitions Challenge (تحدي فواصل الآيات وروابط الانتقال):
        A high-difficulty recall test: tests exact ayah endings (فواصل الآيات)
        and next-ayah transitions (الانتقال للآية التالية) without hints.
     3. Voice Recitation (التسميع والتسجيل الصوتي غيباً):
        Student records yesterday's complete page from memory without looking.
        (Single stop button, no duplicates, no Mushaf peeking).
     4. Mushaf Audit & Verification (المطابقة والاستماع مع المصحف):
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

  const TikrarPage = {
    task: null,
    page: 0,
    verses: [],
    shuffledBank: [],
    placed: [],
    quran: null,
    loading: false,
    stage: 'ordering', // 'ordering' | 'backward' | 'drill' | 'reciting' | 'audit' | 'complete'

    // Stage 2: Backwards Recall Test State
    backwardSteps: [],
    backwardIndex: 0,
    backwardScore: 0,
    backwardAnswered: false,
    backwardChain: [],
    backwardTimerId: null,

    // Stage 3: Drill State
    drillQuestions: [],
    drillIndex: 0,
    drillScore: 0,
    drillAnswered: false,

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

        // Initialize stage 1
        this.resetOrdering(false);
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
          verses.push({
            index: idx++,
            page,
            surah: sId,
            ayah,
            surahName: surahName(sId),
            text: this.getVerseText(sId, ayah),
            key: `${sId}:${ayah}`,
          });
        }
      });
      return verses;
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
     * Stage 1: Ayah Sequencing Logic
     * ------------------------------------------------------------------ */

    resetOrdering(shouldPaint = true) {
      this.placed = [];
      let shuffled = shuffle(this.verses);
      if (this.verses.length > 2 && shuffled[0].index === 0) {
        shuffled = shuffle(this.verses);
      }
      this.shuffledBank = shuffled;
      if (shouldPaint) this.paint();
    },

    undoLastPlaced() {
      if (!this.placed.length) return;
      const last = this.placed.pop();
      this.shuffledBank.push(last);
      this.shuffledBank = shuffle(this.shuffledBank);
      if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') {
        AudioEngine.playUndo();
      }
      this.paint();
    },

    onAyahCardTapped(cardKey, cardEl) {
      const targetIndex = this.placed.length;
      const expectedAyah = this.verses[targetIndex];
      if (!expectedAyah) return;

      if (cardKey === expectedAyah.key) {
        const foundIdx = this.shuffledBank.findIndex((v) => v.key === cardKey);
        if (foundIdx !== -1) {
          const [placedAyah] = this.shuffledBank.splice(foundIdx, 1);
          this.placed.push(placedAyah);
        }

        if (window.AudioEngine && typeof AudioEngine.playSuccess === 'function') {
          AudioEngine.playSuccess();
        }

        if (this.placed.length === this.verses.length) {
          if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') {
            AudioEngine.playCelebration();
          }
          showToast(t('tikrar_challenge_done', {}, 'ما شاء الله! رتبت آيات الصفحة كاملة بنجاح ✓'), false);
        }

        this.paint();
      } else {
        if (cardEl) {
          cardEl.classList.remove('is-wrong');
          void cardEl.offsetWidth; // reflow
          cardEl.classList.add('is-wrong');
        }
        if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') {
          AudioEngine.playUndo();
        }
        showToast(t('tikrar_wrong_toast', {}, 'ليست هذه الآية التالية، تذكر بداية الآية بعد الآية الحالية...'), true);
      }
    },

    /* ---------------------------------------------------------------------
     * Stage 2: Backwards Recall Test (الاختبار العكسي — معرفة كل آية وما قبلها)
     * ------------------------------------------------------------------ */

    buildBackwardSteps() {
      const verses = this.verses || [];
      if (verses.length < 2) return [];

      const steps = [];
      for (let i = verses.length - 1; i >= 1; i--) {
        const anchor = verses[i];
        const expectedPrev = verses[i - 1];

        // Pick up to 3 distractors from the same page (excluding anchor and expectedPrev)
        const pool = verses.filter((v) => v.key !== anchor.key && v.key !== expectedPrev.key);
        const distractors = shuffle(pool).slice(0, 3);
        const options = shuffle([expectedPrev, ...distractors]).map((v) => ({
          key: v.key,
          text: v.text,
          surahName: v.surahName,
          ayah: v.ayah,
          isCorrect: v.key === expectedPrev.key,
        }));

        steps.push({
          anchor,
          expectedPrev,
          options,
          hadMistake: false,
          solved: false,
        });
      }
      return steps;
    },

    startBackwardTest() {
      if (this.backwardTimerId) {
        clearTimeout(this.backwardTimerId);
        this.backwardTimerId = null;
      }
      this.stopAudio();
      this.cleanupRecording();
      this.backwardSteps = this.buildBackwardSteps();
      this.backwardIndex = 0;
      this.backwardScore = 0;
      this.backwardAnswered = false;
      this.backwardChain = this.verses.length ? [this.verses[this.verses.length - 1]] : [];
      this.stage = 'backward';
      this.paint();
    },

    onBackwardOptionTap(optKey, btnEl) {
      if (this.backwardAnswered) return;
      const step = this.backwardSteps[this.backwardIndex];
      if (!step) return;

      const isEn = isEnglish();
      if (optKey === step.expectedPrev.key) {
        this.backwardAnswered = true;
        step.solved = true;
        if (!step.hadMistake) {
          this.backwardScore += 1;
        }
        this.backwardChain.push(step.expectedPrev);

        if (btnEl) btnEl.classList.add('is-correct');
        document.querySelectorAll('.tikrar-backward-opt').forEach((b) => {
          b.disabled = true;
          if (b.dataset.ayahKey === step.expectedPrev.key) b.classList.add('is-correct');
        });

        if (window.AudioEngine && typeof AudioEngine.playSuccess === 'function') {
          AudioEngine.playSuccess();
        }

        const feedbackEl = document.getElementById('backward-feedback');
        if (feedbackEl) {
          feedbackEl.className = 'tikrar-drill-feedback is-correct';
          feedbackEl.innerHTML = `<span>✓</span> <span>${escHtml(isEn
            ? `Correct! ${step.expectedPrev.surahName} ${step.expectedPrev.ayah} precedes Ayah ${step.anchor.ayah}.`
            : `أحسنت! (${step.expectedPrev.surahName} آية ${step.expectedPrev.ayah}) تسبق آية ${step.anchor.ayah} مباشرة.`)}</span>`;
          feedbackEl.classList.remove('hidden');
        }

        if (this.backwardTimerId) clearTimeout(this.backwardTimerId);
        this.backwardTimerId = setTimeout(() => {
          this.backwardTimerId = null;
          this.backwardIndex += 1;
          this.backwardAnswered = false;
          this.paint();
        }, 950);
      } else {
        step.hadMistake = true;
        if (btnEl) {
          btnEl.classList.remove('is-wrong');
          void btnEl.offsetWidth;
          btnEl.classList.add('is-wrong');
          btnEl.disabled = true;
        }
        if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') {
          AudioEngine.playUndo();
        }
        showToast(isEn
          ? 'Not the verse before this one — think backwards from the start of the anchor verse.'
          : 'ليست هذه الآية التي تسبقها مباشرة — تذكّر الآية المنتهية قبل بداية الآية المعروضة.', true);
      }
    },

    revealBackwardStep() {
      if (this.backwardAnswered) return;
      const step = this.backwardSteps[this.backwardIndex];
      if (!step) return;

      step.hadMistake = true;
      this.backwardAnswered = true;
      step.solved = true;
      this.backwardChain.push(step.expectedPrev);

      document.querySelectorAll('.tikrar-backward-opt').forEach((b) => {
        b.disabled = true;
        if (b.dataset.ayahKey === step.expectedPrev.key) b.classList.add('is-correct');
      });

      const isEn = isEnglish();
      const feedbackEl = document.getElementById('backward-feedback');
      if (feedbackEl) {
        feedbackEl.className = 'tikrar-drill-feedback is-wrong';
        feedbackEl.innerHTML = `<span>📖</span> <span>${escHtml(isEn
          ? `Preceding verse (${step.expectedPrev.surahName} ${step.expectedPrev.ayah}):`
          : `الآية السابقة لها (${step.expectedPrev.surahName} آية ${step.expectedPrev.ayah}):`)}</span>`;
        feedbackEl.classList.remove('hidden');
      }

      if (this.backwardTimerId) clearTimeout(this.backwardTimerId);
      this.backwardTimerId = setTimeout(() => {
        this.backwardTimerId = null;
        this.backwardIndex += 1;
        this.backwardAnswered = false;
        this.paint();
      }, 1600);
    },

    /* ---------------------------------------------------------------------
     * Stage 3: Endings & Transitions Drill (تحدي فواصل الآيات والانتقالات)
     * ------------------------------------------------------------------ */

    buildDrillQuestions() {
      const verses = this.verses || [];
      if (!verses.length) return [];

      const questions = [];
      const total = verses.length;
      const qCount = Math.min(5, Math.max(3, total));

      // Choose distinct indices spread across the page
      const chosenIndices = [];
      if (total <= qCount) {
        for (let i = 0; i < total; i++) chosenIndices.push(i);
      } else {
        for (let i = 0; i < qCount; i++) {
          const idx = Math.floor((i * total) / qCount);
          if (!chosenIndices.includes(idx)) chosenIndices.push(idx);
        }
        for (let i = 0; i < total && chosenIndices.length < qCount; i++) {
          if (!chosenIndices.includes(i)) chosenIndices.push(i);
        }
      }

      // Collect endings & openings pool
      const allEndings = [];
      const allOpenings = [];
      verses.forEach((v) => {
        const words = v.text.trim().split(/\s+/);
        if (words.length >= 3) {
          allEndings.push({ text: words.slice(-3).join(' '), ayahKey: v.key });
        }
        if (words.length >= 3) {
          allOpenings.push({ text: words.slice(0, 4).join(' '), ayahKey: v.key });
        }
      });

      chosenIndices.forEach((vIdx, stepIdx) => {
        const v = verses[vIdx];
        const words = v.text.trim().split(/\s+/);
        const canTestTransition = (vIdx < total - 1);
        const testType = (stepIdx % 2 === 1 && canTestTransition) ? 'transition' : 'ending';

        if (testType === 'transition') {
          const nextV = verses[vIdx + 1];
          const nextWords = nextV.text.trim().split(/\s+/);
          const promptEnding = words.slice(-4).join(' ');
          const correctNext = nextWords.slice(0, Math.min(5, nextWords.length)).join(' ');

          const distractors = allOpenings
            .filter((o) => o.ayahKey !== nextV.key && o.text !== correctNext)
            .map((o) => o.text);

          const shuffledDist = shuffle(distractors);
          const chosenDist = shuffledDist.slice(0, 2);

          let fallbackIdx = 0;
          const fallbackOpenings = ['يَا أَيُّهَا الَّذِينَ آمَنُوا', 'وَإِذْ قَالَ مُوسَىٰ', 'إِنَّ الَّذِينَ كَفَرُوا'];
          while (chosenDist.length < 2 && fallbackIdx < fallbackOpenings.length) {
            if (!chosenDist.includes(fallbackOpenings[fallbackIdx])) {
              chosenDist.push(fallbackOpenings[fallbackIdx]);
            }
            fallbackIdx++;
          }

          const options = shuffle([
            { text: correctNext, isCorrect: true },
            { text: chosenDist[0], isCorrect: false },
            { text: chosenDist[1], isCorrect: false },
          ]);

          questions.push({
            type: 'transition',
            surahName: v.surahName,
            ayah: v.ayah,
            nextAyah: nextV.ayah,
            promptEnding,
            correctText: correctNext,
            options,
          });
        } else {
          // Ending test
          let headWords = '';
          let correctEnding = '';
          if (words.length >= 7) {
            headWords = words.slice(0, words.length - 3).join(' ');
            correctEnding = words.slice(-3).join(' ');
          } else if (words.length >= 4) {
            headWords = words.slice(0, words.length - 2).join(' ');
            correctEnding = words.slice(-2).join(' ');
          } else {
            headWords = words[0] || '';
            correctEnding = words.slice(1).join(' ') || words[0];
          }

          const distractors = allEndings
            .filter((e) => e.ayahKey !== v.key && e.text !== correctEnding)
            .map((e) => e.text);

          const shuffledDist = shuffle(distractors);
          const chosenDist = shuffledDist.slice(0, 2);

          let genIdx = 0;
          while (chosenDist.length < 2 && genIdx < GENERIC_QURAN_ENDINGS.length) {
            const candidate = GENERIC_QURAN_ENDINGS[genIdx];
            if (!chosenDist.includes(candidate) && candidate !== correctEnding) {
              chosenDist.push(candidate);
            }
            genIdx++;
          }

          const options = shuffle([
            { text: correctEnding, isCorrect: true },
            { text: chosenDist[0] || GENERIC_QURAN_ENDINGS[0], isCorrect: false },
            { text: chosenDist[1] || GENERIC_QURAN_ENDINGS[1], isCorrect: false },
          ]);

          questions.push({
            type: 'ending',
            surahName: v.surahName,
            ayah: v.ayah,
            headWords,
            correctText: correctEnding,
            options,
          });
        }
      });

      return questions;
    },

    startDrill() {
      this.drillQuestions = this.buildDrillQuestions();
      this.drillIndex = 0;
      this.drillScore = 0;
      this.drillAnswered = false;
      this.stage = 'drill';
      this.paint();
    },

    onDrillAnswer(selectedOpt, optEl) {
      if (this.drillAnswered) return;
      this.drillAnswered = true;

      const q = this.drillQuestions[this.drillIndex];
      const isCorrect = selectedOpt && selectedOpt.isCorrect;

      if (isCorrect) {
        this.drillScore += 1;
        if (optEl) optEl.classList.add('is-correct');
        if (window.AudioEngine && typeof AudioEngine.playSuccess === 'function') {
          AudioEngine.playSuccess();
        }
        showToast(t('tikrar_drill_correct_toast', {}, 'إجابة صحيحة ومتقنة ✓'), false);
      } else {
        if (optEl) optEl.classList.add('is-wrong');
        // Highlight correct option
        document.querySelectorAll('.tikrar-drill-opt').forEach((btn) => {
          if (btn.dataset.correct === 'true') {
            btn.classList.add('is-correct');
          }
        });
        if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') {
          AudioEngine.playUndo();
        }
        showToast(t('tikrar_drill_wrong_toast', {}, 'انتبه للفاصلة، الإجابة الصحيحة موضحة بالأخضر'), true);
      }

      // Disable all options
      document.querySelectorAll('.tikrar-drill-opt').forEach((btn) => {
        btn.disabled = true;
      });

      // Show feedback and auto advance
      const feedbackEl = document.getElementById('drill-feedback');
      if (feedbackEl) {
        feedbackEl.className = `tikrar-drill-feedback ${isCorrect ? 'is-correct' : 'is-wrong'}`;
        feedbackEl.innerHTML = isCorrect
          ? `<span>✓</span> <span>${escHtml(t('tikrar_drill_correct_toast', {}, 'إجابة صحيحة ومتقنة ✓'))}</span>`
          : `<span>⚠️</span> <span>${escHtml(t('tikrar_drill_wrong_toast', {}, 'الإجابة الصحيحة هي: '))} <strong>${escHtml(q.correctText)}</strong></span>`;
        feedbackEl.classList.remove('hidden');
      }

      const delay = isCorrect ? 900 : 1800;
      setTimeout(() => {
        this.nextDrillQuestion();
      }, delay);
    },

    nextDrillQuestion() {
      this.drillIndex += 1;
      this.drillAnswered = false;
      this.paint();
    },

    /* ---------------------------------------------------------------------
     * Stage 3: Voice Recording Engine (Single Stop Button, No Mushaf Help)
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
     * Stage 4: Qari Audio & Completion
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
        this.audio.onended = null;
        this.audio.onerror = null;
        try { this.audio.pause(); } catch (e) {}
      }
      const recPlayer = document.getElementById('recorded-audio');
      if (recPlayer) {
        try { recPlayer.pause(); } catch (e) {}
      }
      document.querySelectorAll('.consolidation-ayah.is-playing').forEach((el) => {
        el.classList.remove('is-playing');
      });
      const stopQariBtn = document.getElementById('btn-stop-qari');
      if (stopQariBtn) stopQariBtn.classList.add('hidden');
      const qariBtn = document.getElementById('btn-qari-audio');
      if (qariBtn) qariBtn.classList.remove('hidden');
      const playBackwardBtn = document.getElementById('btn-play-backward-chain');
      if (playBackwardBtn) {
        playBackwardBtn.innerHTML = '🔊 ' + escHtml(isEnglish() ? 'Listen Backwards' : 'استماع للسلسلة عكسياً');
      }
    },

    playQariRange(versesList) {
      if (!versesList || !versesList.length) return;
      const recPlayer = document.getElementById('recorded-audio');
      if (recPlayer) {
        try { recPlayer.pause(); } catch (e) {}
      }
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

        audio.onended = () => playAt(index + 1);
        audio.onerror = () => {
          showToast(t('page_audio_error', {}, 'تعذر تشغيل التلاوة. تأكد من الاتصال.'), true);
          this.stopAudio();
        };
        audio.src = audioUrl(verse.surah, verse.ayah);
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => this.stopAudio());
        }
      };

      playAt(0);
    },

    async confirmConsolidation() {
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
        const total = this.verses.length;
        percent = total > 0 ? Math.round((this.placed.length / total) * 20) : 0;
      } else if (this.stage === 'backward') {
        const bTotal = this.backwardSteps.length || 1;
        percent = 20 + Math.round((this.backwardIndex / bTotal) * 25);
      } else if (this.stage === 'drill') {
        const qTotal = this.drillQuestions.length || 1;
        percent = 45 + Math.round((this.drillIndex / qTotal) * 20);
      } else if (this.stage === 'reciting') {
        percent = 80;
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
      const stageOrder = ['ordering', 'backward', 'drill', 'reciting', 'audit', 'complete'];
      const curIdx = stageOrder.indexOf(this.stage);

      const steps = [
        { id: 'ordering', num: isEn ? '1' : '١', label: t('tikrar_step_order', {}, isEn ? 'Order' : 'تسلسل الآيات') },
        { id: 'backward', num: isEn ? '2' : '٢', label: isEn ? 'Backwards Test' : 'الاختبار العكسي' },
        { id: 'drill', num: isEn ? '3' : '٣', label: t('tikrar_step_drill', {}, isEn ? 'Transitions' : 'فواصل وانتقالات') },
        { id: 'reciting', num: isEn ? '4' : '٤', label: t('tikrar_step_recite', {}, isEn ? 'Recite' : 'التسميع الصوتي') },
        { id: 'audit', num: isEn ? '5' : '٥', label: t('tikrar_step_audit', {}, isEn ? 'Mushaf Audit' : 'مطابقة المصحف') },
      ];

      return `
        <section class="consolidation-steps tikrar-steps-5" aria-label="${escHtml(isEn ? 'Consolidation steps' : 'مراحل التثبيت')}">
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

    orderingStageHtml() {
      const total = this.verses.length;
      const count = this.placed.length;
      const isAllPlaced = count === total;
      const percent = total > 0 ? Math.round((count / total) * 100) : 0;

      return `
        <section class="consolidation-stage">
          <div class="consolidation-stage-head">
            <div>
              <h2>${escHtml(t('tikrar_challenge_title', {}, 'تحدي تسلسل الآيات والربط'))}</h2>
              <p class="hint">${escHtml(t('tikrar_challenge_hint', {}, 'رتب آيات صفحة الأمس بالترتيب الصحيح غيباً لاختبار قوة الربط بين الآيات. انقر على الآية التالية في التسلسل:'))}</p>
            </div>
          </div>

          <div class="consolidation-progress-line">
            <span>${escHtml(t('tikrar_placed_count', { count, total }, `${count} من ${total} آية مرتبة`))}</span>
            <strong>${percent}%</strong>
          </div>
          <div class="consolidation-progress" style="margin: 0.45rem 0 1rem;">
            <span style="width: ${percent}%; background: #d97706;"></span>
          </div>

          <!-- Placed Target Slots -->
          <div class="tikrar-slots-container" dir="rtl">
            <div style="font-size:0.88rem; font-weight:700; color:#b45309; margin-bottom:0.5rem;">
              ${escHtml(t('tikrar_placed_title', {}, 'الآيات المرتبة بالترتيب الصحيح:'))}
            </div>
            ${count === 0 ? `
              <div class="tikrar-slot-empty">
                ${escHtml(t('tikrar_slot_empty_hint', {}, 'ابدأ بالنقر على الآية الأولى من الصفحة من البنك أدناه...'))}
              </div>
            ` : `
              <div class="tikrar-slot-list">
                ${this.placed.map((v, i) => `
                  <div class="tikrar-slot-item">
                    <span class="tikrar-slot-order">${i + 1}</span>
                    <div class="tikrar-slot-content">
                      <div class="tikrar-slot-ref">${escHtml(v.surahName)} • ${escHtml(t('page_ayah_word', {}, 'آية'))} ${v.ayah}</div>
                      <p class="tikrar-slot-text">${escHtml(v.text)}</p>
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>

          ${isAllPlaced ? `
            <div class="consolidation-success" style="padding:1.2rem 0.5rem; text-align:center;">
              <div class="consolidation-success-icon" style="background:#166534; color:#fff; width:48px; height:48px; font-size:1.6rem; border-radius:50%; display:inline-grid; place-items:center; margin-bottom:0.5rem;">✓</div>
              <h3 style="margin:0 0 0.3rem; color:#166534;">${escHtml(t('tikrar_challenge_done', {}, 'ما شاء الله! رتبت آيات الصفحة كاملة بنجاح ✓'))}</h3>
              <p class="hint" style="margin:0 0 1rem;">${escHtml(isEnglish()
                ? 'Now test your memorization backwards: identify each verse and what precedes it!'
                : 'الآن حان وقت التحدي العكسي: اختبر حفظك من آخر آية في الصفحة رجوعاً إلى الأولى!')}</p>
              <button type="button" class="btn btn-primary btn-record-main" id="btn-proceed-backward" style="background:#d97706; border-color:#d97706;">
                🔁 ${escHtml(isEnglish() ? 'Proceed to Backwards Memorization Test ←' : 'الانتقال إلى الاختبار العكسي للآيات ←')}
              </button>
            </div>
          ` : `
            <!-- Shuffled Bank -->
            <div class="tikrar-bank-head">
              <span class="tikrar-bank-title">${escHtml(t('tikrar_bank_title', {}, 'بنك الآيات المشوشة (انقر على الآية التالية):'))}</span>
              <span class="tikrar-bank-hint">${escHtml(t('tikrar_bank_subhint', {}, 'الآية التالية المطلوبة: رقم'))} ${count + 1}</span>
            </div>

            <div class="tikrar-bank" dir="rtl">
              ${this.shuffledBank.map((v) => {
                const words = promptWords(v.text, 6).join(' ');
                return `
                  <button type="button" class="tikrar-bank-item" data-ayah-key="${escHtml(v.key)}">
                    <span class="tikrar-bank-preview">${escHtml(words)} …</span>
                    <span class="tikrar-bank-badge">${escHtml(v.surahName)}</span>
                  </button>`;
              }).join('')}
            </div>

            <div class="consolidation-actions" style="margin-top:1rem;">
              <button type="button" class="btn btn-ghost btn-sm" id="btn-undo-order"${count === 0 ? ' disabled' : ''}>
                ↩ ${escHtml(t('tikrar_undo_btn', {}, 'تراجع عن آخر آية'))}
              </button>
              <button type="button" class="btn btn-ghost btn-sm" id="btn-reset-order"${count === 0 ? ' disabled' : ''}>
                🔄 ${escHtml(t('tikrar_reset_btn', {}, 'إعادة ترتيب الآيات'))}
              </button>
              <button type="button" class="btn btn-ghost btn-sm tikrar-backward-shortcut" id="btn-start-backward-now">
                🔁 ${escHtml(isEnglish() ? 'Test Backwards Now' : 'اختبار الحفظ عكسياً الآن')}
              </button>
            </div>
          `}
        </section>`;
    },

    backwardStageHtml() {
      const isEn = isEnglish();
      const totalLinks = this.backwardSteps.length;

      if (totalLinks === 0) {
        return `
          <section class="consolidation-stage">
            <div class="consolidation-stage-head">
              <div>
                <h2>${escHtml(isEn ? 'Backwards Memorization Test' : 'الاختبار العكسي للآيات')}</h2>
                <p class="hint">${escHtml(isEn ? 'This page contains a single verse, so there are no preceding-verse links to test.' : 'تحتوي هذه الصفحة على آية واحدة فقط، لذا يمكنك الانتقال مباشرة للتحدي التالي.')}</p>
              </div>
            </div>
            <div class="consolidation-actions" style="justify-content:center; margin-top:1rem;">
              <button type="button" class="btn btn-primary btn-record-main" id="btn-proceed-drill" style="background:#d97706; border-color:#d97706;">
                🔥 ${escHtml(t('tikrar_to_drill_btn', {}, 'الانتقال إلى تحدي فواصل الآيات والانتقالات ←'))}
              </button>
            </div>
          </section>`;
      }

      const idx = this.backwardIndex;
      const isDone = idx >= totalLinks;

      if (isDone) {
        const pct = Math.round((this.backwardScore / totalLinks) * 100);
        const isMaster = pct >= 80;

        return `
          <section class="consolidation-stage">
            <div class="consolidation-stage-head">
              <div>
                <h2>${escHtml(isEn ? 'Backwards Recall Results' : 'نتيجة الاختبار العكسي للآيات')}</h2>
                <p class="hint">${escHtml(isEn ? 'Testing from the last ayah back to the first cements deep bidirectional recall.' : 'اجتياز الاختبار من آخر آية رجوعاً إلى الأولى يرسخ التمكن العميق من الصفحة.')}</p>
              </div>
            </div>

            <div class="consolidation-success" style="padding:1.4rem 0.75rem; text-align:center;">
              <div class="consolidation-success-icon" style="background:${isMaster ? '#166534' : '#d97706'}; color:#fff; width:52px; height:52px; font-size:1.8rem; border-radius:50%; display:inline-grid; place-items:center; margin-bottom:0.75rem;">
                ${isMaster ? '✓' : '🔁'}
              </div>
              <h3 style="margin:0 0 0.35rem; color:${isMaster ? '#166534' : '#b45309'}; font-size:1.25rem;">
                ${escHtml(isEn
                  ? `First-try accuracy: ${this.backwardScore} / ${totalLinks} (${pct}%)`
                  : `الدقة من المحاولة الأولى: ${this.backwardScore} من ${totalLinks} (${pct}%)`)}
              </h3>
              <p class="hint" style="margin:0 0 1.15rem; font-size:0.92rem;">
                ${isMaster
                  ? escHtml(isEn ? 'Excellent! You know each verse and the verse before it backwards.' : 'ما شاء الله! ربطك العكسي بين كل آية والتي قبلها متقن وقوي 🎉')
                  : escHtml(isEn ? 'Good effort! Practice the backwards chain again or continue to the next challenge.' : 'أداء جيد! يمكنك إعادة الاختبار العكسي لزيادة التثبيت أو الانتقال للتحدي التالي.')}
              </p>

              <div class="consolidation-actions" style="justify-content:center; gap:0.7rem; flex-wrap:wrap;">
                <button type="button" class="btn btn-primary btn-record-main" id="btn-proceed-drill" style="background:#d97706; border-color:#d97706;">
                  🔥 ${escHtml(t('tikrar_to_drill_btn', {}, 'الانتقال إلى تحدي فواصل الآيات والانتقالات ←'))}
                </button>
                <button type="button" class="btn btn-ghost" id="btn-retry-backward">
                  🔄 ${escHtml(isEn ? 'Retry Backwards Test' : 'إعادة الاختبار العكسي')}
                </button>
              </div>
            </div>

            <div class="tikrar-backward-chain" dir="rtl">
              <div class="tikrar-backward-chain-head">
                <span>🔁 ${escHtml(isEn ? 'Verified Backwards Chain (Last → First)' : 'السلسلة العكسية المكتملة (من الأخيرة إلى الأولى)')}</span>
                <button type="button" class="btn btn-ghost btn-sm" id="btn-play-backward-chain">
                  ${this.playing ? '⏹️ ' + escHtml(t('page_stop_audio', {}, 'إيقاف')) : '🔊 ' + escHtml(isEn ? 'Listen Backwards' : 'استماع للسلسلة عكسياً')}
                </button>
              </div>
              <div class="tikrar-backward-chain-list">
                ${this.backwardChain.map((v, cIdx) => `
                  <div class="tikrar-backward-chain-item">
                    <span class="tikrar-backward-chain-badge">${escHtml(v.surahName)} · ${escHtml(t('page_ayah_word', {}, 'آية'))} ${v.ayah}</span>
                    <p>${escHtml(v.text)}</p>
                    ${cIdx < this.backwardChain.length - 1 ? '<div class="tikrar-backward-arrow" aria-hidden="true">↑ يسبقها</div>' : ''}
                  </div>
                `).join('')}
              </div>
            </div>
          </section>`;
      }

      const step = this.backwardSteps[idx];
      const pct = Math.round((idx / totalLinks) * 100);
      const anchor = step.anchor;

      return `
        <section class="consolidation-stage">
          <div class="consolidation-stage-head">
            <div>
              <h2>${escHtml(isEn ? 'Backwards Memorization Test' : 'الاختبار العكسي للآيات (من النهاية للبداية)')}</h2>
              <p class="hint">${escHtml(isEn
                ? 'Recall the verse that comes immediately BEFORE the highlighted verse. Ayah numbers are hidden until you answer.'
                : 'تذكّر الآية التي تأتي مباشرة قبل الآية المعروضة. أرقام الآيات مخفية للاختبار الحقيقي حتى تجيب.')}</p>
            </div>
          </div>

          <div class="consolidation-progress-line">
            <span>${escHtml(isEn ? `Step ${idx + 1} of ${totalLinks} (walking backwards)` : `الخطوة ${idx + 1} من ${totalLinks} (نزولاً عكسياً)`)}</span>
            <strong>${pct}%</strong>
          </div>
          <div class="consolidation-progress" style="margin: 0.45rem 0 1rem;">
            <span style="width: ${pct}%; background: #d97706;"></span>
          </div>

          <div class="tikrar-drill-box" dir="rtl">
            <div class="tikrar-drill-head">
              <span class="tikrar-drill-pill">🔁 ${escHtml(isEn ? 'What comes BEFORE this ayah?' : 'ما الآية التي قبلها؟')}</span>
              <span class="tikrar-drill-pill" style="background:rgba(15, 118, 110, 0.09); color:#0f766e; border-color:rgba(15, 118, 110, 0.22);">
                ${escHtml(anchor.surahName)}
              </span>
            </div>

            <div class="tikrar-drill-card tikrar-backward-card">
              <div class="tikrar-backward-anchor-label">
                <span>📍 ${escHtml(isEn ? 'Current Anchor Verse' : 'الآية الحالية (المرتكز)')}</span>
                ${idx === 0 ? `<span class="tikrar-backward-tag">${escHtml(isEn ? 'Last ayah on page' : 'آخر آية في الصفحة')}</span>` : ''}
              </div>
              <div class="tikrar-drill-prompt-box tikrar-backward-anchor-box">
                <p class="tikrar-drill-prompt-text">﴿ ${escHtml(anchor.text)} ﴾</p>
              </div>

              <div class="tikrar-backward-q-title">
                ${escHtml(isEn ? 'Select the verse that comes immediately BEFORE this verse:' : 'اختر الآية التي تسبق هذه الآية مباشرة في السورة:')}
              </div>

              <div class="tikrar-drill-options">
                ${step.options.map((opt) => `
                  <button type="button" class="tikrar-drill-opt tikrar-backward-opt" data-ayah-key="${escHtml(opt.key)}">
                    <span class="tikrar-drill-opt-text">${escHtml(opt.text)}</span>
                  </button>
                `).join('')}
              </div>

              <div id="backward-feedback" class="tikrar-drill-feedback hidden" role="status"></div>

              <div class="consolidation-actions" style="margin-top:0.85rem; justify-content:space-between;">
                <button type="button" class="btn btn-ghost btn-sm" id="btn-reveal-backward">
                  👁️ ${escHtml(isEn ? 'Reveal preceding verse' : 'كشف الآية السابقة')}
                </button>
                <button type="button" class="btn btn-ghost btn-sm" id="btn-skip-to-drill">
                  ${escHtml(isEn ? 'Skip to Transitions →' : 'تخطي إلى الفواصل ←')}
                </button>
              </div>
            </div>
          </div>

          ${this.backwardChain.length > 1 ? `
            <div class="tikrar-backward-trail" dir="rtl">
              <div class="tikrar-backward-trail-title">🔗 ${escHtml(isEn ? 'Connected backwards so far:' : 'ما تم ربطه عكسياً حتى الآن:')}</div>
              <div class="tikrar-backward-trail-chips">
                ${this.backwardChain.map((v) => `<span>${escHtml(v.surahName)} ${v.ayah}</span>`).join(' <em aria-hidden="true">←</em> ')}
              </div>
            </div>
          ` : ''}
        </section>`;
    },

    drillStageHtml() {
      const qTotal = this.drillQuestions.length;
      const qIndex = this.drillIndex;
      const isDone = qIndex >= qTotal;

      if (isDone) {
        // Summary Card
        const pct = qTotal > 0 ? Math.round((this.drillScore / qTotal) * 100) : 100;
        const isMaster = pct >= 80;

        return `
          <section class="consolidation-stage">
            <div class="consolidation-stage-head">
              <div>
                <h2>${escHtml(t('tikrar_drill_result_title', {}, 'نتيجة تحدي فواصل الآيات والانتقالات'))}</h2>
                <p class="hint">${escHtml(t('tikrar_drill_hint', {}, 'أجب عن الأسئلة بدقة لاختبار تمكنك التام من خواتيم الآيات وبدايات الآيات التالية غيباً.'))}</p>
              </div>
            </div>

            <div class="consolidation-success" style="padding:1.5rem 1rem; text-align:center;">
              <div class="consolidation-success-icon" style="background:${isMaster ? '#166534' : '#d97706'}; color:#fff; width:52px; height:52px; font-size:1.8rem; border-radius:50%; display:inline-grid; place-items:center; margin-bottom:0.75rem;">
                ${isMaster ? '✓' : '⭐'}
              </div>
              <h3 style="margin:0 0 0.4rem; color:${isMaster ? '#166534' : '#b45309'}; font-size:1.3rem;">
                ${escHtml(t('tikrar_drill_score', { score: this.drillScore, total: qTotal }, `النقاط: ${this.drillScore} من ${qTotal} (${pct}%)`))}
              </h3>
              <p class="hint" style="margin:0 0 1.25rem; font-size:0.95rem;">
                ${isMaster
                  ? escHtml(t('tikrar_drill_success_msg', {}, 'ما شاء الله! إتقانك لفواصل الآيات وانتقالاتها قوي ومتين 🎉'))
                  : escHtml(t('tikrar_drill_encourage_msg', {}, 'أداء طيب! ركّز على الفواصل التي أخطأت فيها أثناء التسميع الصوتي الآن.'))}
              </p>

              <div class="consolidation-actions" style="justify-content:center; gap:0.75rem; flex-wrap:wrap;">
                <button type="button" class="btn btn-primary btn-record-main" id="btn-proceed-recite" style="background:#d97706; border-color:#d97706;">
                  🎙️ ${escHtml(t('tikrar_btn_proceed_recite', {}, 'الانتقال إلى التسميع والتسجيل الصوتي غيباً ←'))}
                </button>
                <button type="button" class="btn btn-ghost" id="btn-retry-drill">
                  ${escHtml(t('tikrar_drill_retry_btn', {}, '🔄 إعادة التحدي'))}
                </button>
              </div>
            </div>
          </section>`;
      }

      const q = this.drillQuestions[qIndex];
      const isTransition = q.type === 'transition';

      return `
        <section class="consolidation-stage">
          <div class="consolidation-stage-head">
            <div>
              <h2>${escHtml(t('tikrar_drill_title', {}, 'تحدي فواصل الآيات وروابط الانتقال'))}</h2>
              <p class="hint">${escHtml(t('tikrar_drill_hint', {}, 'أجب عن الأسئلة بدقة لاختبار تمكنك التام من خواتيم الآيات وبدايات الآيات التالية غيباً.'))}</p>
            </div>
          </div>

          <div class="tikrar-drill-box" dir="rtl">
            <div class="tikrar-drill-head">
              <span class="tikrar-drill-pill">
                ${isTransition ? escHtml(t('tikrar_drill_badge_transition', {}, '🔗 رابط الانتقال')) : escHtml(t('tikrar_drill_badge_ending', {}, '🎯 فاصلة الآية'))}
              </span>
              <span class="tikrar-drill-pill" style="background:rgba(22, 101, 52, 0.08); color:#166534; border-color:rgba(22, 101, 52, 0.2);">
                ${escHtml(t('tikrar_drill_q_num', { current: qIndex + 1, total: qTotal }, `السؤال ${qIndex + 1} من ${qTotal}`))}
              </span>
            </div>

            <div class="tikrar-drill-card">
              <div class="tikrar-drill-q-title">
                <span>📖</span>
                <span>${escHtml(q.surahName)} • ${escHtml(t('page_ayah_word', {}, 'آية'))} ${q.ayah}</span>
              </div>

              ${isTransition ? `
                <div class="tikrar-drill-prompt-box">
                  <p class="tikrar-drill-prompt-text">
                    تنتهي الآية بـ: ﴿ … ${escHtml(q.promptEnding)} ﴾
                  </p>
                </div>
                <div style="font-weight:700; color:var(--text, #13302d); margin-bottom:0.75rem; font-size:0.95rem;">
                  ${escHtml(t('tikrar_drill_transition_q', {}, 'بماذا تبدأ الآية التالية مباشرة في التلاوة؟'))}
                </div>
              ` : `
                <div class="tikrar-drill-prompt-box">
                  <p class="tikrar-drill-prompt-text">
                    قال تعالى: ﴿ ${escHtml(q.headWords)} <span class="tikrar-drill-blank">[ ؟؟؟ ]</span> ﴾
                  </p>
                </div>
                <div style="font-weight:700; color:var(--text, #13302d); margin-bottom:0.75rem; font-size:0.95rem;">
                  ${escHtml(t('tikrar_drill_ending_q', {}, 'ما هي فاصلة وخاتمة هذه الآية الكريمة؟'))}
                </div>
              `}

              <!-- Options -->
              <div class="tikrar-drill-options">
                ${q.options.map((opt, i) => `
                  <button type="button" class="tikrar-drill-opt" data-opt-index="${i}" data-correct="${opt.isCorrect ? 'true' : 'false'}">
                    <span class="tikrar-drill-opt-text">${escHtml(opt.text)}</span>
                  </button>
                `).join('')}
              </div>

              <div id="drill-feedback" class="tikrar-drill-feedback hidden" role="status"></div>
            </div>
          </div>
        </section>`;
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
                <div class="consolidation-ayah-ref">${escHtml(v.surahName)} • ${escHtml(t('page_ayah_word', {}, 'آية'))} ${v.ayah}</div>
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
          <button type="button" id="btn-confirm-tikrar" class="btn btn-success hifz-main-action" style="background:#059669;">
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

      let stageHtml = '';
      if (this.stage === 'ordering') {
        stageHtml = this.orderingStageHtml();
      } else if (this.stage === 'backward') {
        stageHtml = this.backwardStageHtml();
      } else if (this.stage === 'drill') {
        stageHtml = this.drillStageHtml();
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
    },

    paintCompleted() {
      const container = document.getElementById('task-content');
      if (!container) return;
      const total = this.verses.length;
      const isEn = isEnglish();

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
              <button type="button" class="btn btn-ghost" id="btn-practice-backward">
                🔁 ${escHtml(isEn ? 'Practice Backwards Recall' : 'تدرب على الاختبار العكسي')}
              </button>
              <a href="dashboard.html" class="btn btn-ghost">
                ${escHtml(t('back_to_dashboard', {}, 'العودة لدفتر اليوم'))}
              </a>
            </div>
          </div>
        </section>`;

      const practiceBackwardBtn = document.getElementById('btn-practice-backward');
      if (practiceBackwardBtn) {
        practiceBackwardBtn.addEventListener('click', async () => {
          if (!this.verses.length) {
            await this.loadQuran();
            this.verses = this.buildVerses(this.page);
          }
          this.startBackwardTest();
        });
      }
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
          this.stopAudio();
          this.cleanupRecording();
          if (target === 'backward') {
            this.startBackwardTest();
          } else if (target === 'drill') {
            this.startDrill();
          } else {
            this.stage = target;
            this.paint();
          }
        });
      });

      // Stage 1: Ayah bank tap
      document.querySelectorAll('.tikrar-bank-item[data-ayah-key]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.onAyahCardTapped(btn.dataset.ayahKey, btn);
        });
      });

      const undoBtn = document.getElementById('btn-undo-order');
      if (undoBtn) undoBtn.addEventListener('click', () => this.undoLastPlaced());

      const resetBtn = document.getElementById('btn-reset-order');
      if (resetBtn) resetBtn.addEventListener('click', () => this.resetOrdering(true));

      // Transition to Stage 2: Backwards Test
      const proceedBackwardBtn = document.getElementById('btn-proceed-backward');
      if (proceedBackwardBtn) {
        proceedBackwardBtn.addEventListener('click', () => this.startBackwardTest());
      }
      const startBackwardNowBtn = document.getElementById('btn-start-backward-now');
      if (startBackwardNowBtn) {
        startBackwardNowBtn.addEventListener('click', () => this.startBackwardTest());
      }

      // Stage 2: Backwards Test Events
      document.querySelectorAll('.tikrar-backward-opt[data-ayah-key]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.onBackwardOptionTap(btn.dataset.ayahKey, btn);
        });
      });

      const revealBackwardBtn = document.getElementById('btn-reveal-backward');
      if (revealBackwardBtn) {
        revealBackwardBtn.addEventListener('click', () => this.revealBackwardStep());
      }

      const skipToDrillBtn = document.getElementById('btn-skip-to-drill');
      if (skipToDrillBtn) {
        skipToDrillBtn.addEventListener('click', () => this.startDrill());
      }

      const retryBackwardBtn = document.getElementById('btn-retry-backward');
      if (retryBackwardBtn) {
        retryBackwardBtn.addEventListener('click', () => this.startBackwardTest());
      }

      const playBackwardChainBtn = document.getElementById('btn-play-backward-chain');
      if (playBackwardChainBtn) {
        playBackwardChainBtn.addEventListener('click', () => {
          if (this.playing) {
            this.stopAudio();
            playBackwardChainBtn.innerHTML = '🔊 ' + escHtml(isEnglish() ? 'Listen Backwards' : 'استماع للسلسلة عكسياً');
            return;
          }
          playBackwardChainBtn.innerHTML = '⏹️ ' + escHtml(t('page_stop_audio', {}, 'إيقاف'));
          this.playQariRange(this.backwardChain);
        });
      }

      // Transition to Stage 3: Drill
      const proceedDrillBtn = document.getElementById('btn-proceed-drill');
      if (proceedDrillBtn) {
        proceedDrillBtn.addEventListener('click', () => {
          this.startDrill();
        });
      }

      // Stage 2: Drill option taps
      document.querySelectorAll('.tikrar-drill-opt').forEach((btn) => {
        btn.addEventListener('click', () => {
          const q = this.drillQuestions[this.drillIndex];
          if (!q) return;
          const optIdx = Number(btn.dataset.optIndex);
          const opt = q.options[optIdx];
          this.onDrillAnswer(opt, btn);
        });
      });

      const retryDrillBtn = document.getElementById('btn-retry-drill');
      if (retryDrillBtn) {
        retryDrillBtn.addEventListener('click', () => {
          this.startDrill();
        });
      }

      // Transition to Stage 3: Voice Recitation
      const proceedReciteBtn = document.getElementById('btn-proceed-recite');
      if (proceedReciteBtn) {
        proceedReciteBtn.addEventListener('click', () => {
          this.stage = 'reciting';
          this.paint();
        });
      }

      // Stage 3: Voice recording buttons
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

      // Stage 4: Playback & Audit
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
        directCompleteBtn.addEventListener('click', () => {
          const ok = window.confirm(t('tikrar_direct_complete_confirm', {}, 'هل تريد إتمام تثبيت صفحة الأمس مباشرة؟'));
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
