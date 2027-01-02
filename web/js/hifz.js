'use strict';

/* ==========================================================================
   Rafeequl Hifz — HIFZ_JADID New Memorization Flow (Consolidation Style)

   Flow:
     1. Verse 1: User reads and memorizes without a counter loop.
        When done, records recitation from memory. Immediately upon stopping,
        verse 1 pops up in the Mushaf and recorded recitation plays back.
     2. Verse 2+: User memorizes the new verse, then records cumulatively:
        from the last verse of the previous page all the way to the newly
        memorized verse while looking at the Mushaf text upon completion.
     3. Repeat until the end of the page is reached.
     4. Final pass: User records the complete page, reviews it, and marks
        the page as completed.

   Visuals & UX:
     90% resemblance with the consolidation system (hero card, progress ring,
     recorder box, audio playback, Mushaf text cards, review notice, etc.).
   ========================================================================== */

(function () {
  const HIFZ_STATE_VERSION = 3;
  const HIFZ_LOCAL_PREFIX = 'rh_hifz_verse_v3_';
  const HIFZ_LEGACY_V2_PREFIX = 'rh_hifz_verse_v2_';
  const HIFZ_LEGACY_V1_PREFIX = 'rh_hifz_verse_v1_';
  const HIFZ_TEXT_HIDDEN_KEY = 'rh_hifz_text_hidden';
  const ATTN_QUIZ_TOTAL_ROUNDS = 10;
  const AUDIO_BASE = 'https://everyayah.com/data/Alafasy_128kbps/';

  function hifzT(key, params, fallback) {
    try {
      if (window.I18N && typeof I18N.t === 'function') {
        const val = I18N.t(key, params || {});
        if (val != null && val !== key) return val;
      }
    } catch (e) {}
    return fallback;
  }

  function hifzEsc(value) {
    if (typeof esc === 'function') return esc(value);
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function hifzIsEnglish() {
    return !!(window.I18N && I18N.lang === 'en');
  }

  function hifzFormatNum(num) {
    if (hifzIsEnglish()) return String(num);
    return String(num).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
  }

  function hifzSurahName(id) {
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

  function hifzNewState(page, total) {
    return {
      v: HIFZ_STATE_VERSION,
      page,
      verses: Array(total).fill(0),
      final_pass: 0,
      current: 0,
      substage: 'memorize', // 'memorize' | 'recording' | 'review' | 'attention_quiz' | 'attention_ladder' | 'final_recording' | 'final_review' | 'attention_bridge' | 'final_tafsir' | 'complete'
      complete: false,
      lessons: '',
      attn_reps: 0,
      attn_quiz_rounds: 0,
      attn_bridge_done: false,
      // Backward-compatible fields:
      reps: Array(total).fill(0),
      links: Array(total).fill(0),
      page_pass: 0,
    };
  }

  function hifzScore(state) {
    if (!state) return -1;
    let score = 0;
    if (Array.isArray(state.verses)) {
      state.verses.forEach((v) => { score += (Number(v) >= 1 ? 20 : 0); });
    } else if (Array.isArray(state.reps)) {
      state.reps.forEach((v) => { score += Math.min(20, Number(v) || 0); });
    }
    score += (Number(state.final_pass || state.page_pass) >= 1 ? 100 : 0);
    score += Math.max(0, Math.min(5, Number(state.attn_reps) || 0)) * 60;
    score += Math.max(0, Math.min(ATTN_QUIZ_TOTAL_ROUNDS, Number(state.attn_quiz_rounds) || 0)) * 20;
    if (state.attn_bridge_done) score += 120;
    if (state.substage === 'final_tafsir' || state.substage === 'attention_bridge') score += 250;
    if (state.lessons && String(state.lessons).trim()) score += Math.min(200, String(state.lessons).trim().length);
    if (state.complete) score += 1000;
    return score;
  }

  function hifzNormalizeState(raw, page, total, isAttention = false) {
    if (!raw || typeof raw !== 'object') return null;
    const version = Number(raw.v) || 0;
    if (Number(raw.page) !== Number(page)) return null;

    // Version 3
    if (version === HIFZ_STATE_VERSION && Array.isArray(raw.verses)) {
      let rawVerses = raw.verses;
      if (Number(page) === 48 && rawVerses.length === 1 && total > 1) {
        if (raw.complete) {
          rawVerses = new Array(total).fill(1);
        } else {
          return null;
        }
      }
      if (rawVerses.length !== total) return null;
      const verses = rawVerses.map((v) => (Number(v) >= 1 ? 1 : 0));
      const finalPass = Number(raw.final_pass || raw.page_pass) >= 1 ? 1 : 0;
      const allVersesDone = verses.length > 0 && verses.every((v) => v === 1);
      const attnReps = Math.max(0, Math.min(5, Number(raw.attn_reps) || 0));
      const attnBridgeDone = !!raw.attn_bridge_done;
      const attnQuizRounds = Math.max(0, Math.min(ATTN_QUIZ_TOTAL_ROUNDS, Number(raw.attn_quiz_rounds) || 0));
      const hasHybridFields = raw.attn_reps !== undefined || raw.attn_bridge_done !== undefined;
      const isComplete = isAttention && hasHybridFields
        ? (!!raw.complete && allVersesDone && attnReps >= 5)
        : (!!raw.complete && allVersesDone && finalPass >= 1);
      const validSubstages = [
        'memorize', 'recording', 'review',
        'attention_quiz', 'attention_ladder', 'final_recording', 'final_review',
        'attention_bridge', 'final_tafsir', 'complete',
      ];
      let substage = validSubstages.includes(raw.substage) ? raw.substage : 'memorize';
      if (isComplete) {
        substage = 'complete';
      } else if (isAttention) {
        // Quiz first (10 rounds), then 5-run off-head consolidation ladder.
        if (attnQuizRounds < ATTN_QUIZ_TOTAL_ROUNDS) {
          substage = 'attention_quiz';
        } else if (attnReps >= 3) {
          substage = 'final_recording';
        } else {
          substage = 'attention_ladder';
        }
      } else if (allVersesDone && finalPass >= 1 && substage === 'final_review') {
        substage = 'final_tafsir';
      }

      return {
        v: HIFZ_STATE_VERSION,
        page,
        verses,
        final_pass: finalPass,
        current: Math.max(0, Math.min(total - 1, Number(raw.current) || 0)),
        substage,
        complete: isComplete,
        lessons: typeof raw.lessons === 'string' ? raw.lessons.slice(0, 4000) : '',
        attn_reps: attnReps,
        attn_quiz_rounds: attnQuizRounds,
        attn_bridge_done: attnBridgeDone,
        reps: verses.map((v) => (v ? 20 : 0)),
        links: verses.map((v, i) => (i > 0 && v ? 20 : 0)),
        page_pass: finalPass,
      };
    }

    // Version 2 upgrade
    if (version === 2 && Array.isArray(raw.reps)) {
      if (raw.reps.length !== total) return null;
      const verses = raw.reps.map((r) => (Number(r) >= 20 ? 1 : 0));
      const finalPass = Number(raw.page_pass) >= 1 ? 1 : 0;
      const allVersesDone = verses.length > 0 && verses.every((v) => v === 1);
      const isComplete = !!raw.complete && allVersesDone && finalPass >= 1;
      return {
        v: HIFZ_STATE_VERSION,
        page,
        verses,
        final_pass: finalPass,
        current: Math.max(0, Math.min(total - 1, Number(raw.current) || 0)),
        substage: isComplete ? 'complete' : (allVersesDone ? 'final_recording' : 'memorize'),
        complete: isComplete,
        reps: verses.map((v) => (v ? 20 : 0)),
        links: verses.map((v, i) => (i > 0 && v ? 20 : 0)),
        page_pass: finalPass,
      };
    }

    return null;
  }

  /* ---------------------------------------------------------------------
   * HifzPage Controller
   * ------------------------------------------------------------------ */

  const HifzPage = {
    task: null,
    page: 0,
    verses: [],
    prevVerse: null,
    quran: null,
    tafsir: null,
    tafsirPage: 0,
    tafsirLoadedPage: 0,
    state: null,
    loading: false,
    version: 0,
    textHidden: false,
    prevHintOpen: false,
    dirty: false,
    saving: false,
    saveQueued: false,
    saveTimer: null,
    syncState: 'synced',
    serverReady: true,
    globalBound: false,

    // Voice recording & playback state (unified V2 Studio engine)
    recording: false,
    recordingPaused: false,
    recordingPending: false,
    recordingStopping: false,
    stopWatchdogTimer: null,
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
    MAX_RECORDING_SECONDS: 135,
    autoStoppedAtLimit: false,
    recordingLimitTimerId: null,

    // Qari audio playback
    audio: null,
    playingIndex: -1,
    playing: false,

    isSpecialAttention: false,
    containerId: 'task-content',
    onCompleteCallback: null,

    // "ما الآية التي بعدها؟" oral recitation quiz state (Special Attention only)
    quizSteps: [],
    quizIndex: 0,
    quizRoundsCompleted: 0,
    quizPhase: 'ready', // 'ready' | 'recording' | 'review'
    quizChain: [],
    quizTimerId: null,
    quizDeadline: 0,
    quizRecordingPending: false,
    quizRecording: false,
    quizRecordingStopping: false,
    quizAutoRecordAttempted: false,
    quizPreReciting: false,
    quizPrevAnchorRecited: false,
    quizTimedOut: false,
    quizRecordedUrl: null,
    quizMediaRecorder: null,
    quizMediaStream: null,
    quizRecordingChunks: [],
    quizRecordingSession: 0,
    quizWaveCtrl: null,
    quizStopWatchdogTimer: null,

    getContainer() {
      return document.getElementById(this.containerId || 'task-content');
    },

    render(task, options = {}) {
      if (options) {
        if (options.containerId) this.containerId = options.containerId;
        if (options.isSpecialAttention !== undefined) this.isSpecialAttention = !!options.isSpecialAttention;
        if (options.onComplete) this.onCompleteCallback = options.onComplete;
      }

      const container = this.getContainer();
      if (!container || !task) return;

      const changed = !this.task
        || Number(this.task.id) !== Number(task.id)
        || Number(this.page) !== Number(task.start_page);

      this.task = task;
      this.page = Number(task.start_page) || 0;

      if (!this.globalBound) {
        const flush = () => this.flushOnHide();
        window.addEventListener('pagehide', flush);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'hidden') flush();
        });
        this.globalBound = true;
      }

      if (task.is_completed) {
        this.clearLocal();
        this.state = null;
        this.verses = this.buildVerses(this.page);
        this.paintCompleted(true);
        return;
      }

      if (!changed && this.state && this.verses.length) {
        this.verses = this.buildVerses(this.page);
        this.prevVerse = this.getPreviousPageLastVerse(this.page);
        this.paint();
        return;
      }

      this.mount();
    },

    async mount() {
      const container = this.getContainer();
      if (!container || !this.task) return;

      const version = ++this.version;
      this.loading = true;
      container.innerHTML = `
        <div class="consolidation-loading">
          <div class="consolidation-spinner" aria-hidden="true"></div>
          <p>${hifzEsc(hifzT('hifz_loading', {}, 'جاري تجهيز صفحة الحفظ الجديد…'))}</p>
        </div>`;

      try {
        await Promise.all([
          this.loadQuran(),
          this.loadTafsir(this.page),
        ]);
        if (version !== this.version) return;

        this.verses = this.buildVerses(this.page);
        if (!this.verses.length) {
          throw new Error(hifzT('hifz_error_no_verses', {}, 'لم يتم العثور على آيات لهذه الصفحة.'));
        }

        this.prevVerse = this.getPreviousPageLastVerse(this.page);
        this.nextVerse = this.getNextPageFirstVerse(this.page);
        this.prevHintOpen = false;
        this.ladderPeekOpen = false;
        this.restoreState();
        this.loading = false;
        this.paint();
        if (this.dirty && this.serverReady) {
          this.scheduleSave(500);
        }
      } catch (error) {
        if (version !== this.version) return;
        this.loading = false;
        this.paintError(error);
      }
    },

    buildVerses(page) {
      const sections = (typeof getPageVerseSections === 'function') ? getPageVerseSections(page) : [];
      const verses = [];
      sections.forEach((section) => {
        for (let ayah = Number(section.fromAyah); ayah <= Number(section.toAyah); ayah++) {
          const surah = Number(section.surahId);
          const text = this.getVerseText(surah, ayah);
          const sName = hifzSurahName(surah);
          if (typeof expandAyahSegments === 'function') {
            verses.push(...expandAyahSegments(surah, ayah, text, page, sName, { isPrevPage: false }));
          } else {
            verses.push({
              page,
              surah,
              ayah,
              surahName: sName,
              text,
              key: `${surah}:${ayah}`,
              isPrevPage: false,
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
      const sName = hifzSurahName(surah);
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

    getNextPageFirstVerse(page) {
      if (!page || page >= 604) return null;
      const nextPage = page + 1;
      const sections = (typeof getPageVerseSections === 'function') ? getPageVerseSections(nextPage) : [];
      if (!sections || !sections.length) return null;
      const firstSection = sections[0];
      const surah = Number(firstSection.surahId);
      const ayah = Number(firstSection.fromAyah);
      const text = this.getVerseText(surah, ayah);
      const sName = hifzSurahName(surah);
      if (typeof expandAyahSegments === 'function') {
        const segs = expandAyahSegments(surah, ayah, text, nextPage, sName, { isNextPage: true });
        return segs[0] || null;
      }
      return {
        page: nextPage,
        surah,
        ayah,
        surahName: sName,
        text,
        key: `${surah}:${ayah}`,
        isNextPage: true,
      };
    },

    async loadQuran() {
      if (this.quran) return this.quran;
      if (window.PageNotes && typeof PageNotes.loadQuran === 'function') {
        const quran = await PageNotes.loadQuran();
        if (quran) {
          this.quran = quran;
          return quran;
        }
      }
      const response = await fetch('data/quran-uthmani.json', { credentials: 'same-origin' });
      if (!response.ok) {
        throw new Error(hifzT('hifz_load_error', {}, 'تعذر تحميل نص الآيات.'));
      }
      this.quran = await response.json();
      return this.quran;
    },

    async loadTafsir(page) {
      if (!page || page < 1) return {};
      if (this.tafsir && this.tafsirPage === page && Object.keys(this.tafsir).length > 0) {
        return this.tafsir;
      }
      try {
        let data = null;
        if (window.API && typeof API.call === 'function') {
          try {
            data = await API.call('tasks/get_tafsir.php?page=' + page);
          } catch (err) {
            const res = await fetch('../api/tasks/get_tafsir.php?page=' + page, { credentials: 'same-origin' });
            if (res.ok) data = await res.json();
          }
        } else {
          const res = await fetch('../api/tasks/get_tafsir.php?page=' + page, { credentials: 'same-origin' });
          if (res.ok) data = await res.json();
        }

        if (data && data.verses) {
          this.tafsir = data.verses;
          this.tafsirPage = page;
          this.tafsirLoadedPage = page;
          return this.tafsir;
        }
      } catch (e) {
        console.warn('Failed to load tafsir:', e);
      }
      this.tafsir = this.tafsir || {};
      this.tafsirPage = page;
      this.tafsirLoadedPage = page;
      return this.tafsir;
    },

    getVerseText(surah, ayah) {
      if (!this.quran) return '';
      const s = this.quran[String(surah)];
      return (s && s[ayah - 1]) || '';
    },

    localKey() {
      if (this.isSpecialAttention) {
        return 'rh_attention_page_' + this.page;
      }
      const id = this.task && this.task.id ? String(this.task.id) : ('page-' + this.page);
      return HIFZ_LOCAL_PREFIX + id;
    },

    readLocal() {
      try {
        const raw = localStorage.getItem(this.localKey());
        return raw ? JSON.parse(raw) : null;
      } catch (error) {
        return null;
      }
    },

    writeLocal() {
      if (!this.state) return;
      try {
        localStorage.setItem(this.localKey(), JSON.stringify(this.state));
      } catch (error) {}
    },

    clearLocal() {
      try {
        localStorage.removeItem(this.localKey());
        const id = this.task && this.task.id ? String(this.task.id) : ('page-' + this.page);
        localStorage.removeItem(HIFZ_LEGACY_V2_PREFIX + id);
        localStorage.removeItem(HIFZ_LEGACY_V1_PREFIX + id);
      } catch (error) {}
    },

    readTextHidden() {
      try {
        return localStorage.getItem(HIFZ_TEXT_HIDDEN_KEY) === '1';
      } catch (error) {
        return false;
      }
    },

    restoreState() {
      const total = this.verses.length;
      const serverState = hifzNormalizeState(this.task && this.task.hifz_progress, this.page, total, this.isSpecialAttention);
      const localState = hifzNormalizeState(this.readLocal(), this.page, total, this.isSpecialAttention);

      if (hifzScore(localState) > hifzScore(serverState)) {
        this.state = localState;
        this.dirty = true;
        this.syncState = 'pending';
      } else if (serverState) {
        this.state = serverState;
        this.dirty = false;
        this.syncState = 'synced';
      } else {
        this.state = hifzNewState(this.page, total);
        this.dirty = false;
        this.syncState = this.serverReady ? 'synced' : 'local';
      }

      if (this.isSpecialAttention) {
        // Quiz first (10 rounds, shown as 10 circles), then the 5-run ladder.
        this.state.verses = new Array(total).fill(1);
        if (!this.state.complete) {
          // A page with no "what comes next?" pairs skips the quiz.
          if (total < 1 || (!this.prevVerse && total < 2)) this.state.attn_quiz_rounds = ATTN_QUIZ_TOTAL_ROUNDS;
          const quizRounds = Math.max(0, Math.min(ATTN_QUIZ_TOTAL_ROUNDS, Number(this.state.attn_quiz_rounds) || 0));
          const reps = Math.max(0, Math.min(5, Number(this.state.attn_reps) || 0));
          // Restore the live circle count so a reload does not wipe the 10 circles.
          this.quizRoundsCompleted = quizRounds;
          if (quizRounds < ATTN_QUIZ_TOTAL_ROUNDS) {
            this.state.substage = 'attention_quiz';
          } else {
            this.state.substage = reps >= 3 ? 'final_recording' : 'attention_ladder';
          }
        }
      }

      this.textHidden = this.readTextHidden();
      this.writeLocal();
    },

    syncLabel() {
      switch (this.syncState) {
        case 'pending': return hifzT('hifz_sync_pending', {}, 'جارٍ حفظ التقدم…');
        case 'error': return hifzT('hifz_save_error', {}, 'التقدم محفوظ على هذا الجهاز.');
        case 'local': return hifzT('hifz_local_only', {}, 'التقدم محفوظ على هذا الجهاز.');
        case 'synced': return hifzT('hifz_synced', {}, 'تم حفظ التقدم ✓');
        default: return '';
      }
    },

    updateSyncDom() {
      const el = document.getElementById('hifz-sync-status');
      if (el) {
        el.textContent = this.syncLabel();
        el.dataset.state = this.syncState;
      }
    },

    scheduleSave(delay = 1000) {
      this.dirty = true;
      this.syncState = this.serverReady && this.task && this.task.id ? 'pending' : 'local';
      this.updateSyncDom();
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        this.saveNow(true);
      }, delay);
    },

    persistNow() {
      clearTimeout(this.saveTimer);
      this.dirty = true;
      this.syncState = this.serverReady && this.task && this.task.id ? 'pending' : 'local';
      this.writeLocal();
      this.updateSyncDom();
      this.saveNow(true);
    },

    async saveNow(silent = true) {
      if (!this.state || !this.task) return;

      if (this.isSpecialAttention) {
        if (this.saving) {
          this.saveQueued = true;
          return;
        }
        this.saving = true;
        this.saveQueued = false;
        try {
          const response = await API.call('tasks/update_attention_progress.php', {
            method: 'POST',
            body: {
              page_number: this.page,
              hifz_progress: this.state,
            },
            redirectOn401: true,
          });
          if (response && response.progress) {
            this.task.hifz_progress = response.progress;
          }
          this.dirty = false;
          this.syncState = 'synced';
          if (response && response.is_completed) {
            this.clearLocal();
          }
        } catch (error) {
          this.dirty = true;
          this.syncState = 'error';
          if (!silent) {
            showToast(hifzT('hifz_save_error', {}, 'تعذر حفظ التقدم.'), true);
          }
        } finally {
          this.saving = false;
          this.updateSyncDom();
          if (this.saveQueued) {
            this.saveQueued = false;
            this.scheduleSave(350);
          }
        }
        return;
      }

      if (!this.task.id || !this.serverReady) {
        this.syncState = 'local';
        this.updateSyncDom();
        return;
      }
      if (this.saving) {
        this.saveQueued = true;
        return;
      }

      this.saving = true;
      this.saveQueued = false;
      try {
        const response = await API.call('tasks/update_hifz_progress.php', {
          method: 'POST',
          body: {
            task_id: this.task.id,
            page: this.page,
            progress: this.state,
          },
          redirectOn401: true,
        });
        if (response && response.progress) {
          this.task.hifz_progress = response.progress;
        }
        this.dirty = false;
        this.syncState = 'synced';
      } catch (error) {
        if (error && error.status === 503 && error.data && error.data.migration_required) {
          this.serverReady = false;
          this.dirty = false;
          this.syncState = 'local';
        } else if (error && error.status === 409) {
          this.dirty = false;
          this.syncState = 'synced';
        } else {
          this.dirty = true;
          this.syncState = 'error';
          if (!silent) {
            showToast(hifzT('hifz_save_error', {}, 'تعذر حفظ التقدم.'), true);
          }
        }
      } finally {
        this.saving = false;
        this.updateSyncDom();
        if (this.saveQueued) {
          this.saveQueued = false;
          this.scheduleSave(350);
        }
      }
    },

    flushOnHide() {
      if (!this.dirty || !this.state || !this.task) return;
      if (this.isSpecialAttention) {
        clearTimeout(this.saveTimer);
        const saBody = JSON.stringify({
          page_number: this.page,
          hifz_progress: this.state,
        });
        let saSent = false;
        try {
          if (navigator.sendBeacon) {
            saSent = navigator.sendBeacon(
              '../api/tasks/update_attention_progress.php',
              new Blob([saBody], { type: 'application/json' })
            );
          }
        } catch (error) {
          saSent = false;
        }
        if (!saSent) {
          try {
            fetch('../api/tasks/update_attention_progress.php', {
              method: 'POST',
              credentials: 'same-origin',
              keepalive: true,
              headers: {
                'Accept': 'application/json',
                'Content-Type': 'application/json',
              },
              body: saBody,
            }).catch(() => {});
          } catch (error) {}
        }
        this.dirty = false;
        return;
      }
      if (!this.task.id || !this.serverReady) return;
      clearTimeout(this.saveTimer);
      const body = JSON.stringify({
        task_id: this.task.id,
        page: this.page,
        progress: this.state,
      });
      let sent = false;
      try {
        if (navigator.sendBeacon) {
          sent = navigator.sendBeacon(
            '../api/tasks/update_hifz_progress.php',
            new Blob([body], { type: 'application/json' })
          );
        }
      } catch (error) {
        sent = false;
      }
      if (!sent) {
        try {
          fetch('../api/tasks/update_hifz_progress.php', {
            method: 'POST',
            credentials: 'same-origin',
            keepalive: true,
            headers: {
              'Accept': 'application/json',
              'Content-Type': 'application/json',
            },
            body,
          }).catch(() => {});
        } catch (error) {}
      }
      this.dirty = false;
    },

    /* ---------------------------------------------------------------------
     * Voice Recording Engine (Consolidation Mirror)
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
      for (const t of candidates) {
        if (MediaRecorder.isTypeSupported(t)) return t;
      }
      return '';
    },

    cleanupRecording() {
      this.recordingSession += 1;
      this.clearLimitTimer();
      this.stopWaveformVisualizer();
      if (this.stopWatchdogTimer) {
        clearTimeout(this.stopWatchdogTimer);
        this.stopWatchdogTimer = null;
      }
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
      this.recordingStopping = false;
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
      const isEn = hifzIsEnglish();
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
          if (this.isSpecialAttention) this.scheduleLimitTimer();
          showToast(isEn ? 'Recording resumed ▶️' : 'تمت متابعة التسجيل في نفس المحاولة ▶️', false);
        } else {
          if (this.mediaRecorder.state === 'recording') this.mediaRecorder.pause();
          this.pauseStartedAt = Date.now();
          this.recordingPaused = true;
          this.clearLimitTimer();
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

    /* ------------------------------------------------------------------ */
    /*  "ما الآية التي بعدها؟" Oral Quiz Engine (Special Attention, 10 rounds) */
    /* ------------------------------------------------------------------ */

    QUIZ_TOTAL_ROUNDS: ATTN_QUIZ_TOTAL_ROUNDS,
    QUIZ_TIME_LIMIT_MS: 60000,

    clearQuizTimers() {
      if (this.quizTimerId) { clearInterval(this.quizTimerId); this.quizTimerId = null; }
    },

    cleanupQuizRecording() {
      this.quizRecordingSession += 1;
      this.clearQuizTimers();
      if (this.quizWaveCtrl && typeof this.quizWaveCtrl.stop === 'function') {
        this.quizWaveCtrl.stop();
      }
      this.quizWaveCtrl = null;
      if (this.quizStopWatchdogTimer) {
        clearTimeout(this.quizStopWatchdogTimer);
        this.quizStopWatchdogTimer = null;
      }
      const recorder = this.quizMediaRecorder;
      this.quizMediaRecorder = null;
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        if (recorder.state !== 'inactive') {
          try { recorder.stop(); } catch (e) {}
        }
      }
      if (this.quizMediaStream) {
        this.quizMediaStream.getTracks().forEach((track) => track.stop());
        this.quizMediaStream = null;
      }
      if (this.quizRecordedUrl) {
        URL.revokeObjectURL(this.quizRecordedUrl);
        this.quizRecordedUrl = null;
      }
      this.quizRecordingPending = false;
      this.quizRecording = false;
      this.quizRecordingStopping = false;
      this.quizPreReciting = false;
      this.quizRecordingChunks = [];
    },

    buildQuizSteps() {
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

    startQuizRound(resetRounds = false) {
      this.cleanupQuizRecording();
      this.stopAudio();
      if (resetRounds) this.quizRoundsCompleted = 0;
      this.quizSteps = this.buildQuizSteps();
      this.quizIndex = 0;
      this.quizPhase = 'ready';
      this.quizAutoRecordAttempted = false;
      this.quizPreReciting = false;
      this.quizPrevAnchorRecited = false;
      this.quizTimedOut = false;
      this.quizChain = this.quizSteps.length ? [this.quizSteps[0].anchor] : [];
      this.paint();
    },

    startQuizTimer() {
      this.clearQuizTimers();
      this.quizDeadline = Date.now() + this.QUIZ_TIME_LIMIT_MS;
      const tick = () => {
        const pill = document.getElementById('attn-quiz-timer-pill');
        const numEl = document.getElementById('attn-quiz-timer-num');
        const barEl = document.getElementById('attn-quiz-timer-bar');
        if (!pill || !numEl || !barEl) { this.clearQuizTimers(); return; }
        const remMs = Math.max(0, this.quizDeadline - Date.now());
        const remSec = Math.ceil(remMs / 1000);
        const pct = Math.max(0, Math.min(100, (remMs / this.QUIZ_TIME_LIMIT_MS) * 100));
        numEl.textContent = hifzIsEnglish() ? `${remSec}s` : `${hifzFormatNum(remSec)} ث`;
        barEl.style.width = `${pct.toFixed(1)}%`;
        pill.classList.toggle('is-warn', remSec <= 10 && remSec > 5);
        pill.classList.toggle('is-danger', remSec <= 5);
        barEl.classList.toggle('is-warn', remSec <= 10 && remSec > 5);
        barEl.classList.toggle('is-danger', remSec <= 5);
        if (remMs <= 0 && this.quizRecording) {
          this.stopQuizRecording(true);
        }
      };
      tick();
      this.quizTimerId = setInterval(tick, 100);
    },

    playQuizPrevAnchorThenRecord(anchor) {
      if (!anchor || !this.quizPreReciting) return;
      const audio = this.ensureAudio();
      const session = this.quizRecordingSession;
      this.playing = true;

      const proceedToRecord = () => {
        if (session !== this.quizRecordingSession || !this.quizPreReciting) return;
        this.quizPreReciting = false;
        this.playing = false;
        audio.onended = null;
        audio.onerror = null;
        this.quizAutoRecordAttempted = true;
        if (this.state && this.state.substage === 'attention_quiz' && this.quizPhase === 'ready') {
          this.startQuizRecording();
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

    skipQuizPreRecite() {
      if (!this.quizPreReciting) return;
      this.quizPreReciting = false;
      this.stopAudio();
      this.quizAutoRecordAttempted = true;
      this.startQuizRecording();
    },

    async startQuizRecording() {
      if (this.quizRecording || this.quizRecordingPending || this.quizPhase !== 'ready') return;
      if (!this.isRecordingSupported()) {
        showToast(hifzT('page_mic_unsupported', {}, 'التسجيل الصوتي غير مدعوم في هذا المتصفح.'), true);
        return;
      }
      this.stopAudio();
      this.cleanupQuizRecording();
      this.quizTimedOut = false;

      const session = this.quizRecordingSession;
      this.quizRecordingPending = true;
      this.paint();

      let stream;
      try {
        stream = await this.requestMic();
      } catch (err) {
        if (session === this.quizRecordingSession) {
          this.quizRecordingPending = false;
          showToast(hifzT('page_mic_permission_denied', {}, 'تعذر الوصول إلى الميكروفون. يرجى السماح بالإذن لبدء التسميع.'), true);
          this.paint();
        }
        return;
      }

      this.quizRecordingPending = false;
      if (session !== this.quizRecordingSession) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      this.quizMediaStream = stream;
      const chunks = this.quizRecordingChunks = [];
      const mimeType = this.getBestMimeType();
      let recorder;
      try {
        recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
      } catch (e) {
        try {
          recorder = new MediaRecorder(stream);
        } catch (err) {
          stream.getTracks().forEach((track) => track.stop());
          this.quizMediaStream = null;
          showToast(hifzT('page_recording_failed', {}, 'تعذر بدء التسجيل. يمكنك إعادة المحاولة.'), true);
          this.paint();
          return;
        }
      }
      this.quizMediaRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (session !== this.quizRecordingSession) return;
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onerror = () => {
        if (session !== this.quizRecordingSession) return;
        this.cleanupQuizRecording();
        this.quizPhase = 'ready';
        showToast(hifzT('page_recording_failed', {}, 'حدث خطأ أثناء التسجيل.'), true);
        this.paint();
      };

      let finished = false;
      const finalizeQuizRecording = (blob) => {
        if (finished || session !== this.quizRecordingSession) return;
        finished = true;
        if (this.quizStopWatchdogTimer) {
          clearTimeout(this.quizStopWatchdogTimer);
          this.quizStopWatchdogTimer = null;
        }
        stream.getTracks().forEach((track) => track.stop());
        if (this.quizMediaStream === stream) this.quizMediaStream = null;
        if (this.quizMediaRecorder === recorder) this.quizMediaRecorder = null;
        if (this.quizWaveCtrl && typeof this.quizWaveCtrl.stop === 'function') {
          this.quizWaveCtrl.stop();
        }
        this.quizWaveCtrl = null;

        if (blob && blob.size > 0) {
          this.quizRecordedUrl = URL.createObjectURL(blob);
        }
        this.quizRecording = false;
        this.quizRecordingStopping = false;
        this.quizPhase = 'review';
        this.paint();

        const player = document.getElementById('quiz-recorded-audio');
        if (this.quizRecordedUrl && player) {
          player.src = this.quizRecordedUrl;
          player.playbackRate = this.playbackRate || 1;
          try {
            const p = player.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch (e) {}
        }
      };

      recorder.onstop = () => {
        if (session !== this.quizRecordingSession) {
          stream.getTracks().forEach((track) => track.stop());
          if (this.quizMediaStream === stream) this.quizMediaStream = null;
          return;
        }
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: finalMime });
        finalizeQuizRecording(blob);
      };

      this.quizRecording = true;
      this.quizPhase = 'recording';
      try {
        recorder.start(250);
      } catch (e) {
        stream.getTracks().forEach((track) => track.stop());
        this.quizMediaStream = null;
        this.quizMediaRecorder = null;
        this.quizRecording = false;
        this.quizPhase = 'ready';
        showToast(hifzT('page_recording_failed', {}, 'تعذر بدء التسجيل.'), true);
        this.paint();
        return;
      }

      this.paint();
      if (window.StudioRecorderUI && typeof StudioRecorderUI.startWaveform === 'function') {
        this.quizWaveCtrl = StudioRecorderUI.startWaveform(
          'quiz-recording-wave',
          stream,
          () => false,
          () => this.quizRecording
        );
      }
      this.startQuizTimer();
    },

    stopQuizRecording(isTimeout = false) {
      if (this.quizRecordingStopping || !this.quizRecording) return;
      this.quizTimedOut = !!isTimeout;
      this.quizRecordingStopping = true;
      this.clearQuizTimers();
      if (this.quizWaveCtrl && typeof this.quizWaveCtrl.stop === 'function') {
        this.quizWaveCtrl.stop();
      }
      this.quizWaveCtrl = null;
      const stopBtn = document.getElementById('btn-quiz-stop-record');
      if (stopBtn) {
        stopBtn.disabled = true;
        stopBtn.textContent = '⏳ ' + hifzT('page_recording_finishing', {}, 'جارٍ تجهيز التسجيل…');
      }
      this.quizRecording = false;
      const recorder = this.quizMediaRecorder;
      const stopSession = this.quizRecordingSession;
      if (recorder && recorder.state !== 'inactive') {
        if (this.quizStopWatchdogTimer) clearTimeout(this.quizStopWatchdogTimer);
        this.quizStopWatchdogTimer = setTimeout(() => {
          if (stopSession === this.quizRecordingSession && this.quizRecordingStopping) {
            try {
              if (typeof recorder.onstop === 'function') recorder.onstop();
            } catch (err) {
              this.quizRecordingStopping = false;
              this.quizPhase = 'review';
              this.paint();
            }
          }
        }, 1200);
        try {
          recorder.stop();
        } catch (e) {
          try { recorder.onstop(); } catch (err) {
            this.quizRecordingStopping = false;
            this.quizPhase = 'review';
            this.paint();
          }
        }
        return;
      }
      if (this.quizMediaStream) {
        this.quizMediaStream.getTracks().forEach((track) => track.stop());
        this.quizMediaStream = null;
      }
      this.quizRecordingStopping = false;
      this.quizPhase = 'review';
      this.paint();
    },

    onQuizConfirmCorrect() {
      const step = this.quizSteps[this.quizIndex];
      if (!step || this.quizPhase !== 'review') return;
      this.stopAudio();
      this.cleanupQuizRecording();
      this.quizChain.push(step.expected);
      if (window.AudioEngine && typeof AudioEngine.playSuccess === 'function') AudioEngine.playSuccess();

      const isEn = hifzIsEnglish();
      this.quizIndex += 1;
      this.quizPhase = 'ready';
      this.quizAutoRecordAttempted = false;
      this.quizPreReciting = false;
      this.quizTimedOut = false;

      if (this.quizIndex >= this.quizSteps.length) {
        this.quizRoundsCompleted += 1;
        this.state.attn_quiz_rounds = Math.min(this.QUIZ_TOTAL_ROUNDS, this.quizRoundsCompleted);
        if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') AudioEngine.playCelebration();
        if (this.quizRoundsCompleted >= this.QUIZ_TOTAL_ROUNDS) {
          this.state.attn_quiz_rounds = this.QUIZ_TOTAL_ROUNDS;
          this.state.substage = 'attention_ladder';
          this.persistNow();
          showToast(isEn ? `🎉 All ${this.QUIZ_TOTAL_ROUNDS} quiz rounds done! Starting the consolidation ladder.` : `🎉 أتممت ${hifzFormatNum(this.QUIZ_TOTAL_ROUNDS)} جولات اختبار! بدء سُلّم التثبيت.`, false);
          this.paint();
        } else {
          this.persistNow();
          showToast(
            isEn
              ? `Round ${this.quizRoundsCompleted} of ${this.QUIZ_TOTAL_ROUNDS} done — next round!`
              : `أتممت الجولة ${hifzFormatNum(this.quizRoundsCompleted)} من ${hifzFormatNum(this.QUIZ_TOTAL_ROUNDS)} — ابدأ الجولة التالية.`,
            false
          );
          this.startQuizRound(false);
        }
      } else {
        this.paint();
      }
    },

    onQuizConfirmWrong() {
      if (this.quizPhase !== 'review') return;
      this.stopAudio();
      this.cleanupQuizRecording();
      if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') AudioEngine.playUndo();
      const isEn = hifzIsEnglish();
      showToast(
        isEn
          ? '❌ Incorrect! Restarting round from the first verse...'
          : '❌ تلاوة غير صحيحة! سيتم إعادة الجولة من أول آية...',
        true
      );
      this.startQuizRound(false);
    },

    onQuizHelp() {
      if (this.quizPhase !== 'recording') return;
      this.stopAudio();
      this.cleanupQuizRecording();
      this.quizPhase = 'help';
      this.paint();
    },

    onQuizHelpDone() {
      if (this.quizPhase !== 'help') return;
      this.stopAudio();
      this.cleanupQuizRecording();
      if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') AudioEngine.playUndo();
      const isEn = hifzIsEnglish();
      showToast(
        isEn
          ? '🔄 Restarting round from the first verse...'
          : '🔄 سيتم إعادة الجولة من أول آية...',
        false
      );
      this.startQuizRound(false);
    },

    stageAttentionQuizHtml() {
      const isEn = hifzIsEnglish();
      const quizRounds = this.quizRoundsCompleted || 0;
      const totalRounds = this.QUIZ_TOTAL_ROUNDS;
      const step = this.quizSteps[this.quizIndex];
      if (!step) return `<div class="consolidation-stage"><p class="hint" style="text-align:center;">${hifzEsc(isEn ? 'Loading quiz...' : 'جارٍ تحميل الاختبار…')}</p></div>`;

      const totalLinks = this.quizSteps.length;
      const pct = totalLinks > 0 ? Math.round((this.quizIndex / totalLinks) * 100) : 0;
      const isFirst = this.quizIndex === 0;

      // Circles row
      const circlesHtml = Array.from({ length: totalRounds }, (_, i) => {
        const done = i < quizRounds;
        const active = i === quizRounds;
        const cls = done ? 'attn-quiz-circle is-done' : (active ? 'attn-quiz-circle is-active' : 'attn-quiz-circle');
        return `<div class="${cls}" title="${isEn ? `Round ${i + 1}` : `الجولة ${hifzFormatNum(i + 1)}`}">${done ? '✓' : hifzFormatNum(i + 1)}</div>`;
      }).join('');

      // Chain trail
      const chainHtml = this.quizChain.length > 1
        ? `<div class="tikrar-backward-trail" dir="rtl">
             <div class="tikrar-backward-trail-title">🔗 ${hifzEsc(isEn ? 'Chain so far:' : 'ما تم ربطه حتى الآن:')}</div>
             <div class="tikrar-backward-trail-chips">
               ${this.quizChain.map((v, idx) => `<span>${hifzEsc(typeof formatWaqfArabicLabel === 'function' ? formatWaqfArabicLabel(v, hifzFormatNum, true) : `${v.surahName} ${hifzFormatNum(v.ayah)}`)}</span>${idx < this.quizChain.length - 1 ? '<em>→</em>' : ''}`).join('')}
             </div>
           </div>`
        : '';

      const anchorBadge = step.isPrevPageAnchor
        ? `<span class="tikrar-attempt-chip" style="background:#fef3c7; color:#b45309;">📖 ${hifzEsc(isEn ? 'Last ayah of previous page' : 'آخر آية من الصفحة السابقة')}</span>`
        : (isFirst
            ? `<span class="tikrar-attempt-chip" style="background:#ecfdf5; color:#047857;">🟢 ${hifzEsc(isEn ? 'First ayah of page' : 'أول آية في الصفحة')}</span>`
            : '');

      let phaseHtml = '';
      if (this.quizPreReciting) {
        phaseHtml = `
          <div class="attn-quiz-rec-box">
            <div class="recording-pulse-badge" style="background:var(--accent-soft); color:var(--accent); border-color:var(--accent-soft-border); margin-bottom:0.65rem;">
              <span>🔊</span>
              <span>${hifzEsc(isEn ? 'Listening to the last ayah of the previous page...' : 'جارٍ تلاوة آخر آية من الصفحة السابقة...')}</span>
            </div>
            <p class="hint" style="margin:0 0 0.75rem; text-align:center;">
              ${hifzEsc(isEn ? 'Recording will start automatically right after the Qari finishes.' : 'سيبدأ التسجيل تلقائياً فور انتهاء القارئ.')}
            </p>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-quiz-skip-prerecite">
              ⏭️ ${hifzEsc(isEn ? 'Skip & Record Now' : 'تخطي وبدء التسجيل الآن')}
            </button>
          </div>`;
      } else if (this.quizRecordingPending) {
        phaseHtml = `
          <div class="attn-quiz-rec-box">
            <div class="consolidation-spinner" aria-hidden="true"></div>
            <p class="hint" style="margin:0.5rem 0 0;">${hifzEsc(hifzT('page_mic_requesting', {}, 'جارٍ تجهيز الميكروفون…'))}</p>
          </div>`;
      } else if (this.quizPhase === 'recording') {
        phaseHtml = `
          <div class="attn-quiz-rec-box is-recording">
            <div class="recording-pulse-badge" style="margin-bottom:0.5rem;">
              <span class="recording-dot"></span>
              <span>${hifzEsc(isEn ? 'Recite the next ayah now (60s limit)...' : 'سمّع الآية التالية غيباً الآن (٦٠ ثانية)...')}</span>
            </div>
            <div class="studio-wave-wrap" style="width:100%; max-width:360px; margin:0.4rem auto;">
              <canvas id="quiz-recording-wave" class="studio-wave-canvas" width="360" height="52"></canvas>
            </div>
            <div class="rh-rec-primary-zone">
              <button type="button" class="btn btn-danger btn-stop-record rh-btn-stop-main" id="btn-quiz-stop-record">
                ⏹️ ${hifzEsc(isEn ? 'Done Reciting' : 'تم التسميع')}
              </button>
            </div>
            <div class="rh-rec-help-zone">
              <button type="button" class="btn rh-btn-help-safe" id="btn-quiz-help">
                💡 ${hifzEsc(isEn ? 'Stuck? Show Ayah' : 'تعثرت؟ كشف الآية')}
              </button>
            </div>
          </div>`;
      } else if (this.quizPhase === 'help') {
        phaseHtml = `
          <div class="studio-autostop-banner" role="status" style="margin-bottom:0.85rem;">
            <span class="studio-autostop-icon">💡</span>
            <div class="studio-autostop-copy">
              <strong>${hifzEsc(isEn ? 'Ayah revealed (Timer stopped)' : 'تم كشف الآية (توقف المؤقت)')}</strong>
              <span>${hifzEsc(isEn ? 'Review the verse below. When you are done, the round will restart from the beginning.' : 'راجع الآية أدناه، وعند الانتهاء ستُعاد الجولة من البداية.')}</span>
            </div>
          </div>
          <div class="attn-quiz-reveal-box" dir="rtl">
            <div class="attn-quiz-reveal-label">
              <span>📖 ${hifzEsc(isEn ? 'Next ayah:' : 'الآية التالية:')}</span>
              <span class="tikrar-attempt-chip">${hifzEsc(step.expected.surahName)} · ${hifzEsc(typeof formatWaqfArabicLabel === 'function' && step.expected.isWaqfSegment ? formatWaqfArabicLabel(step.expected, hifzFormatNum, false) : (isEn ? `v.${step.expected.ayah}` : `آية ${hifzFormatNum(step.expected.ayah)}`))}</span>
            </div>
            <p class="attn-quiz-reveal-text">﴿ ${hifzEsc(step.expected.text)} ﴾</p>
          </div>
          <div class="attn-quiz-qari-row">
            <button type="button" class="btn btn-ghost btn-sm${this.playing ? ' hidden' : ''}" id="btn-quiz-qari">
              🔊 ${hifzEsc(isEn ? 'Listen to Qari' : 'استمع للقارئ')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm${!this.playing ? ' hidden' : ''}" id="btn-quiz-stop-qari">
              ⏹️ ${hifzEsc(isEn ? 'Stop Qari' : 'إيقاف القارئ')}
            </button>
          </div>
          <div class="consolidation-actions" style="justify-content:center; margin-top:0.9rem;">
            <button type="button" class="btn btn-primary btn-record-main" id="btn-quiz-help-done">
              ✓ ${hifzEsc(isEn ? 'Done — Restart Round' : 'تمت المراجعة — إعادة الجولة من البداية')}
            </button>
          </div>`;
      } else if (this.quizPhase === 'review') {
        const timeoutBanner = this.quizTimedOut
          ? `<div class="studio-autostop-banner" role="status" style="margin-bottom:0.85rem;">
               <span class="studio-autostop-icon">⏱️</span>
               <div class="studio-autostop-copy">
                 <strong>${hifzEsc(isEn ? '60 seconds elapsed' : 'انتهت الـ ٦٠ ثانية')}</strong>
                 <span>${hifzEsc(isEn ? 'Recording stopped automatically. Compare your recitation with the verse below.' : 'توقف التسجيل تلقائياً. استمع لتلاوتك وطابقها مع الآية الصحيحة أدناه.')}</span>
               </div>
             </div>`
          : '';
        const speedPills = [1, 1.25, 1.5].map((sp) => `
          <button type="button" class="studio-speed-pill${(this.playbackRate || 1) === sp ? ' active' : ''}" data-quiz-speed="${sp}">${sp}x</button>
        `).join('');
        const audioPlayerHtml = this.quizRecordedUrl
          ? `<div class="attn-quiz-player-wrap">
               <div class="attn-quiz-player-head">
                 <span>🎧 ${hifzEsc(isEn ? 'Your recitation:' : 'تسجيل تلاوتك:')}</span>
                 <div class="studio-speed-pills">${speedPills}</div>
               </div>
               <audio id="quiz-recorded-audio" class="studio-audio-el" controls src="${hifzEsc(this.quizRecordedUrl)}"></audio>
             </div>`
          : `<p class="hint" style="text-align:center;">${hifzEsc(isEn ? 'No audio captured.' : 'لم يتم التقاط صوت.')}</p>`;

        phaseHtml = `
          ${timeoutBanner}
          <div class="attn-quiz-reveal-box" dir="rtl">
            <div class="attn-quiz-reveal-label">
              <span>📖 ${hifzEsc(isEn ? 'Correct next ayah:' : 'الآية الصحيحة التالية:')}</span>
              <span class="tikrar-attempt-chip">${hifzEsc(step.expected.surahName)} · ${hifzEsc(typeof formatWaqfArabicLabel === 'function' && step.expected.isWaqfSegment ? formatWaqfArabicLabel(step.expected, hifzFormatNum, false) : (isEn ? `v.${step.expected.ayah}` : `آية ${hifzFormatNum(step.expected.ayah)}`))}</span>
            </div>
            <p class="attn-quiz-reveal-text">﴿ ${hifzEsc(step.expected.text)} ﴾</p>
          </div>
          ${audioPlayerHtml}
          <div class="attn-quiz-qari-row">
            <button type="button" class="btn btn-ghost btn-sm${this.playing ? ' hidden' : ''}" id="btn-quiz-qari">
              🔊 ${hifzEsc(isEn ? 'Listen to Qari' : 'استمع للقارئ')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm${!this.playing ? ' hidden' : ''}" id="btn-quiz-stop-qari">
              ⏹️ ${hifzEsc(isEn ? 'Stop Qari' : 'إيقاف القارئ')}
            </button>
          </div>
          <div class="attn-quiz-judge-row">
            <button type="button" class="btn btn-primary attn-quiz-judge-btn is-correct" id="btn-quiz-correct">
              ✓ ${hifzEsc(isEn ? 'Correct — Next' : 'صحيح — التالي')}
            </button>
            <button type="button" class="btn btn-danger attn-quiz-judge-btn is-wrong" id="btn-quiz-wrong">
              ✕ ${hifzEsc(isEn ? 'Wrong — Reset' : 'خطأ — إعادة من الأول')}
            </button>
          </div>`;
      } else {
        phaseHtml = `
          <div class="attn-quiz-rec-box">
            <p class="hint" style="margin:0 0 0.85rem; text-align:center;">
              ${hifzEsc(isEn
                ? 'Think of the next ayah, then open the recorder. You will have 60 seconds to recite it.'
                : 'استحضر الآية التالية في ذهنك، ثم افتح المسجل؛ سيكون لديك ٦٠ ثانية لتسميعها.')}
            </p>
            <button type="button" class="btn btn-primary btn-record-main" id="btn-quiz-start-record">
              🎙️ ${hifzEsc(isEn ? 'Open Recorder & Recite (60s)' : 'افتح المسجل وابدأ التسميع (٦٠ ث)')}
            </button>
          </div>`;
      }

      return `
        <section class="consolidation-stage">
          <div class="consolidation-stage-head">
            <h2>🎙️ ${hifzEsc(isEn ? 'What Comes Next? Oral Test' : 'اختبار: ما الآية التي بعدها؟')}</h2>
            <p class="hint">${hifzEsc(isEn
              ? `Recite the next ayah from memory within 60s, then compare with the correct verse. Any mistake resets the round. Complete ${totalRounds} clean rounds to proceed.`
              : `سمّع الآية التالية غيباً خلال ٦٠ ثانية ثم طابق تسجيلك مع الآية الصحيحة. أي خطأ يُعيد الجولة من البداية. أتمم ${hifzFormatNum(totalRounds)} جولات نظيفة للمتابعة.`)}</p>
          </div>

          <!-- 10 Round Circles -->
          <div class="attn-quiz-circles-row">
            ${circlesHtml}
          </div>

          <!-- Timer box -->
          <div class="tikrar-timer-box">
            <div class="tikrar-timer-top">
              <span class="tikrar-timer-label">
                ${hifzEsc(isEn ? `Round ${quizRounds + 1} / ${totalRounds}` : `الجولة ${hifzFormatNum(quizRounds + 1)} من ${hifzFormatNum(totalRounds)}`)}
                <em class="tikrar-attempt-chip">${hifzEsc(isEn ? `Ayah ${this.quizIndex + 1}/${totalLinks}` : `آية ${hifzFormatNum(this.quizIndex + 1)}/${hifzFormatNum(totalLinks)}`)}</em>
              </span>
              <span class="tikrar-timer-pill" id="attn-quiz-timer-pill">
                ⏱️ <strong id="attn-quiz-timer-num">${hifzEsc(isEn ? '60s' : `${hifzFormatNum(60)} ث`)}</strong>
              </span>
            </div>
            <div class="tikrar-timer-track">
              <div class="tikrar-timer-bar" id="attn-quiz-timer-bar" style="width:100%;"></div>
            </div>
          </div>

          <!-- Progress within round -->
          <div class="consolidation-progress-line">
            <span>${hifzEsc(isEn ? 'Round progress' : 'تقدم الجولة')}</span>
            <strong>${pct}%</strong>
          </div>
          <div class="consolidation-progress">
            <span style="width:${pct}%; background:#d97706;"></span>
          </div>

          <!-- Question card -->
          <div class="tikrar-drill-box" dir="rtl">
            <div class="tikrar-drill-head">
              <span class="tikrar-drill-pill">🔗 ${hifzEsc(isEn ? 'What comes next?' : 'ما الآية التي بعدها؟')}</span>
              <span class="tikrar-drill-pill">${hifzEsc(step.anchor.surahName)} · ${hifzEsc(typeof formatWaqfArabicLabel === 'function' && step.anchor.isWaqfSegment ? formatWaqfArabicLabel(step.anchor, hifzFormatNum, false) : (isEn ? `v.${step.anchor.ayah}` : `آية ${hifzFormatNum(step.anchor.ayah)}`))}</span>
            </div>
            <div class="tikrar-drill-card tikrar-backward-card">
              <div class="tikrar-backward-anchor-label">
                <span>📍 ${hifzEsc(isEn ? 'Current ayah' : 'الآية الحالية')}</span>
                ${anchorBadge}
              </div>
              <div class="tikrar-drill-prompt-box tikrar-backward-anchor-box">
                <p class="tikrar-drill-prompt-text">﴿ ${hifzEsc(step.anchor.text)} ﴾</p>
              </div>
              <div class="tikrar-backward-q-title">${hifzEsc(isEn ? 'Recite the ayah that comes directly after:' : 'سمّع الآية التي تأتي بعدها مباشرة:')}</div>
              ${phaseHtml}
            </div>
          </div>

          ${chainHtml}
        </section>`;
    },

    clearLimitTimer() {
      if (this.recordingLimitTimerId) {
        clearTimeout(this.recordingLimitTimerId);
        this.recordingLimitTimerId = null;
      }
    },

    scheduleLimitTimer() {
      this.clearLimitTimer();
      if (!this.isSpecialAttention || !this.recording || this.recordingPaused) return;
      const maxMs = this.MAX_RECORDING_SECONDS * 1000;
      const remainingMs = Math.max(0, maxMs - this.getElapsedRecordingMs());
      const session = this.recordingSession;
      this.recordingLimitTimerId = setTimeout(() => {
        this.recordingLimitTimerId = null;
        if (session === this.recordingSession && this.recording && !this.recordingPaused) {
          this.stopRecording(true);
        }
      }, remainingMs);
    },

    getElapsedRecordingMs() {
      if (!this.recordingStartTime) return 0;
      const endRef = this.recordingPaused ? (this.pauseStartedAt || Date.now()) : Date.now();
      return Math.max(0, endRef - this.recordingStartTime - this.pausedAccumulatedMs);
    },

    async startRecording() {
      if (this.recording || this.recordingPending) return;
      if (!this.isRecordingSupported()) {
        showToast(hifzT('page_mic_unsupported', {}, 'التسجيل الصوتي غير مدعوم في هذا المتصفح.'), true);
        return;
      }
      this.stopAudio();
      this.cleanupRecording();
      this.autoStoppedAtLimit = false;

      const session = this.recordingSession;
      this.recordingPending = true;
      const isFinal = this.isFinalStage();
      this.state.substage = isFinal ? 'final_recording' : 'recording';
      this.paint();

      let stream;
      try {
        stream = await this.requestMic();
      } catch (err) {
        if (session === this.recordingSession) {
          this.recordingPending = false;
          showToast(hifzT('page_mic_permission_denied', {}, 'تعذر الوصول إلى الميكروفون. يرجى السماح بالإذن أو كشف الآيات مباشرة.'), true);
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
      const chunks = this.recordingChunks = [];
      const mimeType = this.getBestMimeType();
      let recorder;
      try {
        recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
      } catch (e) {
        try {
          recorder = new MediaRecorder(stream);
        } catch (err) {
          stream.getTracks().forEach((track) => track.stop());
          this.mediaStream = null;
          this.recording = false;
          showToast(hifzT('page_recording_failed', {}, 'تعذر بدء التسجيل. يمكنك إعادة المحاولة.'), true);
          this.paint();
          return;
        }
      }
      this.mediaRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (session !== this.recordingSession) return;
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onerror = () => {
        if (session !== this.recordingSession) return;
        this.cleanupRecording();
        showToast(hifzT('page_recording_failed', {}, 'حدث خطأ أثناء التسجيل.'), true);
        this.paint();
      };

      let finished = false;
      const finalizeStoppedRecording = (blob) => {
        if (finished || session !== this.recordingSession) return;
        finished = true;
        if (this.stopWatchdogTimer) {
          clearTimeout(this.stopWatchdogTimer);
          this.stopWatchdogTimer = null;
        }
        stream.getTracks().forEach((track) => track.stop());
        if (this.mediaStream === stream) this.mediaStream = null;
        if (this.mediaRecorder === recorder) this.mediaRecorder = null;

        if (blob && blob.size > 0) {
          this.recordedAudioUrl = URL.createObjectURL(blob);
        }

        this.recording = false;
        this.recordingPaused = false;
        this.recordingStopping = false;
        this.pausedAccumulatedMs = 0;
        this.pauseStartedAt = 0;
        // On stop recording: verse pops up immediately and audio auto-plays
        if (this.autoStoppedAtLimit && this.isSpecialAttention) {
          const isEnFin = hifzIsEnglish();
          showToast(
            isEnFin
              ? '⏱️ 02:15 limit reached — recording stopped automatically for Mushaf review.'
              : '⏱️ انتهى وقت المحاولة (٠٢:١٥) — تم إيقاف التسجيل تلقائياً للمطابقة مع المصحف.',
            false
          );
        }
        this.applyRecordingResult(isFinal);

        this.persistNow();
        this.paint();
        this.scrollRecitationReveal();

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

      recorder.onstop = () => {
        if (session !== this.recordingSession) {
          stream.getTracks().forEach((track) => track.stop());
          if (this.mediaStream === stream) this.mediaStream = null;
          return;
        }
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: finalMime });
        finalizeStoppedRecording(blob);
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
        showToast(hifzT('page_recording_failed', {}, 'تعذر بدء التسجيل.'), true);
        this.paint();
        return;
      }

      this.paint();
      this.startWaveformVisualizer(stream);

      if (this.isSpecialAttention) {
        this.scheduleLimitTimer();
      }

      if (this.recordingTimerId) clearInterval(this.recordingTimerId);
      const maxSec = this.isSpecialAttention ? this.MAX_RECORDING_SECONDS : 0;
      this.recordingTimerId = setInterval(() => {
        const elapsed = this.getElapsedRecordingSeconds();
        const m = Math.floor(elapsed / 60);
        const s = elapsed % 60;
        const timerEl = document.getElementById('stage-recording-timer') || document.getElementById('recording-timer');
        if (timerEl) {
          timerEl.textContent = String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
          if (maxSec > 0) {
            timerEl.classList.toggle('is-warning-limit', (maxSec - elapsed) <= 15);
          }
        }
        if (maxSec > 0) {
          const remaining = Math.max(0, maxSec - elapsed);
          const limitEl = document.getElementById('stage-recording-limit');
          if (limitEl) {
            const isEnTick = hifzIsEnglish();
            const remStr = window.StudioRecorderUI ? StudioRecorderUI.formatTimer(remaining) : (String(Math.floor(remaining / 60)).padStart(2, '0') + ':' + String(remaining % 60).padStart(2, '0'));
            const maxStr = window.StudioRecorderUI ? StudioRecorderUI.formatTimer(maxSec) : '02:15';
            limitEl.textContent = isEnTick
              ? `⏱️ Limit: ${maxStr} · Remaining: ${remStr}`
              : `⏱️ الحد الأقصى: ${maxStr} · المتبقي: ${remStr}`;
            limitEl.classList.toggle('is-warning-limit', remaining <= 15);
          }
          if (elapsed >= maxSec && this.recording && !this.recordingPaused) {
            this.stopRecording(true);
          }
        }
      }, 250);
    },

    stopRecording(isAutoLimit = false) {
      if (this.recordingStopping) return;
      this.autoStoppedAtLimit = !!isAutoLimit;
      this.recordingStopping = true;
      this.clearLimitTimer();
      this.stopWaveformVisualizer();
      if (this.recordingTimerId) {
        clearInterval(this.recordingTimerId);
        this.recordingTimerId = null;
      }
      const stopBtn = document.getElementById('btn-stop-record');
      if (stopBtn) {
        stopBtn.disabled = true;
        stopBtn.textContent = '⏳ ' + hifzT('page_recording_finishing', {}, 'جارٍ تجهيز التسجيل…');
      }
      this.recording = false;
      this.recordingPaused = false;
      const recorder = this.mediaRecorder;
      const stopSession = this.recordingSession;
      if (recorder && recorder.state !== 'inactive') {
        if (this.stopWatchdogTimer) clearTimeout(this.stopWatchdogTimer);
        this.stopWatchdogTimer = setTimeout(() => {
          if (stopSession === this.recordingSession && this.recordingStopping) {
            try {
              if (typeof recorder.onstop === 'function') recorder.onstop();
            } catch (err) {
              this.revealDirectly();
            }
          }
        }, 1200);
        try {
          recorder.stop();
        } catch (e) {
          try { recorder.onstop(); } catch (err) { this.revealDirectly(); }
        }
        return;
      }
      if (this.mediaStream) {
        this.mediaStream.getTracks().forEach((track) => track.stop());
        this.mediaStream = null;
      }
      this.recordingStopping = false;
      const isFinal = this.state.substage === 'final_recording' || this.state.substage === 'final_review';
      this.applyRecordingResult(isFinal);
      this.persistNow();
      this.paint();
      this.scrollRecitationReveal();
    },

    rerecord() {
      this.recordingPending = false;
      this.cleanupRecording();
      this.startRecording();
    },

    applyRecordingResult(isFinal) {
      if (isFinal) {
        this.state.final_pass = 1;
        this.state.page_pass = 1;
        // Special Attention moves into audit review (user confirms clean run before advancing ladder).
        // Regular Hifz Jadid uses final_tafsir as closing gate.
        if (this.isSpecialAttention) {
          this.state.complete = false;
          this.state.substage = 'final_review';
        } else {
          this.state.substage = 'final_tafsir';
        }
      } else {
        this.state.verses[this.state.current] = 1;
        this.state.reps[this.state.current] = 20;
        if (this.state.current > 0) {
          this.state.links[this.state.current] = 20;
        }
        this.state.substage = 'review';
      }
    },

    revealDirectly() {
      this.stopAudio();
      this.cleanupRecording();
      const isFinal = this.state.substage === 'final_recording' || this.state.substage === 'final_review';
      this.applyRecordingResult(isFinal);
      this.persistNow();
      this.paint();
      this.scrollRecitationReveal();
    },

    scrollRecitationReveal() {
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
     * Qari Audio Playback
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
      const quizRecPlayer = document.getElementById('quiz-recorded-audio');
      if (quizRecPlayer) {
        try { quizRecPlayer.pause(); } catch (e) {}
      }
      const quizStopQariBtn = document.getElementById('btn-quiz-stop-qari');
      if (quizStopQariBtn) quizStopQariBtn.classList.add('hidden');
      const quizQariBtn = document.getElementById('btn-quiz-qari');
      if (quizQariBtn) quizQariBtn.classList.remove('hidden');
      document.querySelectorAll('.consolidation-ayah.is-playing, .hifz-ayah-showcase.is-playing').forEach((el) => {
        el.classList.remove('is-playing');
      });
      const stopQariBtn = document.getElementById('btn-stop-qari');
      if (stopQariBtn) stopQariBtn.classList.add('hidden');
      const qariBtn = document.getElementById('btn-qari-audio');
      if (qariBtn) qariBtn.classList.remove('hidden');
      const singleBtn = document.getElementById('hifz-play-single');
      if (singleBtn) {
        singleBtn.classList.remove('is-playing');
        const listenLabel = hifzT('hifz_play_verse', {}, 'استماع');
        singleBtn.innerHTML = `🔊 <span>${hifzEsc(listenLabel)}</span>`;
        singleBtn.title = listenLabel;
      }
      const prevPlayBtn = document.getElementById('hifz-play-prev');
      if (prevPlayBtn) {
        prevPlayBtn.classList.remove('is-playing');
        const prevListenLabel = hifzIsEnglish() ? 'Listen link' : 'استماع للربط';
        prevPlayBtn.innerHTML = `🔊 <span>${hifzEsc(prevListenLabel)}</span>`;
      }
    },

    playQariRange(versesList, opts = {}) {
      if (!versesList || !versesList.length) return;
      const recPlayer = document.getElementById('recorded-audio');
      if (recPlayer) {
        try { recPlayer.pause(); } catch (e) {}
      }
      const quizRecPlayer = document.getElementById('quiz-recorded-audio');
      if (quizRecPlayer) {
        try { quizRecPlayer.pause(); } catch (e) {}
      }
      const quizQariBtn = document.getElementById('btn-quiz-qari');
      if (quizQariBtn) quizQariBtn.classList.add('hidden');
      const quizStopQariBtn = document.getElementById('btn-quiz-stop-qari');
      if (quizStopQariBtn) quizStopQariBtn.classList.remove('hidden');
      this.playing = true;
      this.playingIndex = 0;
      const audio = this.ensureAudio();

      const qariBtn = document.getElementById('btn-qari-audio');
      if (qariBtn) qariBtn.classList.add('hidden');
      const stopQariBtn = document.getElementById('btn-stop-qari');
      if (stopQariBtn) stopQariBtn.classList.remove('hidden');
      if (opts.source === 'prevLink') {
        const prevPlayBtn = document.getElementById('hifz-play-prev');
        if (prevPlayBtn) {
          prevPlayBtn.classList.add('is-playing');
          const stopLabel = hifzT('page_stop_audio', {}, 'إيقاف الاستماع');
          prevPlayBtn.innerHTML = `⏹️ <span>${hifzEsc(stopLabel)}</span>`;
        }
      } else {
        const singleBtn = document.getElementById('hifz-play-single');
        if (singleBtn) {
          singleBtn.classList.add('is-playing');
          const stopLabel = hifzT('page_stop_audio', {}, 'إيقاف الاستماع');
          singleBtn.innerHTML = `⏹️ <span>${hifzEsc(stopLabel)}</span>`;
          singleBtn.title = stopLabel;
        }
      }
      const showcase = document.querySelector('.hifz-ayah-showcase');
      if (showcase) showcase.classList.add('is-playing');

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
          showToast(hifzT('page_audio_error', {}, 'تعذر تشغيل التلاوة. تأكد من الاتصال.'), true);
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

    /* ---------------------------------------------------------------------
     * Navigation & Progression
     * ------------------------------------------------------------------ */

    onVerseMemorized() {
      // User finished reading & memorizing verse: start recording
      this.stopAudio();
      this.cleanupRecording();
      this.startRecording();
    },

    isFinalStage(substage) {
      const sub = substage || (this.state && this.state.substage) || '';
      return sub === 'final_recording' || sub === 'final_review' || sub === 'attention_ladder' || sub === 'attention_quiz';
    },

    onNextVerse() {
      this.stopAudio();
      this.cleanupRecording();
      this.prevHintOpen = false;
      const total = this.verses.length;
      if (this.state.current < total - 1) {
        this.state.current += 1;
        this.state.substage = 'memorize';
        this.persistNow();
        this.paint();
        this.scrollRailToActive();
      } else if (this.isSpecialAttention) {
        // Hybrid protocol: enter 5-run off-head consolidation ladder (runs 4-5 recorded & audited)
        this.enterAttentionLadder();
      } else {
        // Regular new memorization moves straight to closing Tafsir + lessons
        this.enterFinalTafsirGate();
      }
    },

    enterAttentionLadder() {
      if (!this.state) return;
      this.stopAudio();
      this.cleanupRecording();
      this.prevHintOpen = false;
      this.ladderPeekOpen = false;
      const reps = Math.max(0, Math.min(5, Number(this.state.attn_reps) || 0));
      this.state.attn_reps = reps;
      if (reps >= 5) {
        this.state.complete = true;
        this.state.substage = 'complete';
        this.writeLocal();
        void this.completeTask();
        return;
      }
      this.state.substage = reps >= 3 ? 'final_recording' : 'attention_ladder';
      this.persistNow();
      this.paint();
      this.scrollRailToActive();
    },

    completeAttentionOralRun() {
      if (!this.state || !this.isSpecialAttention) return;
      this.stopAudio();
      this.cleanupRecording();
      this.ladderPeekOpen = false;
      const nextReps = Math.min(5, (Number(this.state.attn_reps) || 0) + 1);
      this.state.attn_reps = nextReps;
      if (window.AudioEngine && typeof AudioEngine.playSuccess === 'function') {
        AudioEngine.playSuccess();
      }
      if (nextReps >= 5) {
        this.state.complete = true;
        this.state.substage = 'complete';
        this.writeLocal();
        void this.completeTask();
        return;
      } else if (nextReps >= 3) {
        this.state.substage = 'final_recording';
        showToast(hifzIsEnglish()
          ? '3 off-head runs completed! Now record 2 clean audio audits (Runs 4 & 5).'
          : 'أحسنت! أتممت ٣ جولات غيبيّة. الآن سجّل جولتي التدقيق الصوتي (٤ و ٥).', false);
      } else {
        this.state.substage = 'attention_ladder';
      }
      this.persistNow();
      this.paint();
      this.scrollRailToActive();
    },

    confirmAttentionAuditPass() {
      if (!this.state || !this.isSpecialAttention) return;
      this.stopAudio();
      this.cleanupRecording();
      const nextReps = Math.min(5, (Number(this.state.attn_reps) || 0) + 1);
      this.state.attn_reps = nextReps;
      this.state.final_pass = 1;
      this.state.page_pass = 1;
      if (window.AudioEngine && typeof AudioEngine.playSuccess === 'function') {
        AudioEngine.playSuccess();
      }
      if (nextReps >= 5) {
        AudioEngine.playSuccess();
        showToast(hifzIsEnglish()
          ? 'All 5 consolidation runs passed! The page is now mastered and leaves Special Attention.'
          : 'ما شاء الله! اجتزتَ الجولات الخمس المتقنة. تم إتقان الصفحة وخروجها من العناية الخاصة.', false);
        this.state.complete = true;
        this.state.substage = 'complete';
        this.writeLocal();
        void this.completeTask();
        return;
      } else if (nextReps >= 3) {
        this.state.substage = 'final_recording';
        showToast(hifzIsEnglish()
          ? `Clean audit ${nextReps}/5 recorded! One final recorded pass to complete the ladder.`
          : `تم اعتماد الجولة ${hifzFormatNum(nextReps)} من ٥! تبقّى اختبار صوتي أخير.`, false);
      } else {
        this.state.substage = 'attention_ladder';
      }
      this.persistNow();
      this.paint();
      this.scrollRailToActive();
    },

    enterFinalTafsirGate() {
      if (!this.state) return;
      this.stopAudio();
      this.cleanupRecording();
      this.prevHintOpen = false;
      this.state.final_pass = 1;
      this.state.page_pass = 1;
      this.state.complete = false;
      this.state.substage = 'final_tafsir';
      this.persistNow();
      this.paint();
      this.scrollRailToActive();
    },

    onGoToFinalPass() {
      if (this.state.substage === 'final_tafsir' || this.state.substage === 'attention_bridge') {
        return;
      }
      if (!this.isSpecialAttention) {
        this.enterFinalTafsirGate();
        return;
      }
      this.enterAttentionLadder();
    },

    backToMemorize() {
      this.stopAudio();
      this.cleanupRecording();
      this.state.substage = 'memorize';
      this.persistNow();
      this.paint();
    },

    jumpToVerse(index) {
      if (index < 0 || index >= this.verses.length) return;
      this.stopAudio();
      this.cleanupRecording();
      this.prevHintOpen = false;
      this.state.current = index;
      const isDone = this.state.verses[index] === 1;
      this.state.substage = isDone ? 'review' : 'memorize';
      this.persistNow();
      this.paint();
      this.scrollRailToActive();
    },

    finalizeTafsir() {
      if (!this.state || this.state.substage !== 'final_tafsir') return;
      const pendingVerseIdx = this.state.verses.findIndex((v) => Number(v) < 1);
      if (pendingVerseIdx !== -1) {
        showToast(hifzIsEnglish()
          ? `Finish memorizing & reciting ayah ${pendingVerseIdx + 1} before closing the page.`
          : `أتمم حفظ وتسميع الآية رقم ${hifzFormatNum(pendingVerseIdx + 1)} أولاً قبل إتمام الصفحة.`, true);
        this.jumpToVerse(pendingVerseIdx);
        return;
      }
      this.state.final_pass = 1;
      this.state.page_pass = 1;
      this.state.complete = true;
      this.state.substage = 'complete';
      this.writeLocal();
      void this.completeTask();
    },

    async markPageDoneDirect() {
      if (!this.state) return;
      const doneBtn = document.getElementById('btn-mark-page-done');
      const confirmed = window.RHDialog
        ? await window.RHDialog.confirm({
            title: hifzT('hifz_mark_page_done', {}, 'تعليم الصفحة كمكتملة'),
            message: hifzT('hifz_mark_page_confirm', { page: this.page }, `تسجيل صفحة ${this.page} كمحفظة؟`),
            trigger: doneBtn,
            fallbackFocus: doneBtn,
          })
        : true;
      if (!confirmed) return;

      const total = this.verses.length;
      this.state.verses = new Array(total).fill(1);
      this.state.reps = new Array(total).fill(20);
      this.state.links = new Array(total).fill(20);
      this.state.links[0] = 0;
      this.state.final_pass = 1;
      this.state.page_pass = 1;
      this.state.attn_reps = 5;
      this.state.complete = true;
      this.state.substage = 'complete';
      this.state.current = total - 1;

      this.writeLocal();
      void this.completeTask();
    },

    async completeTask() {
      if (!this.state || !this.state.complete) return;
      clearTimeout(this.saveTimer);
      this.dirty = false;
      const button = document.getElementById('btn-complete-page');
      if (button) button.disabled = true;

      if (this.isSpecialAttention) {
        try {
          await API.call('tasks/update_attention_progress.php', {
            method: 'POST',
            body: {
              page_number: this.page,
              hifz_progress: this.state,
            },
            redirectOn401: true,
          });

          this.clearLocal();
          if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') {
            AudioEngine.playCelebration();
          }
          showToast(hifzT('attention_page_celebration', { page: this.page }, `مبارك! أتممت حفظ صفحة ${this.page} بنجاح وتم إخراجها من صفحات العناية الخاصة.`), false);

          if (typeof this.onCompleteCallback === 'function') {
            this.onCompleteCallback();
          } else if (window.location.pathname.includes('attention.html')) {
            if (typeof window.loadAttentionPages === 'function') {
              window.loadAttentionPages();
            } else {
              window.location.reload();
            }
          } else if (typeof loadSharedData === 'function' && typeof renderTaskPage === 'function') {
            await loadSharedData();
            renderTaskPage('MURAJAAH');
          }
        } catch (error) {
          if (button) button.disabled = false;
          showToast(error && error.message ? error.message : hifzT('hifz_complete_error', {}, 'تعذر إتمام المهمة الآن.'), true);
        }
        return;
      }

      try {
        await API.call('tasks/update_progress.php', {
          method: 'POST',
          body: {
            task_type: 'HIFZ_JADID',
            completed_page: this.page,
            hifz_progress: this.state,
          },
          redirectOn401: true,
        });

        this.clearLocal();
        if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') {
          AudioEngine.playCelebration();
        }
        showToast(hifzT('hifz_page_celebration', { page: this.page }, `مبارك! أتممت حفظ صفحة ${this.page}.`), false);
        await loadSharedData();
        renderTaskPage('HIFZ_JADID');
      } catch (error) {
        if (button) button.disabled = false;
        showToast(error && error.message ? error.message : hifzT('hifz_complete_error', {}, 'تعذر إتمام المهمة الآن.'), true);
      }
    },

    /* ---------------------------------------------------------------------
     * HTML Generators (Consolidation UI Resemblance)
     * ------------------------------------------------------------------ */

    getRecitedRange() {
      const isFinal = this.isFinalStage();
      if (isFinal) {
        return this.prevVerse ? [this.prevVerse].concat(this.verses) : this.verses.slice();
      }
      const idx = this.state.current;
      if (idx === 0) {
        return [this.verses[0]];
      }
      const list = this.verses.slice(0, idx + 1);
      return this.prevVerse ? [this.prevVerse].concat(list) : list;
    },

    stats() {
      const totalVerses = this.verses.length;
      if (this.isSpecialAttention) {
        // Progress: 10 quiz rounds + 5 ladder runs = 15 total steps.
        const totalSteps = ATTN_QUIZ_TOTAL_ROUNDS + 5;
        if (!this.state) {
          const isTaskDone = !!(this.task && this.task.is_completed);
          return {
            totalVerses,
            doneVerses: isTaskDone ? totalVerses : 0,
            finalDone: isTaskDone ? 1 : 0,
            attnReps: isTaskDone ? 5 : 0,
            totalSteps,
            doneSteps: isTaskDone ? totalSteps : 0,
            percent: isTaskDone ? 100 : 0,
          };
        }
        const doneVerses = this.state.verses.filter((v) => Number(v) >= 1).length;
        const attnReps = Math.max(0, Math.min(5, Number(this.state.attn_reps) || 0));
        const quizRounds = Math.max(0, Math.min(ATTN_QUIZ_TOTAL_ROUNDS, Number(this.state.attn_quiz_rounds) || 0));
        const liveQuiz = this.state.substage === 'attention_quiz' ? Math.min(ATTN_QUIZ_TOTAL_ROUNDS - 1, this.quizRoundsCompleted || 0) : quizRounds;
        const finalDone = this.state.complete ? 1 : 0;
        const doneSteps = this.state.complete ? totalSteps : (liveQuiz + attnReps);
        const percent = this.state.complete ? 100 : Math.min(99, Math.round((doneSteps / totalSteps) * 100));
        return { totalVerses, doneVerses, finalDone, attnReps, totalSteps, doneSteps, percent };
      }

      const totalSteps = totalVerses + 1;
      if (!this.state) {
        const isTaskDone = !!(this.task && this.task.is_completed);
        return {
          totalVerses,
          doneVerses: isTaskDone ? totalVerses : 0,
          finalDone: isTaskDone ? 1 : 0,
          totalSteps,
          doneSteps: isTaskDone ? totalSteps : 0,
          percent: isTaskDone ? 100 : 0,
        };
      }
      const doneVerses = this.state.verses.filter((v) => Number(v) >= 1).length;
      const finalDone = this.state.complete ? 1 : 0;
      const doneSteps = doneVerses + finalDone;
      const percent = this.state.complete ? 100 : Math.min(99, Math.round((doneSteps / totalSteps) * 100));
      return { totalVerses, doneVerses, finalDone, totalSteps, doneSteps, percent };
    },

    heroHtml() {
      const stats = this.stats();
      const isEn = hifzIsEnglish();
      const taskTitle = this.isSpecialAttention
        ? (isEn ? 'Special Attention Page' : 'صفحة عناية خاصة')
        : ((isEn && this.task && this.task.title_en) ? this.task.title_en : ((this.task && this.task.title_ar) || 'الحفظ الجديد'));
      const rangeHint = (typeof formatPageVerseSummary === 'function')
        ? formatPageVerseSummary(this.page, isEn)
        : '';
      const juzNum = (typeof getJuzForPage === 'function') ? getJuzForPage(this.page) : 0;
      const juzLabel = juzNum ? (isEn ? `Juz ${juzNum}` : `الجزء ${hifzFormatNum(juzNum)}`) : '';

      const isDoneAll = !this.state || this.state.complete;
      const substage = this.state ? this.state.substage : 'complete';
      const isFinal = substage === 'final_recording' || substage === 'final_review';
      const isTafsir = substage === 'final_tafsir';
      const isLadder = substage === 'attention_ladder';
      const isQuiz = substage === 'attention_quiz';
      const attnReps = this.state ? Math.max(0, Math.min(5, Number(this.state.attn_reps) || 0)) : 0;
      const quizStepNum = Math.min(ATTN_QUIZ_TOTAL_ROUNDS, (this.quizRoundsCompleted || 0) + 1);
      const currentIdx = this.state ? this.state.current : Math.max(0, stats.totalVerses - 1);
      const stepText = isDoneAll
        ? (isEn ? 'Page Mastered ✓' : 'أُتقنت الصفحة ✓')
        : isQuiz
          ? (isEn ? `What Comes Next? · Round ${quizStepNum} of ${ATTN_QUIZ_TOTAL_ROUNDS}` : `اختبار ما الآية التي بعدها؟ · الجولة ${hifzFormatNum(quizStepNum)} من ${hifzFormatNum(ATTN_QUIZ_TOTAL_ROUNDS)}`)
          : (isLadder || (this.isSpecialAttention && isFinal))
          ? (isEn ? `Consolidation Run ${Math.min(5, attnReps + 1)} of 5` : `التثبيت المتدرج: الجولة ${hifzFormatNum(Math.min(5, attnReps + 1))} من ٥`)
          : isTafsir
            ? (isEn ? 'Tafsir & Lessons' : 'تفسير الصفحة والدروس المستفادة')
            : isFinal
              ? hifzT('hifz_stage_final_record', {}, 'التسجيل الختامي للصفحة')
              : hifzT('hifz_verse_of', { current: currentIdx + 1, total: stats.totalVerses }, `الآية ${currentIdx + 1} من ${stats.totalVerses}`);
      const circ = 2 * Math.PI * 18;
      const offset = circ * (1 - stats.percent / 100);

      return `
        <section class="consolidation-hero hifz-studio-hero ${this.isSpecialAttention ? 'is-attention' : ''}">
          <div class="hifz-hero-glow" aria-hidden="true"></div>
          <div class="hifz-hero-content">
            <div class="hifz-hero-topline">
              <div class="hifz-hero-badges">
                <span class="consolidation-eyebrow hifz-eyebrow-pill">
                  <span class="hifz-eyebrow-dot" aria-hidden="true"></span>
                  ${hifzEsc(taskTitle)}
                </span>
                ${juzLabel ? `<span class="hifz-juz-pill">${hifzEsc(juzLabel)}</span>` : ''}
              </div>
              <span class="hifz-sync-pill" id="hifz-sync-status" data-state="${this.syncState}">${hifzEsc(this.syncLabel())}</span>
            </div>
            <h1 class="consolidation-title hifz-hero-title">${hifzEsc(hifzT('hifz_page_title', { page: this.page }, `صفحة ${this.page}`))}</h1>
            <div class="hifz-hero-subrow">
              ${rangeHint ? `<span class="hifz-hero-ref">${hifzEsc(rangeHint)}</span>` : ''}
              <span class="hifz-hero-step-badge">${hifzEsc(stepText)}</span>
            </div>
          </div>
          <div class="consolidation-ring hifz-hero-ring" role="img" aria-label="${stats.percent}%">
            <svg viewBox="0 0 44 44" aria-hidden="true">
              <circle class="consolidation-ring-bg" cx="22" cy="22" r="18"></circle>
              <circle class="consolidation-ring-fg" cx="22" cy="22" r="18"
                      style="stroke-dasharray: ${circ.toFixed(1)}; stroke-dashoffset: ${offset.toFixed(1)};"></circle>
            </svg>
            <div class="hifz-ring-center">
              <strong>${stats.percent}%</strong>
              <span>${stats.doneSteps}/${stats.totalSteps}</span>
            </div>
          </div>
        </section>`;
    },

    metaHtml() {
      if (!this.state || this.state.complete) return '';
      const isEn = hifzIsEnglish();
      const sub = this.state.substage;
      const isFinal = sub === 'final_recording' || sub === 'final_review';
      const isTafsir = sub === 'final_tafsir';

      if (this.isSpecialAttention) {
        const attnSteps = [
          { label: isEn ? 'What Comes Next? Quiz' : 'اختبار ما بعد الآية' },
          { label: isEn ? '5x Consolidation Ladder' : 'التثبيت المتدرج ٥×' },
          { label: isEn ? 'Mastery' : 'الإتقان والتخرّج' },
        ];
        const attnIdx = sub === 'attention_quiz' ? 0 : 1;
        return `
          <nav class="hifz-phase-stepper is-attention-stepper" aria-label="${hifzEsc(isEn ? 'Consolidation steps' : 'مراحل التثبيت')}">
            ${attnSteps.map((s, idx) => {
              const isDone = idx < attnIdx;
              const isActive = idx === attnIdx;
              const cls = isActive ? 'is-active' : (isDone ? 'is-done' : '');
              return `
                <div class="hifz-phase-step ${cls}">
                  <span class="hifz-phase-badge">${isDone ? '✓' : (idx + 1)}</span>
                  <span class="hifz-phase-label">${hifzEsc(s.label)}</span>
                </div>`;
            }).join('<span class="hifz-phase-sep" aria-hidden="true"></span>')}
          </nav>`;
      }

      const stepIdx = sub === 'memorize' ? 0
        : (sub === 'recording' || sub === 'final_recording') ? 1
        : isTafsir ? 3
        : 2;

      const steps = [
        {
          label: isFinal || isTafsir
            ? (isEn ? 'Verses Mastered' : 'إتقان الآيات')
            : (isEn ? 'Memorize & Reflect' : 'احفظ وتدبّر'),
        },
        {
          label: isFinal
            ? (isEn ? 'Final Recitation' : 'التسميع الختامي')
            : (isEn ? 'Recite From Memory' : 'سمّع غيباً'),
        },
        {
          label: isEn ? 'Listen & Audit' : 'طابق وراجع',
        },
        { label: isEn ? 'Tafsir & Lessons' : 'التفسير والدروس' },
      ];

      return `
        <nav class="hifz-phase-stepper" aria-label="${hifzEsc(hifzIsEnglish() ? 'Memorization steps' : 'مراحل الحفظ')}">
          ${steps.map((s, idx) => {
            const isDone = idx < stepIdx || (isFinal && idx === 0);
            const isActive = idx === stepIdx;
            const cls = isActive ? 'is-active' : (isDone ? 'is-done' : '');
            return `
              <div class="hifz-phase-step ${cls}">
                <span class="hifz-phase-badge">${isDone ? '✓' : (idx + 1)}</span>
                <span class="hifz-phase-label">${hifzEsc(s.label)}</span>
              </div>`;
          }).join('<span class="hifz-phase-sep" aria-hidden="true"></span>')}
        </nav>`;
    },

    railHtml() {
      const total = this.verses.length;
      const active = this.state.current;
      const stats = this.stats();
      const sub = this.state.substage;
      const isTafsir = sub === 'final_tafsir';
      const isAttnGate = sub === 'attention_ladder';
      const isFinal = isTafsir || isAttnGate || sub === 'final_recording' || sub === 'final_review';
      const mistakeKeys = new Set(
        ((this.task && Array.isArray(this.task.attention_mistakes)) ? this.task.attention_mistakes : [])
          .map((m) => `${Number(m.surah_number)}:${Number(m.ayah_number)}`)
      );

      const chips = this.isSpecialAttention ? '' : this.verses.map((verse, index) => {
        const done = Number(this.state.verses[index]) >= 1;
        const hasMistake = mistakeKeys.has(verse.key);
        const current = index === active && !isFinal && !this.state.complete;
        return `
          <button type="button" class="hifz-verse-chip ${done ? 'is-done' : ''} ${hasMistake ? 'has-mistake' : ''} ${current ? 'is-active' : ''}"
                  data-verse-idx="${index}"
                  title="${hifzEsc(`${verse.surahName} · ${verse.surah}:${verse.ayah}`)}">
            ${index + 1}
            ${done ? '<span class="hifz-chip-check" aria-hidden="true">✓</span>' : (hasMistake ? '<span class="hifz-chip-warn" aria-hidden="true">!</span>' : '')}
          </button>`;
      }).join('');

      const attnReps = Math.max(0, Math.min(5, Number(this.state.attn_reps) || 0));
      const finalDone = this.isSpecialAttention
        ? !!this.state.complete
        : (Number(this.state.final_pass) >= 1 && !!this.state.complete);
      const finalActive = isFinal && !this.state.complete;
      const finalTitle = this.isSpecialAttention
        ? (hifzIsEnglish() ? '5x Consolidation Ladder' : 'التثبيت المتدرج ٥×')
        : (hifzIsEnglish() ? 'Tafsir & Lessons (Closing)' : 'التفسير والدروس (الختام)');
      const finalLabel = this.isSpecialAttention
        ? (hifzIsEnglish() ? `Mastery (${attnReps}/5)` : `التثبيت (${hifzFormatNum(attnReps)}/٥)`)
        : hifzT('hifz_final_pass_short', {}, 'الختام');
      const finalChip = `
        <button type="button" class="hifz-verse-chip is-final-chip ${finalDone ? 'is-done' : ''} ${finalActive ? 'is-active' : ''}"
                id="chip-final-pass"
                title="${hifzEsc(finalTitle)}">
          ${this.isSpecialAttention ? '🎓' : '📖'} ${hifzEsc(finalLabel)}
          ${finalDone ? '<span class="hifz-chip-check" aria-hidden="true">✓</span>' : ''}
        </button>`;

      const pillText = isAttnGate
        ? (hifzIsEnglish() ? `Ladder ${attnReps}/5` : `التثبيت ${hifzFormatNum(attnReps)}/٥`)
        : isTafsir
          ? (hifzIsEnglish() ? 'Tafsir & Lessons' : 'التفسير والدروس')
          : isFinal
            ? hifzT('hifz_stage_final_record', {}, 'التسجيل الختامي')
            : hifzT('hifz_verse_of', { current: active + 1, total }, `${active + 1} من ${total}`);

      return `
        <div class="hifz-rail-wrap hifz-studio-rail">
          <div class="hifz-rail-head">
            <span class="hifz-rail-title">${hifzEsc(hifzT('hifz_verse_rail_label', {}, 'آيات الصفحة'))}</span>
            <span class="hifz-rail-progress-pill">${stats.doneVerses}/${total} · ${hifzEsc(pillText)}</span>
          </div>
          <div class="hifz-rail-meter" aria-hidden="true"><span style="width: ${stats.percent}%;"></span></div>
          <div class="hifz-rail" id="hifz-verse-rail">${chips}${finalChip}</div>
        </div>`;
    },

    promptHtml(rangeVerses, isFinal) {
      const first = rangeVerses[0];
      const last = rangeVerses[rangeVerses.length - 1];
      const words = promptWords(first ? first.text : '', 5);

      let label = '';
      let rangeDesc = '';
      if (isFinal) {
        label = hifzT('hifz_final_record_prompt', {}, 'التسجيل الختامي: اقرأ الصفحة كاملة غيباً من أولها إلى آخرها.');
        rangeDesc = this.prevVerse
          ? `${hifzT('hifz_prev_page_verse_badge', {}, 'آخر آية من ص')} ${this.prevVerse.page} (${this.prevVerse.surahName} ${this.prevVerse.ayah}) ← ${hifzT('hifz_page_end_label', {}, 'نهاية الصفحة')}`
          : `${rangeVerses[0].surahName} ${rangeVerses[0].ayah} ← ${last.surahName} ${last.ayah}`;
      } else if (rangeVerses.length === 1) {
        label = hifzT('hifz_recite_prompt_single', {}, 'المطلوب تسميعه وتسجيله غيباً:');
        rangeDesc = `${first.surahName} · ${hifzT('page_ayah_word', {}, 'الآية')} ${first.ayah}`;
      } else {
        label = hifzT('hifz_recite_prompt_cumulative', {}, 'المطلوب تسميعه وتسجيله غيباً (ربط تراكمي):');
        const startLabel = first.isPrevPage
          ? `${hifzT('hifz_prev_page_verse_badge', {}, 'آخر آية من ص')} ${first.page} (${first.surahName} ${first.ayah})`
          : `${first.surahName} ${first.ayah}`;
        rangeDesc = `${startLabel} ← ${last.surahName} ${last.ayah}`;
      }

      return `
        <div class="consolidation-prompt hifz-prompt-card">
          <div class="hifz-prompt-head">
            <span class="consolidation-prompt-label">${hifzEsc(label)}</span>
            <span class="consolidation-chip hifz-range-chip">${hifzEsc(rangeDesc)}</span>
          </div>
          <div class="consolidation-prompt-words" dir="rtl">
            ${words.map((w) => `<span>${hifzEsc(w)}</span>`).join('')}
            ${words.length ? `<span class="hifz-prompt-ellipsis">…</span>` : ''}
          </div>
        </div>`;
    },

    recorderBoxHtml(rangeVerses) {
      const isEn = hifzIsEnglish();
      const isFinal = this.state.substage === 'final_recording' || this.state.substage === 'final_review';
      const targetVerse = this.verses[this.state.current] || (rangeVerses && rangeVerses[rangeVerses.length - 1]);
      const pillLabel = isFinal
        ? `${targetVerse ? targetVerse.surahName : ''} · ${isEn ? `Page ${this.page}` : `ص ${this.page}`}`.replace(/^ · /, '')
        : (targetVerse
          ? `${targetVerse.surahName} · ${isEn ? 'v.' : 'آية'} ${targetVerse.ayah}`
          : (isEn ? `Page ${this.page}` : `ص ${this.page}`));

      if (this.recording) {
        const pauseLabel = this.recordingPaused
          ? (isEn ? 'Resume' : 'متابعة التسجيل')
          : (isEn ? 'Pause' : 'إيقاف مؤقت');
        const statusText = this.recordingPaused ? (isEn ? 'Recording paused' : 'التسجيل متوقف مؤقتاً') : (isEn ? 'Live Recording' : 'جارٍ التسجيل المباشر');
        const stopLabel = hifzT('page_stop_recording', {}, 'إيقاف التسجيل وعرض الصفحة');
        const pauseNote = isEn ? 'Pause anytime during interruptions without losing progress.' : 'يمكنك الإيقاف المؤقت عند أي انشغال ثم المتابعة في نفس التسجيل';

        if (window.StudioRecorderUI && typeof StudioRecorderUI.renderActiveConsole === 'function') {
          const attnMaxSec = this.isSpecialAttention ? this.MAX_RECORDING_SECONDS : 0;
          const attnElapsed = this.getElapsedRecordingSeconds();
          const attnRemaining = attnMaxSec > 0 ? Math.max(0, attnMaxSec - attnElapsed) : 0;
          const attnLimitText = attnMaxSec > 0
            ? (isEn
                ? `⏱️ Limit: ${StudioRecorderUI.formatTimer(attnMaxSec)} · Remaining: ${StudioRecorderUI.formatTimer(attnRemaining)}`
                : `⏱️ الحد الأقصى: ${StudioRecorderUI.formatTimer(attnMaxSec)} · المتبقي: ${StudioRecorderUI.formatTimer(attnRemaining)}`)
            : '';
          return StudioRecorderUI.renderActiveConsole({
            paused: this.recordingPaused,
            elapsedSeconds: attnElapsed,
            maxSeconds: attnMaxSec,
            limitText: attnLimitText,
            statusText,
            pagePillText: pillLabel,
            pauseLabel,
            stopLabel,
            pauseNote,
            stopBtnId: 'btn-stop-record',
          });
        }

        // Self-contained fallback if StudioRecorderUI is unavailable — single stop button only.
        return `
          <div class="consolidation-recorder-box studio-recording-card">
            <div class="recorder-state recorder-state-active" style="align-items:center; text-align:center;">
              <div class="studio-card-top-pills">
                <div class="recording-pulse-badge" id="stage-recording-badge">
                  <span class="recording-dot"></span>
                  <span id="stage-recording-status-text">${hifzEsc(statusText)}</span>
                </div>
                <span class="studio-page-pill">${hifzEsc(pillLabel)}</span>
              </div>
              <div class="recording-timer" id="stage-recording-timer">00:00</div>
              <div class="recording-dual-controls">
                <button type="button" class="btn btn-danger btn-stop-record" id="btn-stop-record">
                  ⏹️ ${hifzEsc(stopLabel)}
                </button>
              </div>
            </div>
          </div>`;
      }

      if (this.recordingPending) {
        return `
          <div class="consolidation-recorder-box studio-ready-card hifz-pending-card">
            <div class="recorder-state recorder-state-idle" style="align-items: center; text-align: center; width:100%;">
              <div class="studio-card-top-pills">
                <span class="studio-page-pill">${hifzEsc(pillLabel)}</span>
              </div>
              <div class="consolidation-spinner" aria-hidden="true"></div>
              <h2 class="studio-ready-title">${hifzEsc(hifzT('page_mic_requesting', {}, 'جارٍ تجهيز الميكروفون…'))}</h2>
              <p class="hint studio-ready-hint">${hifzEsc(isEn ? 'Allow microphone permission in your browser prompt to start recording.' : 'اسمح بإذن الميكروفون في نافذة المتصفح لبدء التسجيل.')}</p>
              <div class="consolidation-actions studio-ready-actions">
                <button type="button" class="btn btn-ghost studio-reveal-btn" id="btn-reveal-direct">
                  📖 ${hifzEsc(hifzT('page_reveal_without_record', {}, 'كشف الآيات مباشرة بدون تسجيل'))}
                </button>
              </div>
            </div>
          </div>`;
      }

      if (this.state.substage === 'recording' || this.state.substage === 'final_recording') {
        const title = isFinal ? (isEn ? 'Final Page Recitation' : 'التسجيل الختامي للصفحة') : (isEn ? 'Recite From Memory' : 'تسميع التلاوة غيباً');
        const hint = hifzT('hifz_record_hint', {}, 'اقرأ من ذاكرتك أثناء التسجيل، ثم أوقف التسجيل لتستمع لتلاوتك وتقارنها بالمصحف.');
        const startBtnHtml = `
          <button type="button" class="btn btn-primary btn-record-main" id="btn-start-record">
            🎙️ ${hifzEsc(hifzT('page_start_recording', {}, 'ابدأ تسجيل التلاوة الآن'))}
          </button>`;
        const revealBtnHtml = `
          <button type="button" class="btn btn-ghost studio-reveal-btn" id="btn-reveal-direct">
            📖 ${hifzEsc(hifzT('page_reveal_without_record', {}, 'كشف الآيات مباشرة بدون تسجيل'))}
          </button>`;

        if (window.StudioRecorderUI && typeof StudioRecorderUI.renderIdleConsole === 'function') {
          return StudioRecorderUI.renderIdleConsole({
            topPillsHtml: `<span class="studio-page-pill">${hifzEsc(pillLabel)}</span>`,
            title,
            hint,
            startBtnHtml,
            revealBtnHtml,
          });
        }

        return `
          <div class="consolidation-recorder-box studio-ready-card">
            <div class="recorder-state recorder-state-idle" style="align-items:center; text-align:center; width:100%;">
              <div class="studio-card-top-pills"><span class="studio-page-pill">${hifzEsc(pillLabel)}</span></div>
              <h2 class="studio-ready-title">${hifzEsc(title)}</h2>
              <p class="hint studio-ready-hint">${hifzEsc(hint)}</p>
              <div class="consolidation-actions studio-ready-actions">${startBtnHtml}${revealBtnHtml}</div>
            </div>
          </div>`;
      }

      // substage === 'review' or 'final_review'
      const subActionsHtml = `
        <button type="button" class="btn btn-ghost btn-sm" id="btn-rerecord">
          🔄 ${hifzEsc(hifzT('page_rerecord', {}, 'إعادة التسجيل'))}
        </button>
        <button type="button" class="btn btn-ghost btn-sm${this.playing ? ' hidden' : ''}" id="btn-qari-audio">
          🔊 ${hifzEsc(hifzT('page_listen_qari', {}, 'استمع للقارئ (مشاري العفاسي)'))}
        </button>
        <button type="button" class="btn btn-ghost btn-sm${!this.playing ? ' hidden' : ''}" id="btn-stop-qari">
          ⏹️ ${hifzEsc(hifzT('page_stop_qari', {}, 'إيقاف تلاوة القارئ'))}
        </button>`;

      if (window.StudioRecorderUI && typeof StudioRecorderUI.renderPlaybackCard === 'function') {
        const isEnAudit = hifzIsEnglish();
        const autoStopBannerHtml = (this.autoStoppedAtLimit && this.isSpecialAttention)
          ? `<div class="studio-autostop-banner" role="status">
               <span class="studio-autostop-icon">⏱️</span>
               <div class="studio-autostop-copy">
                 <strong>${isEnAudit ? 'Time limit reached (02:15)' : 'انتهى الحد الزمني للمحاولة (٠٢:١٥)'}</strong>
                 <span>${isEnAudit
                   ? 'Recording stopped automatically — listen and audit with the Mushaf below.'
                   : 'تم إيقاف التسجيل تلقائياً — استمع وطابق مع المصحف أدناه.'}</span>
               </div>
             </div>`
          : '';
        return autoStopBannerHtml + StudioRecorderUI.renderPlaybackCard({
          title: hifzT('page_my_recording_label', {}, 'تسجيل تلاوتك:'),
          url: this.recordedAudioUrl,
          audioId: 'recorded-audio',
          playbackRate: this.playbackRate || 1,
          speedAttr: 'data-stage-speed',
          subActionsHtml,
          noticeText: hifzT('hifz_review_listen_hint', {}, 'استمع لتسجيلك وقارنه بنص المصحف أدناه لكشف أي خطأ أو سقط:'),
        });
      }

      return `
        <div class="consolidation-recorder-box">
          <div class="playback-sub-actions" style="display:flex; gap:0.5rem; flex-wrap:wrap;">${subActionsHtml}</div>
        </div>`;
    },

    mushafRangeHtml(rangeVerses) {
      const isEn = hifzIsEnglish();
      const isFinal = this.state.substage === 'final_recording' || this.state.substage === 'final_review';
      const targetVerse = this.verses[this.state.current];

      return `
        <div id="recitation-page" class="consolidation-page-text hifz-audit-mushaf" dir="rtl">
          ${rangeVerses.map((v) => {
            const isPrev = !!v.isPrevPage;
            const isTarget = !isFinal && !isPrev && targetVerse && v.key === targetVerse.key;
            const refTitle = isPrev
              ? `${hifzT('hifz_prev_page_verse_badge', {}, 'آخر آية من الصفحة السابقة')} (ص ${v.page}) • ${v.surahName} ${typeof formatWaqfArabicLabel === 'function' ? formatWaqfArabicLabel(v, hifzFormatNum, false) : `${hifzT('page_ayah_word', {}, 'آية')} ${v.ayah}`}`
              : `${v.surahName} • ${typeof formatWaqfArabicLabel === 'function' ? formatWaqfArabicLabel(v, hifzFormatNum, false) : `${hifzT('page_ayah_word', {}, 'آية')} ${v.ayah}`}`;
            return `
              <div class="consolidation-ayah ${isPrev ? 'is-prev-page-ayah' : ''} ${isTarget ? 'is-target-ayah' : ''}" data-ayah-key="${hifzEsc(v.key)}">
                <div class="hifz-audit-ayah-head">
                  <div class="consolidation-ayah-ref" style="${isPrev ? 'color: #b45309; font-weight: 700;' : ''}">
                    ${isPrev ? '🏷️ ' : ''}${hifzEsc(refTitle)}
                  </div>
                  ${isTarget ? `<span class="hifz-target-badge">✨ ${hifzEsc(isEn ? 'New Ayah' : 'الآية الجديدة')}</span>` : ''}
                </div>
                <p>${hifzEsc(v.text || '…')} <span class="hifz-ayah-end">﴿${hifzFormatNum(v.ayah)}﴾</span></p>
              </div>`;
          }).join('')}
        </div>`;
    },

    actionsHtml() {
      // During active or pending recording, keep the UI 100% focused on the
      // single Stop/Pause controls in StudioRecorderUI — zero duplicate red buttons
      // and no Mushaf-peek temptation mid-recitation.
      if (this.recording || this.recordingPending) {
        return '';
      }

      const substage = this.state.substage;
      const total = this.verses.length;
      const current = this.state.current;

      if (substage === 'final_tafsir') {
        return `
          <div class="stage-actions is-sticky hifz-actions hifz-studio-dock">
            <div class="hifz-sub-actions">
              <button type="button" id="btn-focus" class="btn btn-ghost btn-focus-toggle stage-icon-btn" title="${hifzEsc(hifzT('focus_mode_title', {}, 'التركيز'))}">
                <span class="focus-enter-label">🎯 ${hifzEsc(hifzT('focus_mode', {}, 'التركيز'))}</span>
                <span class="focus-exit-label">✅ ${hifzEsc(hifzT('focus_exit', {}, 'خروج'))}</span>
              </button>
              <button type="button" id="btn-view-mushaf" class="btn-mushaf-view stage-icon-btn" title="${hifzEsc(hifzT('btn_view_mushaf', {}, 'عرض المصحف'))}">
                ${hifzEsc(hifzT('btn_view_mushaf', {}, '📖 المصحف'))}
              </button>
              <button type="button" id="btn-open-mistake" class="btn hifz-mistake-btn stage-icon-btn" title="${hifzEsc(hifzT('btn_open_mistake', {}, 'تسجيل خطأ'))}">
                ${hifzEsc(hifzT('btn_open_mistake', {}, '🔴 تسجيل خطأ'))}
              </button>
            </div>
          </div>`;
      }

      let primaryBtn = '';
      if (substage === 'memorize') {
        primaryBtn = `
          <button type="button" id="btn-primary-memorized" class="btn btn-success hifz-main-action">
            🎙️ ${hifzEsc(hifzT('hifz_btn_memorized_record', {}, 'أتممت الحفظ — تسجيل التلاوة'))}
          </button>`;
      } else if (substage === 'review') {
        if (current < total - 1) {
          primaryBtn = `
            <button type="button" id="btn-next-verse" class="btn btn-primary hifz-main-action">
              ${hifzEsc(hifzT('hifz_btn_next_verse', {}, 'الانتقال إلى الآية التالية ←'))}
            </button>`;
        } else {
          const toFinalLabel = this.isSpecialAttention
            ? (hifzIsEnglish() ? 'Proceed to 5x Consolidation Ladder ←' : 'الانتقال إلى التثبيت المتدرج (٥×) ←')
            : (hifzIsEnglish()
              ? 'Proceed to Tafsir & Lessons (Closing) ←'
              : 'الانتقال إلى التفسير والدروس (الختام) ←');
          primaryBtn = `
            <button type="button" id="btn-to-final-pass" class="btn btn-primary hifz-main-action">
              ${hifzEsc(toFinalLabel)}
            </button>`;
        }
      } else if (substage === 'attention_ladder') {
        const attnReps = Math.max(0, Math.min(5, Number(this.state.attn_reps) || 0));
        primaryBtn = `
          <button type="button" id="btn-attn-run-done" class="btn btn-success hifz-main-action">
            ✓ ${hifzEsc(hifzIsEnglish()
              ? `Completed Off-Head Run (${attnReps + 1}/5)`
              : `أتممت تسميع الصفحة غيباً — اعتماد الجولة (${hifzFormatNum(attnReps + 1)}/٥)`)}
          </button>`;
      } else if (substage === 'final_review') {
        if (this.isSpecialAttention) {
          const attnReps = Math.max(0, Math.min(5, Number(this.state.attn_reps) || 0));
          const passLabel = hifzIsEnglish()
            ? `Clean Recitation — Pass Run ${Math.min(5, attnReps + 1)}/5 ✓`
            : `تلاوة متقنة بلا أخطاء — اعتماد الجولة (${hifzFormatNum(Math.min(5, attnReps + 1))}/٥) ✓`;
          const retryLabel = hifzIsEnglish()
            ? 'Needs Correction — Re-record Run 🔄'
            : 'تحتاج تصحيحاً — إعادة تسجيل الجولة 🔄';
          primaryBtn = `
            <div class="attn-audit-decision-row">
              <button type="button" id="btn-attn-audit-pass" class="btn btn-success hifz-main-action">
                ${hifzEsc(passLabel)}
              </button>
              <button type="button" id="btn-attn-audit-retry" class="btn btn-ghost hifz-main-action attn-audit-retry-btn">
                ${hifzEsc(retryLabel)}
              </button>
            </div>`;
        } else {
          primaryBtn = `
            <button type="button" id="btn-complete-page" class="btn btn-success hifz-main-action">
              ✓ ${hifzEsc(hifzT('hifz_mark_page_done_btn', {}, 'إتمام حفظ الصفحة وتثبيتها'))}
            </button>`;
        }
      } else if (substage === 'complete') {
        primaryBtn = `
          <button type="button" id="btn-complete-page" class="btn btn-success hifz-main-action">
            ✓ ${hifzEsc(hifzT('hifz_mark_page_done_btn', {}, 'إتمام حفظ الصفحة وتثبيتها'))}
          </button>`;
      }

      return `
        <div class="stage-actions is-sticky hifz-actions hifz-studio-dock">
          ${primaryBtn ? `<div class="stage-primary-actions">${primaryBtn}</div>` : ''}
          <div class="hifz-sub-actions">
            <button type="button" id="btn-mark-page-done" class="btn btn-ghost stage-icon-btn" title="${hifzEsc(hifzT('hifz_mark_page_done', {}, 'تسجيل إتمام الصفحة مباشرة'))}">
              ✓ ${hifzEsc(hifzT('hifz_mark_page_done', {}, 'إتمام الصفحة مباشرة'))}
            </button>
            <button type="button" id="btn-focus" class="btn btn-ghost btn-focus-toggle stage-icon-btn" title="${hifzEsc(hifzT('focus_mode_title', {}, 'التركيز'))}">
              <span class="focus-enter-label">🎯 ${hifzEsc(hifzT('focus_mode', {}, 'التركيز'))}</span>
              <span class="focus-exit-label">✅ ${hifzEsc(hifzT('focus_exit', {}, 'خروج'))}</span>
            </button>
            ${this.isSpecialAttention ? '' : `
            <button type="button" id="btn-view-mushaf" class="btn-mushaf-view stage-icon-btn" title="${hifzEsc(hifzT('btn_view_mushaf', {}, 'عرض المصحف'))}">
              ${hifzEsc(hifzT('btn_view_mushaf', {}, '📖 المصحف'))}
            </button>
            <button type="button" id="btn-open-mistake" class="btn hifz-mistake-btn stage-icon-btn" title="${hifzEsc(hifzT('btn_open_mistake', {}, 'تسجيل خطأ'))}">
              ${hifzEsc(hifzT('btn_open_mistake', {}, '🔴 تسجيل خطأ'))}
            </button>`}
          </div>
        </div>`;
    },

    getPreviousContextVerse() {
      if (!this.state) return null;
      if (this.state.current > 0) {
        return this.verses[this.state.current - 1] || null;
      }
      return this.prevVerse || null;
    },

    togglePrevHint() {
      this.prevHintOpen = !this.prevHintOpen;
      const card = document.getElementById('hifz-prev-link-card');
      const body = document.getElementById('hifz-prev-link-body');
      const btn = document.getElementById('hifz-prev-link-toggle');
      const actionLabel = document.getElementById('hifz-prev-link-action-label');
      if (card) card.classList.toggle('is-open', this.prevHintOpen);
      if (body) body.classList.toggle('hidden', !this.prevHintOpen);
      if (btn) btn.setAttribute('aria-expanded', this.prevHintOpen ? 'true' : 'false');
      if (actionLabel) {
        actionLabel.textContent = this.prevHintOpen
          ? (hifzIsEnglish() ? 'Hide' : 'إخفاء')
          : (hifzIsEnglish() ? 'Show hint' : 'إظهار التلميح');
      }
    },

    stageMemorizeHtml() {
      const isEn = hifzIsEnglish();
      const verse = this.verses[this.state.current];
      const isFirst = this.state.current === 0;
      const prevCtx = this.getPreviousContextVerse();
      const title = `${verse.surahName} · ${hifzT('page_ayah_word', {}, 'الآية')} ${verse.ayah}`;
      const hint = isFirst
        ? hifzT('hifz_verse1_hint', {}, 'اقرأ الآية الأولى وتدبر معناها من التفسير المختصر أدناه واحفظها. عند الانتهاء، اضغط على زر التسجيل أسفل الشاشة لتسميعها غيباً.')
        : hifzT('hifz_verse_next_hint', {}, 'احفظ الآية الجديدة وتدبر معناها من التفسير المختصر، ثم ستسجل رابطاً من آخر آية في الصفحة السابقة حتى هذه الآية.');

      const tafsirEntry = this.tafsir && this.tafsir[verse.key];
      const tafsirText = tafsirEntry
        ? (isEn ? (tafsirEntry.en || tafsirEntry.ar) : (tafsirEntry.ar || tafsirEntry.en))
        : '';
      const tafsirUnavailable = isEn
        ? 'Brief tafsir is not available for this ayah right now.'
        : 'التفسير المختصر غير متاح لهذه الآية حالياً.';

      if (!tafsirText && this.tafsirLoadedPage !== this.page) {
        const reqPage = this.page;
        const reqKey = verse.key;
        setTimeout(() => {
          this.loadTafsir(reqPage).then(() => {
            if (this.page !== reqPage) return;
            const entry = this.tafsir && this.tafsir[reqKey];
            const txt = entry ? (hifzIsEnglish() ? (entry.en || entry.ar) : (entry.ar || entry.en)) : '';
            const el = document.getElementById('hifz-tafsir-text');
            if (el) el.textContent = txt || (hifzIsEnglish() ? 'Brief tafsir is not available for this ayah right now.' : 'التفسير المختصر غير متاح لهذه الآية حالياً.');
          }).catch(() => {
            const el = document.getElementById('hifz-tafsir-text');
            if (el) el.textContent = hifzIsEnglish() ? 'Brief tafsir is not available for this ayah right now.' : 'التفسير المختصر غير متاح لهذه الآية حالياً.';
          });
        }, 50);
      }

      const listenLabel = this.playing
        ? hifzT('page_stop_audio', {}, 'إيقاف الاستماع')
        : hifzT('hifz_play_verse', {}, 'استماع');
      const toggleLabel = this.textHidden
        ? hifzT('hifz_show_text', {}, 'إظهار النص')
        : hifzT('hifz_hide_text', {}, 'إخفاء للاختبار');

      const linkChainText = !isFirst && this.prevVerse
        ? (isEn
          ? `Cumulative link next: recite from p.${this.prevVerse.page} (${this.prevVerse.surahName} ${this.prevVerse.ayah}) through this ayah.`
          : `الربط التراكمي التالي: ستُسمّع غيباً من آخر آية في ص ${this.prevVerse.page} (${this.prevVerse.surahName} ${this.prevVerse.ayah}) حتى هذه الآية.`)
        : '';

      const prevLinkTitle = isEn ? 'Link with Previous Ayah' : 'الربط مع الآية السابقة';
      const prevLinkRef = prevCtx
        ? (prevCtx.isPrevPage
          ? (isEn ? `Last ayah of p.${prevCtx.page} · ${prevCtx.surahName} ${prevCtx.ayah}` : `آخر آية من ص ${prevCtx.page} · ${prevCtx.surahName} ${prevCtx.ayah}`)
          : `${prevCtx.surahName} · ${hifzT('page_ayah_word', {}, 'الآية')} ${prevCtx.ayah}`)
        : '';
      const prevLinkActionText = this.prevHintOpen
        ? (isEn ? 'Hide' : 'إخفاء')
        : (isEn ? 'Show hint' : 'إظهار التلميح');
      const prevLinkPlayText = isEn ? 'Listen link' : 'استماع للربط';

      const prevLinkCardHtml = prevCtx ? `
        <div class="hifz-prev-link-card ${this.prevHintOpen ? 'is-open' : ''}" id="hifz-prev-link-card">
          <button type="button" class="hifz-prev-link-toggle" id="hifz-prev-link-toggle" aria-expanded="${this.prevHintOpen ? 'true' : 'false'}">
            <div class="hifz-prev-link-title-wrap">
              <span class="hifz-prev-link-badge">🔗 ${hifzEsc(prevLinkTitle)}</span>
              <span class="hifz-prev-link-ref">${hifzEsc(prevLinkRef)}</span>
            </div>
            <span class="hifz-prev-link-action">
              <span id="hifz-prev-link-action-label">${hifzEsc(prevLinkActionText)}</span>
              <span class="hifz-prev-link-chevron" aria-hidden="true">▾</span>
            </span>
          </button>
          <div class="hifz-prev-link-body${this.prevHintOpen ? '' : ' hidden'}" id="hifz-prev-link-body" dir="rtl">
            <p class="hifz-prev-link-text">
              ${hifzEsc(prevCtx.text || '…')} <span class="hifz-ayah-end">﴿${hifzFormatNum(prevCtx.ayah)}﴾</span>
            </p>
            <div class="hifz-prev-link-foot" dir="${isEn ? 'ltr' : 'rtl'}">
              <span class="hifz-prev-link-note">${hifzEsc(isEn ? 'Connect the ending of this ayah to the start of your new ayah below.' : 'اربط خاتمة هذه الآية ببداية الآية الجديدة أدناه.')}</span>
              <button type="button" class="btn btn-ghost btn-sm hifz-tool-pill" id="hifz-play-prev">
                🔊 <span>${hifzEsc(prevLinkPlayText)}</span>
              </button>
            </div>
          </div>
        </div>` : '';

      return `
        <section class="consolidation-stage hifz-studio-stage is-memorize">
          <div class="hifz-stage-banner">
            <div class="hifz-stage-title-wrap">
              <span class="hifz-stage-kicker">${hifzEsc(isEn ? 'Ayah Focus' : 'التركيز على الآية')}</span>
              <h2>${hifzEsc(title)}</h2>
              <p class="hint">${hifzEsc(hint)}</p>
            </div>
            <div class="hifz-verse-tools">
              <button type="button" id="hifz-play-single" class="btn btn-ghost btn-sm hifz-tool-pill${this.playing ? ' is-playing' : ''}" title="${hifzEsc(listenLabel)}">
                ${this.playing ? '⏹️' : '🔊'} <span>${hifzEsc(listenLabel)}</span>
              </button>
              <button type="button" id="hifz-toggle-text" class="btn btn-ghost btn-sm hifz-tool-pill${this.textHidden ? ' is-active' : ''}">
                👁️ <span>${hifzEsc(toggleLabel)}</span>
              </button>
            </div>
          </div>

          ${prevLinkCardHtml}

          <div class="hifz-ayah-showcase${this.playing ? ' is-playing' : ''}" dir="rtl">
            <div class="hifz-ayah-ornament" aria-hidden="true">
              <span>${hifzEsc(verse.isWaqfSegment && typeof formatWaqfArabicLabel === 'function' ? `${verse.surahName} · ${formatWaqfArabicLabel(verse, hifzFormatNum, false)}` : `${verse.surahName} · ﴿${hifzFormatNum(verse.ayah)}﴾`)}</span>
            </div>
            <p class="hifz-verse-text ${this.textHidden ? 'is-hidden' : ''}" id="hifz-verse-text">
              ${hifzEsc(verse.text || '…')} <span class="hifz-ayah-end">﴿${hifzFormatNum(verse.ayah)}﴾</span>
            </p>
            ${this.textHidden ? `
              <div class="hifz-hidden-cue">${hifzEsc(isEn ? 'Tap blurred text to reveal' : 'انقر على النص المظلل لإظهار الآية')}</div>
            ` : ''}
            ${linkChainText ? `
              <div class="hifz-link-cue" dir="${isEn ? 'ltr' : 'rtl'}">
                <span aria-hidden="true">🔗</span>
                <span>${hifzEsc(linkChainText)}</span>
              </div>
            ` : ''}
          </div>

          <!-- Mukhtasar Tafsir Card -->
          <div class="hifz-tafsir-card" dir="rtl">
            <div class="hifz-tafsir-header">
              <span class="hifz-tafsir-title">📖 ${hifzEsc(hifzT('hifz_mukhtasar_tafsir_title', {}, 'المختصر في التفسير'))}</span>
              <span class="hifz-tafsir-ref">${hifzEsc(verse.surahName)} • ${hifzEsc(hifzT('page_ayah_word', {}, 'الآية'))} ${verse.ayah}</span>
            </div>
            <div class="hifz-tafsir-body">
              <p class="hifz-tafsir-text" id="hifz-tafsir-text">${hifzEsc(tafsirText || (this.tafsirLoadedPage === this.page ? tafsirUnavailable : hifzT('hifz_tafsir_loading', {}, 'جاري تحميل التفسير…')))}</p>
            </div>
            <div class="hifz-tafsir-footer">
              <span class="hifz-tafsir-source">${hifzEsc(hifzT('hifz_mukhtasar_source', {}, 'مركز تفسير للدراسات القرآنية'))}</span>
            </div>
          </div>
        </section>`;
    },

    stageTafsirHtml() {
      const isEn = hifzIsEnglish();
      const tafsirReady = this.tafsirLoadedPage === this.page;
      const unavailable = isEn
        ? 'Brief tafsir is not available for this ayah right now.'
        : 'التفسير المختصر غير متاح لهذه الآية حالياً.';

      if (!tafsirReady) {
        const reqPage = this.page;
        setTimeout(() => {
          this.loadTafsir(reqPage).then(() => {
            if (this.page !== reqPage) return;
            const en = hifzIsEnglish();
            const fallbackMsg = en
              ? 'Brief tafsir is not available for this ayah right now.'
              : 'التفسير المختصر غير متاح لهذه الآية حالياً.';
            this.verses.forEach((v, idx) => {
              const pEl = document.querySelector(`[data-final-tafsir-idx="${idx}"]`);
              if (!pEl) return;
              const entry = this.tafsir && this.tafsir[v.key];
              const txt = entry ? (en ? (entry.en || entry.ar) : (entry.ar || entry.en)) : '';
              pEl.textContent = txt || fallbackMsg;
            });
          }).catch(() => {});
        }, 50);
      }

      const rows = this.verses.map((verse, index) => {
        const entry = this.tafsir && this.tafsir[verse.key];
        const tafsirText = entry
          ? (isEn ? (entry.en || entry.ar) : (entry.ar || entry.en))
          : '';
        return `
          <article class="hifz-final-ayah-card" id="hifz-final-ayah-${index}" dir="rtl">
            <div class="hifz-final-ayah-head">
              <span class="hifz-final-ayah-ref">${hifzEsc(verse.surahName)} • ${hifzEsc(hifzT('page_ayah_word', {}, 'الآية'))} ${hifzFormatNum(verse.ayah)}</span>
              <button type="button" class="btn btn-ghost btn-sm hifz-tool-pill" data-final-listen="${index}">
                🔊 ${hifzEsc(isEn ? 'Listen' : 'استماع')}
              </button>
            </div>
            <p class="hifz-final-verse-text">${hifzEsc(verse.text || '…')} <span class="hifz-ayah-end">﴿${hifzFormatNum(verse.ayah)}﴾</span></p>
            <div class="hifz-final-tafsir-text">
              <span class="hifz-final-tafsir-label">📖 ${hifzEsc(hifzT('hifz_mukhtasar_tafsir_title', {}, 'المختصر في التفسير'))}</span>
              <p data-final-tafsir-idx="${index}">${hifzEsc(tafsirText || (tafsirReady ? unavailable : hifzT('hifz_tafsir_loading', {}, 'جاري تحميل التفسير…')))}</p>
            </div>
          </article>`;
      }).join('');

      return `
        <section class="consolidation-stage hifz-studio-stage hifz-final-tafsir-stage is-tafsir">
          <div class="hifz-stage-banner">
            <div class="hifz-stage-title-wrap">
              <span class="hifz-stage-kicker is-tafsir">📖 ${hifzEsc(isEn ? 'Closing Gate' : 'مرحلة الختام')}</span>
              <h2>${hifzEsc(isEn ? 'Read the page tafsir to close the page' : 'اقرأ تفسير الصفحة كاملة لإتمام الختام')}</h2>
              <p class="hint">${hifzEsc(isEn
                ? 'Read the tafsir of every ayah while recalling your memorization, then finish the gate to complete the page.'
                : 'اقرأ تفسير كل آية من آيات الصفحة مع استحضار حفظك، ثم أنهِ الختام لإتمام الصفحة.')}</p>
            </div>
          </div>

          <div class="hifz-final-ayah-list" dir="rtl">${rows}</div>

          <div class="hifz-final-lessons-foot" dir="rtl" style="justify-content:center">
            <button type="button" id="btn-finalize-tafsir" class="btn btn-success hifz-main-action">
              ✓ ${hifzEsc(isEn ? 'Finish Tafsir & Complete Page' : 'أتممت قراءة التفسير — إتمام الصفحة')}
            </button>
          </div>
        </section>`;
    },

    attentionLadderMeterHtml() {
      const isEn = hifzIsEnglish();
      const attnReps = Math.max(0, Math.min(5, Number(this.state.attn_reps) || 0));
      const nodes = [1, 2, 3, 4, 5].map((num) => {
        const done = num <= attnReps;
        const active = num === attnReps + 1;
        const isAudio = num >= 4;
        const cls = done ? 'is-done' : (active ? 'is-active' : '');
        const subLabel = isAudio
          ? (isEn ? 'Audio' : 'تسجيل')
          : (isEn ? 'Oral' : 'غيب');
        return `
          <div class="attn-ladder-step ${cls} ${isAudio ? 'is-audio' : ''}">
            <span class="attn-ladder-badge">${done ? '✓' : (isAudio ? '🎙️' : hifzFormatNum(num))}</span>
            <span class="attn-ladder-num">${hifzEsc(isEn ? `Run ${num}` : `جولة ${hifzFormatNum(num)}`)}</span>
            <span class="attn-ladder-kind">${hifzEsc(subLabel)}</span>
          </div>`;
      }).join('<span class="attn-ladder-line" aria-hidden="true"></span>');

      return `
        <div class="attn-ladder-meter" dir="rtl">
          <div class="attn-ladder-meter-head">
            <strong>🪜 ${hifzEsc(isEn ? '5-Run Off-Head Consolidation Ladder' : 'سُلّم التثبيت المتدرج (٥ جولات غيبيّة)')}</strong>
            <span>${hifzEsc(isEn ? `${attnReps}/5 completed` : `أُنجز ${hifzFormatNum(attnReps)} من ٥`)}</span>
          </div>
          <div class="attn-ladder-steps">${nodes}</div>
          <p class="attn-ladder-caption">
            ${hifzEsc(attnReps < 3
              ? (isEn
                ? 'Runs 1–3: Recite the entire page off-head silently or aloud, then confirm each run.'
                : 'الجولات ١ إلى ٣: سمّع الصفحة كاملة من حفظك غيباً من أولها لآخرها ثم اعتمد كل جولة.')
              : (isEn
                ? 'Runs 4–5: Record a clean off-head whole-page recitation and audit it before passing.'
                : 'الجولتان ٤ و ٥: سجّل الصفحة كاملة صوتياً غيباً وطابقها؛ ولا تُعتمد الجولة إلا إذا كانت متقنة بلا أخطاء.'))}
          </p>
        </div>`;
    },

    stageAttentionLadderHtml() {
      const isEn = hifzIsEnglish();
      const first = this.verses[0];
      const last = this.verses[this.verses.length - 1];
      const cueWords = promptWords(first ? first.text : '', 6).join(' ');
      const attnReps = Math.max(0, Math.min(5, Number(this.state.attn_reps) || 0));
      const runNum = Math.min(5, attnReps + 1);
      const startRef = this.prevVerse
        ? (isEn
          ? `p.${this.prevVerse.page} (${this.prevVerse.surahName} ${this.prevVerse.ayah}) ➔ end of p.${this.page}`
          : `من آخر ص ${hifzFormatNum(this.prevVerse.page)} (${this.prevVerse.surahName} ${hifzFormatNum(this.prevVerse.ayah)}) ➔ نهاية ص ${hifzFormatNum(this.page)}`)
        : `${first ? first.surahName : ''} ${first ? hifzFormatNum(first.ayah) : ''} ➔ ${last ? hifzFormatNum(last.ayah) : ''}`;

      return `
        <section class="consolidation-stage hifz-studio-stage is-attention-ladder">
          <div class="hifz-stage-banner">
            <div class="hifz-stage-title-wrap">
              <span class="hifz-stage-kicker is-tafsir">🪜 ${hifzEsc(isEn ? `Stage 2 · Run ${runNum} of 5` : `المرحلة ٢ · جولة ${hifzFormatNum(runNum)} من ٥`)}</span>
              <h2>${hifzEsc(isEn ? 'Whole-Page Off-Head Consolidation' : 'التثبيت الغيبي المتواصل للصفحة كاملة')}</h2>
              <p class="hint">${hifzEsc(isEn
                ? 'Recite the whole page smoothly off-head from memory without looking. Peek or listen only if stuck.'
                : 'اقرأ الصفحة كاملة متصلةً من حفظك غيباً دون النظر للنص، واكشف النص أو استمع فقط عند الضرورة.')}</p>
            </div>
          </div>

          ${this.attentionLadderMeterHtml()}

          <div class="attn-ladder-cue-card" dir="rtl">
            <div class="attn-ladder-cue-head">
              <span class="attn-ladder-range">${hifzEsc(startRef)}</span>
              <div class="attn-ladder-tools">
                <button type="button" id="btn-attn-listen-all" class="btn btn-ghost btn-sm hifz-tool-pill">
                  ${this.playing ? '⏹️' : '🔊'} <span>${hifzEsc(this.playing ? (isEn ? 'Stop Audio' : 'إيقاف القارئ') : (isEn ? 'Listen Page' : 'سماع الصفحة'))}</span>
                </button>
                <button type="button" id="btn-attn-peek-text" class="btn btn-ghost btn-sm hifz-tool-pill">
                  👁️ <span>${hifzEsc(this.ladderPeekOpen ? (isEn ? 'Hide Text' : 'إخفاء المصحف') : (isEn ? 'Quick Peek' : 'كشف للمراجعة'))}</span>
                </button>
                <button type="button" id="btn-attn-record-run" class="btn btn-ghost btn-sm hifz-tool-pill">
                  🎙️ <span>${hifzEsc(isEn ? 'Record This Run' : 'تسجيل هذه الجولة')}</span>
                </button>
              </div>
            </div>
            <p class="attn-ladder-start-cue" dir="rtl">${hifzEsc(cueWords)} …</p>
            ${this.ladderPeekOpen ? `<div class="attn-ladder-peek-wrap">${this.mushafRangeHtml(this.verses)}</div>` : ''}
          </div>
        </section>`;
    },

    stageRecitingOrReviewHtml() {
      const rangeVerses = this.getRecitedRange();
      const isFinal = this.state.substage === 'final_recording' || this.state.substage === 'final_review';
      const isReview = this.state.substage === 'review' || this.state.substage === 'final_review';
      const attnReps = Math.max(0, Math.min(5, Number(this.state.attn_reps) || 0));
      const attnRunNum = Math.min(5, attnReps + 1);

      let stageTitle = '';
      let stageHint = '';
      if (isFinal && this.isSpecialAttention) {
        const isEn = hifzIsEnglish();
        stageTitle = isReview
          ? (isEn ? `Audit Run ${attnRunNum}/5 — Listen & Verify` : `مراجعة الجولة ${hifzFormatNum(attnRunNum)} من ٥ ومطابقتها`)
          : (isEn ? `Recorded Consolidation Run ${attnRunNum}/5` : `التسجيل الصوتي المتقن — جولة ${hifzFormatNum(attnRunNum)} من ٥`);
        stageHint = isReview
          ? (isEn
            ? 'Listen carefully while following the Mushaf. Pass only if the entire page was clean without hesitation.'
            : 'استمع لتسجيلك مع متابعة المصحف بدقة؛ ولا تعتمد الجولة إلا إذا كانت متقنة بلا سقط أو خطأ.')
          : (isEn
            ? 'Recite the entire page off-head without pausing or looking, then audit your recording.'
            : 'سمّع الصفحة كاملة غيباً بتلاوة متصلة متزنة، ثم استمع للتسجيل لتقييم إتقانك.');
      } else if (isFinal) {
        stageTitle = isReview
          ? hifzT('hifz_final_review_title', {}, 'الاستماع الختامي للصفحة ومراجعتها')
          : hifzT('hifz_stage_final_record', {}, 'التسجيل الختامي للصفحة كاملة');
        stageHint = isReview
          ? hifzT('hifz_final_review_hint', {}, 'استمع لتسجيل الصفحة كاملة وقارنها بالمصحف، ثم أتمم حفظ الصفحة.')
          : hifzT('hifz_final_record_hint', {}, 'سجّل الصفحة كاملة غيباً من أولها إلى آخرها.');
      } else {
        stageTitle = isReview
          ? hifzT('hifz_stage_review_title', {}, 'المراجعة والاستماع لتسجيلك')
          : hifzT('hifz_stage_record_title', {}, 'تسجيل التلاوة غيباً');
        stageHint = isReview
          ? hifzT('hifz_review_hint', {}, 'استمع إلى تسجيلك وأنت تنظر في المصحف لكشف أي خطأ.')
          : hifzT('hifz_record_hint', {}, 'اقرأ من ذاكرتك أثناء التسجيل، ثم أوقف التسجيل لتستمع لتلاوتك وتقارنها بالمصحف.');
      }

      const showBackBtn = !isFinal && !isReview && !this.recording && !this.recordingPending;

      return `
        <section class="consolidation-stage hifz-studio-stage ${isReview ? 'is-review' : 'is-recording'}">
          <div class="hifz-stage-banner">
            <div class="hifz-stage-title-wrap">
              <span class="hifz-stage-kicker ${isReview ? 'is-review' : 'is-record'}">
                ${isReview ? '✓ ' + hifzEsc(hifzIsEnglish() ? 'Audit & Listen' : 'المطابقة والتصحيح') : '🎙️ ' + hifzEsc(hifzIsEnglish() ? 'Recite Studio' : 'استوديو التسميع')}
              </span>
              <h2>${hifzEsc(stageTitle)}</h2>
              <p class="hint">${hifzEsc(stageHint)}</p>
            </div>
            ${showBackBtn ? `
              <button type="button" id="btn-back-to-memorize" class="btn btn-ghost btn-sm hifz-tool-pill">
                ↩️ <span>${hifzEsc(hifzIsEnglish() ? 'Review Ayah' : 'مراجعة الآية')}</span>
              </button>
            ` : ''}
          </div>

          ${(this.isSpecialAttention && isFinal) ? this.attentionLadderMeterHtml() : ''}
          ${this.promptHtml(rangeVerses, isFinal)}
          ${this.recorderBoxHtml(rangeVerses)}
          ${isReview ? this.mushafRangeHtml(rangeVerses) : ''}
        </section>`;
    },

    completeHtml() {
      const total = this.verses.length;
      const isEn = hifzIsEnglish();
      const description = this.isSpecialAttention
        ? (isEn
          ? `Page ${this.page} mastered through the 5-run off-head consolidation ladder.`
          : `أتممت إتقان صفحة ${this.page} كاملة (${hifzFormatNum(total)} آية) عبر سُلّم التثبيت المتدرج ٥ جولات، وجاهزة للخروج من العناية الخاصة.`)
        : hifzT(
            'hifz_completed_desc',
            { page: this.page, total },
            `بارك الله فيك! أتممت حفظ صفحة ${this.page} كاملة (${total} آية) وسجلت تلاوتها بنجاح.`
          );
      return `
        <section class="consolidation-stage hifz-studio-stage is-complete">
          <div class="consolidation-success hifz-complete-hero" role="status">
            <div class="consolidation-success-icon hifz-complete-emblem" aria-hidden="true">✓</div>
            <h2>${hifzEsc(this.isSpecialAttention ? (isEn ? 'Page Mastered' : 'تم إتقان الصفحة وتخرّجها') : hifzT('hifz_completed_title', {}, 'تم إتمام الحفظ الجديد'))}</h2>
            <p>${hifzEsc(description)}</p>
            <div class="hifz-complete-stats">
              <span>📖 ${hifzEsc(isEn ? `${total} Ayahs` : `${hifzFormatNum(total)} آية`)}</span>
              <span>${this.isSpecialAttention
                ? hifzEsc(isEn ? '🪜 5/5 Consolidation Runs ✓' : '🪜 ٥/٥ جولات تثبيت ✓')
                : ('🎙️ ' + hifzEsc(isEn ? 'Final Recitation Complete' : 'التسميع الختامي مكتمل'))}</span>
            </div>
          </div>
          <div class="consolidation-actions" style="justify-content: center; margin-top: 1.1rem;">
            ${this.isSpecialAttention ? `
              <button type="button" id="btn-attention-done-back" class="btn btn-primary btn-block">
                ${hifzEsc(hifzT('back_to_attention', {}, 'العودة لقائمة العناية الخاصة'))}
              </button>
            ` : `
              <a href="dashboard.html" class="btn btn-primary btn-block">
                ${hifzEsc(hifzT('back_to_dashboard', {}, 'العودة لدفتر اليوم'))}
              </a>
            `}
          </div>
        </section>`;
    },

    paint() {
      const container = this.getContainer();
      if (!container || !this.state) return;

      let bodyHtml = '';
      if (this.state.complete) {
        bodyHtml = this.completeHtml();
      } else if (this.state.substage === 'attention_quiz') {
        // Initialise quiz steps if not yet built (e.g. first entry)
        if (!this.quizSteps.length) {
          this.quizSteps = this.buildQuizSteps();
          this.quizIndex = 0;
          this.quizPhase = 'ready';
          this.quizAutoRecordAttempted = false;
          this.quizPreReciting = false;
          this.quizPrevAnchorRecited = false;
          this.quizTimedOut = false;
          this.quizChain = this.quizSteps.length ? [this.quizSteps[0].anchor] : [];
        }
        bodyHtml = this.stageAttentionQuizHtml();
      } else if (this.state.substage === 'attention_ladder') {
        bodyHtml = this.stageAttentionLadderHtml();
      } else if (this.state.substage === 'final_tafsir') {
        bodyHtml = this.stageTafsirHtml();
      } else if (this.state.substage === 'memorize') {
        bodyHtml = this.stageMemorizeHtml();
      } else {
        bodyHtml = this.stageRecitingOrReviewHtml();
      }

      container.innerHTML = `
        ${this.heroHtml()}
        ${this.metaHtml()}
        ${this.railHtml()}
        ${bodyHtml}
        ${this.actionsHtml()}
        ${this.isSpecialAttention ? '' : '<div class="page-notes-root" id="page-notes-root"></div>'}`;

      this.bindEvents();
      if (!this.isSpecialAttention) this.mountNotes();
      if (this.state.substage !== 'attention_quiz') {
        this.cleanupQuizRecording();
      } else if (
        this.quizPhase === 'ready' &&
        !this.quizRecording &&
        !this.quizRecordingPending &&
        !this.quizRecordingStopping &&
        !this.quizPreReciting &&
        this.quizSteps.length > 0
      ) {
        const curStep = this.quizSteps[this.quizIndex];
        if (curStep && curStep.isPrevPageAnchor && !this.quizPrevAnchorRecited) {
          this.quizPrevAnchorRecited = true;
          this.quizPreReciting = true;
          this.paint();
          this.playQuizPrevAnchorThenRecord(curStep.anchor);
        } else if (!this.quizAutoRecordAttempted) {
          this.quizAutoRecordAttempted = true;
          setTimeout(() => {
            if (
              this.state &&
              this.state.substage === 'attention_quiz' &&
              this.quizPhase === 'ready' &&
              !this.quizRecording &&
              !this.quizRecordingPending &&
              !this.quizPreReciting
            ) {
              this.startQuizRecording();
            }
          }, 0);
        }
      }
      this.scrollRailToActive();
      this.updateSyncDom();
    },

    paintCompleted(taskDone) {
      const container = this.getContainer();
      if (!container) return;
      const total = this.verses.length;
      const description = this.isSpecialAttention
        ? (hifzIsEnglish() ? `Page ${this.page} mastered.` : `بارك الله فيك! أتممت إتقان صفحة ${this.page} كاملة.`)
        : hifzT(
            'hifz_completed_desc',
            { page: this.page, total },
            `بارك الله فيك! أتممت حفظ صفحة ${this.page} كاملة (${total} آية).`
          );
      container.innerHTML = `
        ${this.heroHtml()}
        <section class="consolidation-stage hifz-studio-stage is-complete">
          <div class="consolidation-success hifz-complete-hero" role="status">
            <div class="consolidation-success-icon hifz-complete-emblem" aria-hidden="true">✓</div>
            <h2>${hifzEsc(this.isSpecialAttention ? (hifzIsEnglish() ? 'Page Mastered' : 'تم إتقان الصفحة') : hifzT('hifz_completed_title', {}, 'تم إتمام الحفظ الجديد'))}</h2>
            <p>${hifzEsc(description)}</p>
            <div class="hifz-complete-stats">
              <span>📖 ${hifzEsc(hifzIsEnglish() ? `${total} Ayahs` : `${total} آية`)}</span>
              <span>✓ ${hifzEsc(hifzIsEnglish() ? 'Page Completed' : 'صفحة مكتملة')}</span>
            </div>
          </div>
          <div class="consolidation-actions" style="justify-content: center; margin-top: 1.1rem;">
            ${this.isSpecialAttention ? `
              <button type="button" id="btn-attention-done-back" class="btn btn-primary btn-block">
                ${hifzEsc(hifzT('back_to_attention', {}, 'العودة لقائمة العناية الخاصة'))}
              </button>
            ` : `
              <a href="dashboard.html" class="btn btn-primary btn-block">
                ${hifzEsc(hifzT('back_to_dashboard', {}, 'العودة لدفتر اليوم'))}
              </a>
            `}
          </div>
        </section>`;
      const doneBackBtn = document.getElementById('btn-attention-done-back');
      if (doneBackBtn) {
        doneBackBtn.addEventListener('click', () => {
          if (typeof this.onCompleteCallback === 'function') {
            this.onCompleteCallback();
          } else {
            window.location.href = 'attention.html';
          }
        });
      }
    },

    paintError(error) {
      const container = this.getContainer();
      if (!container) return;
      const message = (error && error.message) ? error.message : hifzT('hifz_load_error', {}, 'تعذر تحميل الآيات.');
      container.innerHTML = `
        <div class="task-page-head hifz-head">
          <h2>${hifzEsc(hifzT('hifz_load_error', {}, 'تعذر تحميل نص الآيات.'))}</h2>
          <p class="hint">${hifzEsc(message)}</p>
          <button type="button" id="hifz-retry" class="btn btn-primary">${hifzEsc(hifzT('hifz_retry', {}, 'إعادة المحاولة'))}</button>
        </div>`;
      const retry = document.getElementById('hifz-retry');
      if (retry) retry.addEventListener('click', () => this.mount());
    },

    bindEvents() {
      // Memorized -> Start recording
      const primaryMemBtn = document.getElementById('btn-primary-memorized');
      if (primaryMemBtn) primaryMemBtn.addEventListener('click', () => this.onVerseMemorized());

      // Start recording
      const startRecBtn = document.getElementById('btn-start-record');
      if (startRecBtn) startRecBtn.addEventListener('click', () => this.startRecording());

      // Pause / Resume recording
      const pauseRecBtn = document.getElementById('btn-pause-record');
      if (pauseRecBtn) pauseRecBtn.addEventListener('click', () => this.togglePauseRecording());

      // Stop recording (single button in StudioRecorderUI)
      const stopRecBtn = document.getElementById('btn-stop-record');
      if (stopRecBtn) stopRecBtn.addEventListener('click', () => this.stopRecording());

      // Back to memorize text from idle recording stage
      const backToMemBtn = document.getElementById('btn-back-to-memorize');
      if (backToMemBtn) backToMemBtn.addEventListener('click', () => this.backToMemorize());

      // Playback speed pills
      document.querySelectorAll('[data-stage-speed]').forEach((btn) => {
        btn.addEventListener('click', () => this.setPlaybackRate(btn.dataset.stageSpeed));
      });
      const player = document.getElementById('recorded-audio');
      if (player && this.playbackRate && this.playbackRate !== 1) {
        player.playbackRate = this.playbackRate;
      }

      // Reveal directly
      const revealBtn = document.getElementById('btn-reveal-direct');
      if (revealBtn) revealBtn.addEventListener('click', () => this.revealDirectly());

      // Re-record
      const rerecordBtn = document.getElementById('btn-rerecord');
      if (rerecordBtn) rerecordBtn.addEventListener('click', () => this.rerecord());

      // Qari audio
      const qariBtn = document.getElementById('btn-qari-audio');
      if (qariBtn) qariBtn.addEventListener('click', () => this.playQariRange(this.getRecitedRange()));

      const stopQariBtn = document.getElementById('btn-stop-qari');
      if (stopQariBtn) stopQariBtn.addEventListener('click', () => this.stopAudio());

      // Previous ayah link hint toggle & audio
      const prevToggleBtn = document.getElementById('hifz-prev-link-toggle');
      if (prevToggleBtn) {
        prevToggleBtn.addEventListener('click', () => this.togglePrevHint());
      }
      const prevPlayBtn = document.getElementById('hifz-play-prev');
      if (prevPlayBtn) {
        prevPlayBtn.addEventListener('click', () => {
          if (this.playing) {
            this.stopAudio();
            return;
          }
          const prevCtx = this.getPreviousContextVerse();
          const cur = this.verses[this.state.current];
          if (prevCtx && cur) {
            this.playQariRange([prevCtx, cur], { source: 'prevLink' });
          } else if (prevCtx) {
            this.playQariRange([prevCtx], { source: 'prevLink' });
          }
        });
      }

      // Play / stop single verse in memorize stage
      const playSingleBtn = document.getElementById('hifz-play-single');
      if (playSingleBtn) {
        playSingleBtn.addEventListener('click', () => {
          if (this.playing) {
            this.stopAudio();
            return;
          }
          const v = this.verses[this.state.current];
          if (v) this.playQariRange([v]);
        });
      }

      // Hide / show text in memorize stage
      const toggleTextBtn = document.getElementById('hifz-toggle-text');
      if (toggleTextBtn) toggleTextBtn.addEventListener('click', () => this.toggleText());

      const textEl = document.getElementById('hifz-verse-text');
      if (textEl && this.textHidden) {
        textEl.addEventListener('click', () => this.toggleText(), { once: true });
      }

      // Next verse button
      const nextBtn = document.getElementById('btn-next-verse');
      if (nextBtn) nextBtn.addEventListener('click', () => this.onNextVerse());

      // To final pass button
      const toFinalBtn = document.getElementById('btn-to-final-pass');
      if (toFinalBtn) toFinalBtn.addEventListener('click', () => this.onGoToFinalPass());

      // Complete task button
      const completeBtn = document.getElementById('btn-complete-page');
      if (completeBtn) completeBtn.addEventListener('click', () => this.completeTask());

      // Closing tafsir gate
      const finalizeBtn = document.getElementById('btn-finalize-tafsir');
      if (finalizeBtn) finalizeBtn.addEventListener('click', () => this.finalizeTafsir());

      document.querySelectorAll('[data-final-listen]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const verse = this.verses[Number(btn.dataset.finalListen)];
          if (!verse) return;
          if (this.playing) this.stopAudio();
          else this.playQariRange([verse]);
        });
      });

      const attentionDoneBackBtn = document.getElementById('btn-attention-done-back');
      if (attentionDoneBackBtn) {
        attentionDoneBackBtn.addEventListener('click', () => {
          attentionDoneBackBtn.disabled = true;
          this.completeTask();
        });
      }

      // Mark page done direct button
      const markDoneBtn = document.getElementById('btn-mark-page-done');
      if (markDoneBtn) markDoneBtn.addEventListener('click', () => this.markPageDoneDirect());

      // Rail verse clicks
      document.querySelectorAll('.hifz-verse-chip[data-verse-idx]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const idx = Number(chip.dataset.verseIdx);
          this.jumpToVerse(idx);
        });
      });

      const finalChip = document.getElementById('chip-final-pass');
      if (finalChip) {
        finalChip.addEventListener('click', () => this.onGoToFinalPass());
      }

      // Special Attention ladder bindings
      const attnRunBtn = document.getElementById('btn-attn-run-done');
      if (attnRunBtn) attnRunBtn.addEventListener('click', () => this.completeAttentionOralRun());

      const attnRecordBtn = document.getElementById('btn-attn-record-run');
      if (attnRecordBtn) attnRecordBtn.addEventListener('click', () => this.startRecording());

      const attnPeekBtn = document.getElementById('btn-attn-peek-text');
      if (attnPeekBtn) {
        attnPeekBtn.addEventListener('click', () => {
          this.ladderPeekOpen = !this.ladderPeekOpen;
          this.paint();
        });
      }

      const attnListenAllBtn = document.getElementById('btn-attn-listen-all');
      if (attnListenAllBtn) {
        attnListenAllBtn.addEventListener('click', () => {
          if (this.playing) this.stopAudio();
          else this.playQariRange(this.verses.slice());
        });
      }

      const attnAuditPassBtn = document.getElementById('btn-attn-audit-pass');
      if (attnAuditPassBtn) attnAuditPassBtn.addEventListener('click', () => this.confirmAttentionAuditPass());

      const attnAuditRetryBtn = document.getElementById('btn-attn-audit-retry');
      if (attnAuditRetryBtn) attnAuditRetryBtn.addEventListener('click', () => this.rerecord());

      // Special Attention oral quiz bindings
      const quizSkipPreBtn = document.getElementById('btn-quiz-skip-prerecite');
      if (quizSkipPreBtn) quizSkipPreBtn.addEventListener('click', () => this.skipQuizPreRecite());

      const quizStartRecBtn = document.getElementById('btn-quiz-start-record');
      if (quizStartRecBtn) quizStartRecBtn.addEventListener('click', () => this.startQuizRecording());

      const quizStopRecBtn = document.getElementById('btn-quiz-stop-record');
      if (quizStopRecBtn) quizStopRecBtn.addEventListener('click', () => this.stopQuizRecording(false));

      const quizHelpBtn = document.getElementById('btn-quiz-help');
      if (quizHelpBtn) quizHelpBtn.addEventListener('click', () => this.onQuizHelp());

      const quizHelpDoneBtn = document.getElementById('btn-quiz-help-done');
      if (quizHelpDoneBtn) quizHelpDoneBtn.addEventListener('click', () => this.onQuizHelpDone());

      const quizQariBtn = document.getElementById('btn-quiz-qari');
      if (quizQariBtn) {
        quizQariBtn.addEventListener('click', () => {
          const step = this.quizSteps[this.quizIndex];
          if (step && step.expected) this.playQariRange([step.expected]);
        });
      }

      const quizStopQariBtn = document.getElementById('btn-quiz-stop-qari');
      if (quizStopQariBtn) quizStopQariBtn.addEventListener('click', () => this.stopAudio());

      const quizCorrectBtn = document.getElementById('btn-quiz-correct');
      if (quizCorrectBtn) quizCorrectBtn.addEventListener('click', () => this.onQuizConfirmCorrect());

      const quizWrongBtn = document.getElementById('btn-quiz-wrong');
      if (quizWrongBtn) quizWrongBtn.addEventListener('click', () => this.onQuizConfirmWrong());

      document.querySelectorAll('[data-quiz-speed]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const num = Number(btn.dataset.quizSpeed) || 1;
          this.playbackRate = num;
          const qp = document.getElementById('quiz-recorded-audio');
          if (qp) qp.playbackRate = num;
          document.querySelectorAll('[data-quiz-speed]').forEach((b) => {
            b.classList.toggle('active', Number(b.dataset.quizSpeed) === num);
          });
        });
      });
      const quizPlayer = document.getElementById('quiz-recorded-audio');
      if (quizPlayer && this.playbackRate && this.playbackRate !== 1) {
        quizPlayer.playbackRate = this.playbackRate;
      }

      // Modals
      const mushaf = document.getElementById('btn-view-mushaf');
      if (mushaf) mushaf.addEventListener('click', () => openMushafModal(this.page));

      const mistake = document.getElementById('btn-open-mistake');
      if (mistake) mistake.addEventListener('click', () => openMistakeModal(this.page));
    },

    toggleText() {
      this.textHidden = !this.textHidden;
      try {
        localStorage.setItem(HIFZ_TEXT_HIDDEN_KEY, this.textHidden ? '1' : '0');
      } catch (error) {}
      const text = document.getElementById('hifz-verse-text');
      if (text) text.classList.toggle('is-hidden', this.textHidden);
      const toggle = document.getElementById('hifz-toggle-text');
      if (toggle) {
        const label = this.textHidden
          ? hifzT('hifz_show_text', {}, 'إظهار النص')
          : hifzT('hifz_hide_text', {}, 'إخفاء للاختبار');
        toggle.classList.toggle('is-active', this.textHidden);
        toggle.innerHTML = `👁️ <span>${hifzEsc(label)}</span>`;
      }
      const showcase = text ? text.closest('.hifz-ayah-showcase') : null;
      if (showcase) {
        const existingCue = showcase.querySelector('.hifz-hidden-cue');
        if (this.textHidden && !existingCue) {
          const cue = document.createElement('div');
          cue.className = 'hifz-hidden-cue';
          cue.textContent = hifzIsEnglish() ? 'Tap blurred text to reveal' : 'انقر على النص المظلل لإظهار الآية';
          const linkCue = showcase.querySelector('.hifz-link-cue');
          if (linkCue) showcase.insertBefore(cue, linkCue);
          else showcase.appendChild(cue);
        } else if (!this.textHidden && existingCue) {
          existingCue.remove();
        }
      }
      if (text && this.textHidden) {
        text.addEventListener('click', () => this.toggleText(), { once: true });
      }
    },

    mountNotes() {
      if (!window.PageNotes) return;
      PageNotes.mount(this.page, 'HIFZ_JADID');
      let hasPreference = true;
      try {
        hasPreference = localStorage.getItem('rh_page_notes_collapsed') !== null;
      } catch (error) {
        hasPreference = true;
      }
      if (!hasPreference) {
        const card = document.getElementById('pn-card');
        const toggle = document.getElementById('pn-toggle');
        if (card && !card.classList.contains('is-collapsed')) {
          card.classList.add('is-collapsed');
          if (toggle) toggle.setAttribute('aria-expanded', 'false');
          PageNotes.setCollapsed(true);
        }
      }
    },

    scrollRailToActive() {
      const rail = document.getElementById('hifz-verse-rail');
      if (!rail) return;
      const active = rail.querySelector('.hifz-verse-chip.is-active');
      if (!active) return;
      requestAnimationFrame(() => {
        try {
          active.scrollIntoView({ block: 'nearest', inline: 'center' });
        } catch (error) {
          const target = active.offsetLeft - (rail.clientWidth - active.offsetWidth) / 2;
          rail.scrollLeft = Math.max(0, target);
        }
      });
    },
  };

  window.HifzPage = HifzPage;
})();
