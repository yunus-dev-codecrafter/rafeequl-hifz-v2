'use strict';

/* ==========================================================================
   Rafeequl Hifz — Prayer Modes (Nafl Recitation Companion)
   1. Attention Pages: 1 round OralQuizEngine -> (Off-head Audit -> 2 Rak'ahs +2) x 10 = 20 Rak'ahs
   2. Khatmah Prayer: Starts p.2-3, quick glance + Qari audio -> Prayed 2 Rak'ahs
   3. Running Late Prayer: 2-page off-head audit -> Prayed 2 Rak'ahs (before cycle ends)
   ========================================================================== */

(function () {
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function isEn() {
    return !!(window.I18N && I18N.lang === 'en');
  }

  function fmtNum(n) {
    if (isEn()) return String(n);
    const map = '٠١٢٣٤٥٦٧٨٩';
    return String(n).replace(/\d/g, (d) => map[Number(d)]);
  }

  function audioUrl(surah, ayah) {
    if (typeof window.audioUrl === 'function') return window.audioUrl(surah, ayah);
    const s = String(surah).padStart(3, '0');
    const a = String(ayah).padStart(3, '0');
    return `https://everyayah.com/data/Alafasy_128kbps/${s}${a}.mp3`;
  }

  function mapVerses(rawVerses) {
    return (rawVerses || []).map((v, idx) => ({
      index: idx,
      page: Number(v.page),
      surah: Number(v.surah),
      ayah: Number(v.ayah),
      surahName: isEn() ? (v.surah_name_en || v.surah_name_ar) : (v.surah_name_ar || ''),
      text: v.text || '',
      key: v.key || `${v.surah}:${v.ayah}`,
    }));
  }

  const PrayerApp = {
    activeTab: 'attention',
    state: null,
    loading: false,

    // Shared Qari audio
    audio: null,
    playing: false,

    // Attention 1-round OralQuizEngine
    attnQuizEngine: null,
    attnQuizKey: null,

    // Off-head Audit Recorder (shared by Attention 2-rak'ah audit & Running Late 2-page audit)
    auditMode: null, // 'attention' | 'late'
    auditPhase: 'idle', // 'idle' | 'recording' | 'review'
    auditPending: false,
    auditRecording: false,
    auditStopping: false,
    auditUrl: null,
    auditRecorder: null,
    auditStream: null,
    auditChunks: [],
    auditSession: 0,
    auditWaveCtrl: null,
    auditWatchdog: null,
    playbackRate: 1,

    // Khatmah quick-glance text visibility
    khatmahShowText: false,

    init() {
      const params = new URLSearchParams(window.location.search);
      const urlTab = params.get('tab');
      if (urlTab === 'attention' || urlTab === 'khatmah' || urlTab === 'late') {
        this.activeTab = urlTab;
      } else {
        const saved = localStorage.getItem('rh_prayer_tab');
        if (saved === 'attention' || saved === 'khatmah' || saved === 'late') {
          this.activeTab = saved;
        }
      }

      document.querySelectorAll('[data-prayer-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tab = btn.getAttribute('data-prayer-tab');
          if (!tab || tab === this.activeTab) return;
          this.stopAllMedia();
          this.activeTab = tab;
          localStorage.setItem('rh_prayer_tab', tab);
          this.syncTabsDom();
          this.render();
        });
      });

      this.syncTabsDom();
      this.fetchState();
    },

    syncTabsDom() {
      document.querySelectorAll('[data-prayer-tab]').forEach((btn) => {
        const isActive = btn.getAttribute('data-prayer-tab') === this.activeTab;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });
    },

    async fetchState() {
      this.loading = true;
      this.render();
      try {
        const res = await API.call('prayer/get_state.php', { redirectOn401: true });
        this.state = res;
        this.loading = false;
        this.updateTabBadges();
        this.render();
      } catch (err) {
        this.loading = false;
        const ws = document.getElementById('prayer-workspace');
        if (ws) {
          ws.innerHTML = `
            <div class="consolidation-stage" style="text-align:center; padding:1.5rem;">
              <p class="hint">${esc(err.message || (isEn() ? 'Failed to load prayer data.' : 'تعذر تحميل بيانات الصلاة.'))}</p>
              <button type="button" class="btn btn-primary" id="btn-prayer-reload">${esc(isEn() ? 'Retry' : 'إعادة المحاولة')}</button>
            </div>`;
          const rb = document.getElementById('btn-prayer-reload');
          if (rb) rb.addEventListener('click', () => this.fetchState());
        }
      }
    },

    updateTabBadges() {
      if (!this.state) return;
      const attn = this.state.attention || {};
      const kh = this.state.khatmah || {};
      const late = this.state.late || {};

      const bAttn = document.getElementById('tab-badge-attention');
      if (bAttn) {
        bAttn.textContent = attn.locked_page
          ? (isEn() ? `p.${attn.locked_page} (${attn.rakah_count}/20)` : `ص ${fmtNum(attn.locked_page)} (${fmtNum(attn.rakah_count)}/٢٠)`)
          : fmtNum((attn.pending_pages || []).length);
      }

      const bKh = document.getElementById('tab-badge-khatmah');
      if (bKh) {
        const p1 = kh.current_page || 2;
        const p2 = kh.second_page;
        bKh.textContent = p2
          ? (isEn() ? `p.${p1}-${p2}` : `ص ${fmtNum(p1)}–${fmtNum(p2)}`)
          : (isEn() ? `p.${p1}` : `ص ${fmtNum(p1)}`);
      }

      const bLate = document.getElementById('tab-badge-late');
      if (bLate) {
        bLate.textContent = fmtNum(late.total_pending || 0);
      }
    },

    /* ------------------------------------------------------------------ */
    /*  Audio & Recording Utilities                                       */
    /* ------------------------------------------------------------------ */

    ensureAudio() {
      if (!this.audio) {
        this.audio = new Audio();
        this.audio.preload = 'none';
      }
      return this.audio;
    },

    stopAudio() {
      this.playing = false;
      if (this.audio) {
        this.audio.onended = null;
        this.audio.onerror = null;
        try { this.audio.pause(); } catch (e) {}
      }
      const p1 = document.getElementById('prayer-audit-audio');
      if (p1) { try { p1.pause(); } catch (e) {} }
      const p2 = document.getElementById('prayer-oq-recorded-audio');
      if (p2) { try { p2.pause(); } catch (e) {} }
      document.querySelectorAll('.js-qari-play-btn').forEach((b) => b.classList.remove('hidden'));
      document.querySelectorAll('.js-qari-stop-btn').forEach((b) => b.classList.add('hidden'));
    },

    playQariRange(versesList) {
      if (!versesList || !versesList.length) return;
      this.stopAudio();
      this.playing = true;
      document.querySelectorAll('.js-qari-play-btn').forEach((b) => b.classList.add('hidden'));
      document.querySelectorAll('.js-qari-stop-btn').forEach((b) => b.classList.remove('hidden'));
      const audio = this.ensureAudio();

      const playAt = (i) => {
        if (!this.playing || i >= versesList.length) {
          this.stopAudio();
          return;
        }
        const v = versesList[i];
        audio.onended = () => playAt(i + 1);
        audio.onerror = () => {
          if (typeof showToast === 'function') showToast(isEn() ? 'Audio playback error.' : 'تعذر تشغيل التلاوة.', true);
          this.stopAudio();
        };
        audio.src = audioUrl(v.surah, v.ayah);
        const pr = audio.play();
        if (pr && typeof pr.catch === 'function') pr.catch(() => this.stopAudio());
      };
      playAt(0);
    },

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
      if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
      const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/ogg;codecs=opus', 'audio/ogg'];
      for (const c of candidates) {
        if (MediaRecorder.isTypeSupported(c)) return c;
      }
      return '';
    },

    cleanupAuditRecording() {
      this.auditSession += 1;
      if (this.auditWaveCtrl && typeof this.auditWaveCtrl.stop === 'function') this.auditWaveCtrl.stop();
      this.auditWaveCtrl = null;
      if (this.auditWatchdog) { clearTimeout(this.auditWatchdog); this.auditWatchdog = null; }
      const rec = this.auditRecorder;
      this.auditRecorder = null;
      if (rec) {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.onerror = null;
        if (rec.state !== 'inactive') { try { rec.stop(); } catch (e) {} }
      }
      if (this.auditStream) {
        this.auditStream.getTracks().forEach((t) => t.stop());
        this.auditStream = null;
      }
      if (this.auditUrl) {
        URL.revokeObjectURL(this.auditUrl);
        this.auditUrl = null;
      }
      this.auditPending = false;
      this.auditRecording = false;
      this.auditStopping = false;
      this.auditChunks = [];
    },

    stopAllMedia() {
      this.stopAudio();
      this.cleanupAuditRecording();
      if (this.attnQuizEngine) this.attnQuizEngine.cleanupRecording();
    },

    async startAuditRecording(mode) {
      if (this.auditRecording || this.auditPending) return;
      if (!this.isRecordingSupported()) {
        showToast(isEn() ? 'Recording not supported in this browser.' : 'التسجيل غير مدعوم في هذا المتصفح.', true);
        return;
      }
      this.stopAudio();
      this.cleanupAuditRecording();
      this.auditMode = mode;
      const session = this.auditSession;
      this.auditPending = true;
      this.render();

      let stream;
      try {
        stream = await this.requestMic();
      } catch (err) {
        if (session === this.auditSession) {
          this.auditPending = false;
          showToast(isEn() ? 'Microphone permission denied.' : 'تعذر الوصول إلى الميكروفون.', true);
          this.render();
        }
        return;
      }

      this.auditPending = false;
      if (session !== this.auditSession) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      this.auditStream = stream;
      const chunks = this.auditChunks = [];
      const mimeType = this.getBestMimeType();
      let rec;
      try {
        rec = new MediaRecorder(stream, mimeType ? { mimeType } : {});
      } catch (e) {
        try { rec = new MediaRecorder(stream); } catch (err) {
          stream.getTracks().forEach((t) => t.stop());
          this.auditStream = null;
          showToast(isEn() ? 'Failed to start recorder.' : 'تعذر بدء التسجيل.', true);
          this.render();
          return;
        }
      }
      this.auditRecorder = rec;

      rec.ondataavailable = (e) => {
        if (session === this.auditSession && e.data && e.data.size > 0) chunks.push(e.data);
      };
      rec.onerror = () => {
        if (session !== this.auditSession) return;
        this.cleanupAuditRecording();
        this.auditPhase = 'idle';
        this.render();
      };

      let finished = false;
      const finalize = (blob) => {
        if (finished || session !== this.auditSession) return;
        finished = true;
        if (this.auditWatchdog) { clearTimeout(this.auditWatchdog); this.auditWatchdog = null; }
        stream.getTracks().forEach((t) => t.stop());
        if (this.auditStream === stream) this.auditStream = null;
        if (this.auditRecorder === rec) this.auditRecorder = null;
        if (this.auditWaveCtrl && typeof this.auditWaveCtrl.stop === 'function') this.auditWaveCtrl.stop();
        this.auditWaveCtrl = null;
        if (blob && blob.size > 0) this.auditUrl = URL.createObjectURL(blob);
        this.auditRecording = false;
        this.auditStopping = false;
        this.auditPhase = 'review';
        this.render();

        const player = document.getElementById('prayer-audit-audio');
        if (this.auditUrl && player) {
          player.src = this.auditUrl;
          player.playbackRate = this.playbackRate || 1;
          try { const pr = player.play(); if (pr && typeof pr.catch === 'function') pr.catch(() => {}); } catch (e) {}
        }
      };

      rec.onstop = () => {
        if (session !== this.auditSession) {
          stream.getTracks().forEach((t) => t.stop());
          if (this.auditStream === stream) this.auditStream = null;
          return;
        }
        finalize(new Blob(chunks, { type: rec.mimeType || mimeType || 'audio/webm' }));
      };

      this.auditRecording = true;
      this.auditPhase = 'recording';
      try {
        rec.start(250);
      } catch (e) {
        this.cleanupAuditRecording();
        this.auditPhase = 'idle';
        this.render();
        return;
      }

      this.render();
      if (window.StudioRecorderUI && typeof StudioRecorderUI.startWaveform === 'function') {
        this.auditWaveCtrl = StudioRecorderUI.startWaveform(
          'prayer-audit-wave',
          stream,
          () => false,
          () => this.auditRecording
        );
      }
    },

    stopAuditRecording() {
      if (this.auditStopping || !this.auditRecording) return;
      this.auditStopping = true;
      if (this.auditWaveCtrl && typeof this.auditWaveCtrl.stop === 'function') this.auditWaveCtrl.stop();
      this.auditWaveCtrl = null;
      this.auditRecording = false;
      const rec = this.auditRecorder;
      const session = this.auditSession;
      if (rec && rec.state !== 'inactive') {
        if (this.auditWatchdog) clearTimeout(this.auditWatchdog);
        this.auditWatchdog = setTimeout(() => {
          if (session === this.auditSession && this.auditStopping) {
            try { if (typeof rec.onstop === 'function') rec.onstop(); } catch (e) {
              this.auditStopping = false;
              this.auditPhase = 'review';
              this.render();
            }
          }
        }, 1200);
        try { rec.stop(); } catch (e) {
          try { rec.onstop(); } catch (err) {
            this.auditStopping = false;
            this.auditPhase = 'review';
            this.render();
          }
        }
        return;
      }
      this.auditStopping = false;
      this.auditPhase = 'review';
      this.render();
    },

    /* ------------------------------------------------------------------ */
    /*  Tab 1: Attention Pages (1 Round Quiz -> 20 Rak'ahs via +2 Audits) */
    /* ------------------------------------------------------------------ */

    ensureAttnQuiz(verses, prevVerse) {
      const key = verses.length ? `${verses[0].page}:${verses.length}` : '';
      if (!this.attnQuizEngine && typeof window.OralQuizEngine === 'function') {
        this.attnQuizEngine = new window.OralQuizEngine({
          idPrefix: 'prayer-oq',
          totalRounds: 1,
          timeLimitMs: 60000,
          showCircles: false,
          isActive: () => this.activeTab === 'attention' && !!(this.state && this.state.attention && this.state.attention.locked_page && !this.state.attention.quiz_passed),
          isPlaying: () => !!this.playing,
          setPlaying: (v) => { this.playing = !!v; },
          isRecordingSupported: () => this.isRecordingSupported(),
          requestMic: () => this.requestMic(),
          getBestMimeType: () => this.getBestMimeType(),
          ensureAudio: () => this.ensureAudio(),
          audioUrl: (s, a) => audioUrl(s, a),
          stopAudio: () => this.stopAudio(),
          playQariRange: (list) => this.playQariRange(list),
          paint: () => this.render(),
          onRoundComplete: async () => {
            try {
              await API.call('prayer/attention_action.php', {
                method: 'POST',
                body: { action: 'pass_quiz' },
                redirectOn401: true,
              });
              showToast(isEn() ? '✓ Next-verse test passed! Now audit & pray 20 rak\'ahs.' : '✓ اجتزت اختبار الربط! ابدأ الآن التسميع والصلاة (٢٠ ركعة).');
              await this.fetchState();
            } catch (err) {
              showToast(err.message || 'Error', true);
            }
          },
        });
      }
      if (this.attnQuizEngine && this.attnQuizKey !== key) {
        this.attnQuizKey = key;
        this.attnQuizEngine.startRound(verses, prevVerse, true, false);
      }
      return this.attnQuizEngine;
    },

    renderAttentionTab() {
      const attn = (this.state && this.state.attention) || {};
      const en = isEn();

      // Case A: No locked page -> pick one from pending Attention pages
      if (!attn.locked_page) {
        const list = attn.pending_pages || [];
        if (!list.length) {
          return `
            <section class="consolidation-stage" style="text-align:center; padding:1.5rem;">
              <div style="font-size:2.4rem; margin-bottom:0.4rem;">✨</div>
              <h3>${esc(en ? 'No pending Attention pages' : 'لا توجد صفحات في العناية الخاصة حالياً')}</h3>
              <p class="hint">${esc(en ? 'All your Special Attention pages are clear!' : 'جميع صفحاتك متقنة ولله الحمد.')}</p>
            </section>`;
        }
        return `
          <section class="consolidation-stage oq-stage">
            <div class="consolidation-stage-head oq-stage-head">
              <h2>📌 ${esc(en ? 'Select an Attention Page to Master in Prayer' : 'اختر صفحة من العناية الخاصة لإتقانها في الصلاة')}</h2>
              <p class="hint oq-mobile-hide-hint">${esc(en ? 'Once selected, the page is locked until you pass the next-verse test once and complete 20 rak\'ahs (10 × 2 rak\'ahs with off-head audit before each).' : 'عند اختيار صفحة ستُثبّت هنا حتى تجتاز اختبار الآية التالية مرة واحدة ثم تصلي بها ٢٠ ركعة (تسميع غيبي قبل كل ركعتين).')}</p>
            </div>
            <div class="prayer-select-grid">
              ${list.map((item) => `
                <div class="prayer-select-card">
                  <div>
                    <strong>📖 ${esc(en ? `Page ${item.page_number}` : `صفحة ${fmtNum(item.page_number)}`)}</strong>
                    <span class="hint">${esc(item.source_task === 'RABT' ? (en ? 'From Rabt' : 'من الربط') : (en ? 'From Muraja\'ah' : 'من المراجعة'))}</span>
                  </div>
                  <button type="button" class="btn btn-primary btn-sm js-select-attn-page" data-page="${item.page_number}">
                    🔒 ${esc(en ? 'Lock & Start' : 'اختيار وبدء')}
                  </button>
                </div>`).join('')}
            </div>
          </section>`;
      }

      const verses = mapVerses(attn.page_verses || []);
      const prevArr = attn.prev_page_last_verse ? mapVerses([attn.prev_page_last_verse]) : [];
      const prevVerse = prevArr.length ? prevArr[0] : null;

      // Case B: Locked page -> Phase 1: 1-round "What comes next?" oral quiz
      if (!attn.quiz_passed) {
        const eng = this.ensureAttnQuiz(verses, prevVerse);
        return eng ? eng.renderHtml({
          title: en ? `Page ${attn.locked_page} — Next-Verse Test (1 Round)` : `صفحة ${fmtNum(attn.locked_page)} — اختبار ما الآية التي بعدها؟ (جولة واحدة)`,
          subtitle: en ? 'Pass 1 clean round through the page to unlock the 20-rak\'ah prayer stage.' : 'أتمم جولة واحدة نظيفة لفتح مرحلة الصلاة (٢٠ ركعة).',
        }) : '';
      }

      // Case C: Locked page -> Phase 2 & 3: 20 Rak'ahs (Off-head Audit -> Pray 2 Rak'ahs +2)
      const rakah = Number(attn.rakah_count) || 0;
      const pct = Math.min(100, Math.round((rakah / 20) * 100));
      const auditPassed = !!attn.audit_passed;

      let bodyHtml = '';
      if (auditPassed) {
        bodyHtml = `
          <div class="prayer-rakah-ready">
            <div class="recording-pulse-badge" style="background:rgba(16,185,129,0.12); color:#047857; border-color:rgba(16,185,129,0.3); margin-bottom:0.65rem;">
              <span>✓</span>
              <span>${esc(en ? 'Off-head audit passed! Ready to pray 2 Rak\'ahs.' : 'نجح التسميع الغيبي! تفضل بصلاة ركعتين بهذه الصفحة.')}</span>
            </div>
            <p class="hint" style="margin:0 0 0.85rem;">
              ${esc(en ? 'Recite this page once in the 1st rak\'ah and once in the 2nd rak\'ah (+2).' : 'اقرأ الصفحة في الركعة الأولى وفي الركعة الثانية ثم اضغط زر الإتمام (+٢ ركعة).')}
            </p>
            <button type="button" class="btn btn-primary btn-record-main" id="btn-attn-prayed-2">
              🕌 ${esc(en ? 'Completed 2 Rak\'ahs (+2)' : 'أتممت ركعتين (+٢)')}
            </button>
          </div>`;
      } else {
        bodyHtml = this.renderAuditBoxHtml('attention', verses, en
          ? 'Before praying 2 rak\'ahs, record your off-head recitation of this page and verify it.'
          : 'قبل صلاة ركعتين، سمّع هذه الصفحة غيباً بتسجيل صوتك وطابقها مع المصحف.');
      }

      return `
        <section class="consolidation-stage oq-stage">
          <div class="prayer-status-bar">
            <strong>🔒 ${esc(en ? `Page ${attn.locked_page}` : `صفحة ${fmtNum(attn.locked_page)}`)}</strong>
            <span class="tikrar-attempt-chip" style="background:#ecfdf5; color:#047857;">
              🕌 ${esc(en ? `${rakah} / 20 Rak'ahs` : `${fmtNum(rakah)} / ٢٠ ركعة`)}
            </span>
          </div>
          <div class="consolidation-progress oq-slim-progress">
            <span style="width:${pct}%; background:#059669;"></span>
          </div>
          ${bodyHtml}
        </section>`;
    },

    /* ------------------------------------------------------------------ */
    /*  Tab 2: Khatmah Prayer (p.2-3, quick glance + 2 Rak'ahs)           */
    /* ------------------------------------------------------------------ */

    renderKhatmahTab() {
      const kh = (this.state && this.state.khatmah) || {};
      const en = isEn();
      const pages = kh.pages || [];
      const p1 = kh.current_page || 2;
      const p2 = kh.second_page;
      const allVerses = pages.reduce((acc, pg) => acc.concat(mapVerses(pg.verses)), []);

      return `
        <section class="consolidation-stage oq-stage">
          <div class="prayer-status-bar">
            <strong>📖 ${esc(p2 ? (en ? `Pages ${p1} – ${p2}` : `الصفحتان ${fmtNum(p1)} – ${fmtNum(p2)}`) : (en ? `Page ${p1}` : `صفحة ${fmtNum(p1)}`))}</strong>
            <span class="tikrar-attempt-chip">
              🏆 ${esc(en ? `Khatmahs: ${kh.khatmah_count || 0}` : `الختمات: ${fmtNum(kh.khatmah_count || 0)}`)}
            </span>
          </div>
          <p class="hint oq-mobile-hide-hint" style="margin:0.35rem 0 0.65rem;">
            ${esc(en ? '2 pages per 2-rak\'ah Nafl prayer (1 page per rak\'ah, starting after Al-Fatihah from page 2).' : 'صفحتان لكل صلاة نافلة (ركعتان) بدءاً من الصفحة ٢ بعد الفاتحة.')}
          </p>

          <div class="consolidation-actions" style="justify-content:center; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.65rem;">
            <button type="button" class="btn btn-ghost btn-sm" id="btn-khatmah-toggle-text">
              ${this.khatmahShowText ? '🙈 ' + esc(en ? 'Hide Pages' : 'إخفاء الصفحات') : '👁️ ' + esc(en ? 'Quick Glance' : 'نظرة سريعة')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm js-qari-play-btn${this.playing ? ' hidden' : ''}" id="btn-khatmah-qari">
              🔊 ${esc(en ? 'Listen to Qari' : 'استمع للقارئ')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm js-qari-stop-btn${!this.playing ? ' hidden' : ''}" id="btn-khatmah-stop-qari">
              ⏹️ ${esc(en ? 'Stop Qari' : 'إيقاف القارئ')}
            </button>
          </div>

          ${this.khatmahShowText ? `
            <div class="prayer-glance-box" dir="rtl">
              ${pages.map((pg) => `
                <div class="prayer-glance-page-hdr">${esc(en ? `Page ${pg.page}` : `صفحة ${fmtNum(pg.page)}`)}</div>
                <p class="prayer-glance-verses">
                  ${(pg.verses || []).map((v) => `${esc(v.text)} <span class="ayah-num">﴿${fmtNum(v.ayah)}﴾</span>`).join(' ')}
                </p>`).join('')}
            </div>` : ''}

          <div class="consolidation-actions" style="justify-content:center; margin-top:0.75rem;">
            <button type="button" class="btn btn-primary btn-record-main" id="btn-khatmah-prayed">
              🕌 ${esc(en ? 'Prayed 2 Rak\'ahs — Next Pages' : 'صليت ركعتين — الصفحتان التاليتان')}
            </button>
          </div>
          <div id="prayer-khatmah-verses-data" class="hidden" data-count="${allVerses.length}"></div>
        </section>`;
    },

    /* ------------------------------------------------------------------ */
    /*  Tab 3: Running Late Prayer (2 Pages Audit -> Pray 2 Rak'ahs)      */
    /* ------------------------------------------------------------------ */

    renderLateTab() {
      const late = (this.state && this.state.late) || {};
      const en = isEn();
      const totalPending = Number(late.total_pending) || 0;
      const batch = late.current_batch || [];

      if (!totalPending || !batch.length) {
        return `
          <section class="consolidation-stage" style="text-align:center; padding:1.5rem;">
            <div style="font-size:2.4rem; margin-bottom:0.4rem;">✅</div>
            <h3>${esc(en ? 'No Running Late pages' : 'لا توجد صفحات في صلاة المتأخرين')}</h3>
            <p class="hint">${esc(en ? 'When you use "Put to Prayer" on remaining pages in Rabt or Muraja\'ah before a slot closes, they appear here.' : 'عند استخدام زر «للصلاة» في الربط أو المراجعة قبل إغلاق الوقت ستظهر الصفحات هنا.')}</p>
          </section>`;
      }

      const batchNums = batch.map((b) => fmtNum(b.page_number)).join(' & ');
      const batchVerses = batch.reduce((acc, b) => acc.concat(mapVerses(b.verses)), []);
      const startHintsHtml = batch.map((b) => {
        const firstV = (b.verses && b.verses[0]) || null;
        if (!firstV) return '';
        const words = String(firstV.text || '').trim().split(/\s+/).slice(0, 5).join(' ');
        const surahLabel = en ? (firstV.surah_name_en || firstV.surah_name_ar || '') : (firstV.surah_name_ar || '');
        return `
          <div class="prayer-late-hint-row" dir="rtl">
            <span class="tikrar-attempt-chip">${esc(en ? `p.${b.page_number}` : `ص ${fmtNum(b.page_number)}`)} · ${esc(surahLabel)}</span>
            <span class="prayer-late-hint-text">﴿ ${esc(words)}… ﴾</span>
          </div>`;
      }).join('');

      return `
        <section class="consolidation-stage oq-stage">
          <div class="prayer-status-bar">
            <strong>⏳ ${esc(en ? `Pages ${batchNums}` : `الصفحات: ${batchNums}`)}</strong>
            <span class="tikrar-attempt-chip" style="background:#fef3c7; color:#b45309;">
              ${esc(en ? `${totalPending} pending` : `متبقي ${fmtNum(totalPending)}`)}
            </span>
          </div>
          ${startHintsHtml ? `<div class="prayer-late-hints-box">${startHintsHtml}</div>` : ''}
          <div class="studio-autostop-banner oq-compact-banner" role="status">
            <span class="studio-autostop-icon">⚠️</span>
            <div class="studio-autostop-copy">
              <strong>${esc(en ? 'Complete before Muraja\'ah cycle ends' : 'أكملها قبل نهاية دورة المراجعة')}</strong>
              <span>${esc(en ? 'Any page left unprayed when the cycle ends triggers Tafreet.' : 'عدم إتمامها قبل نهاية الدورة يضيف يوم تفريط.')}</span>
            </div>
          </div>

          ${this.renderAuditBoxHtml('late', batchVerses, en
            ? 'Record your off-head recitation of these pages, verify against the Mushaf, then pray 2 rak\'ahs.'
            : 'سمّع هذه الصفحات غيباً بتسجيل صوتك، طابقها مع المصحف، ثم صلِّ بهما ركعتين.')}
        </section>`;
    },

    /* ------------------------------------------------------------------ */
    /*  Shared Off-Head Audit Recorder UI (Attention & Running Late)      */
    /* ------------------------------------------------------------------ */

    renderAuditBoxHtml(mode, verses, promptText) {
      const en = isEn();
      if (this.auditPending && this.auditMode === mode) {
        return `
          <div class="attn-quiz-rec-box">
            <div class="consolidation-spinner" aria-hidden="true"></div>
            <p class="hint" style="margin:0.45rem 0 0;">${esc(en ? 'Opening microphone...' : 'جارٍ تجهيز الميكروفون…')}</p>
          </div>`;
      }

      if (this.auditPhase === 'recording' && this.auditMode === mode) {
        return `
          <div class="attn-quiz-rec-box is-recording">
            <div class="recording-pulse-badge" style="margin-bottom:0.35rem;">
              <span class="recording-dot"></span>
              <span>${esc(en ? 'Reciting off-head...' : 'جارٍ التسميع غيباً...')}</span>
            </div>
            <div class="studio-wave-wrap" style="width:100%; max-width:340px; margin:0.25rem auto;">
              <canvas id="prayer-audit-wave" class="studio-wave-canvas" width="340" height="44"></canvas>
            </div>
            <button type="button" class="btn btn-danger btn-stop-record" id="btn-prayer-audit-stop" style="margin-top:0.45rem;">
              ⏹️ ${esc(en ? 'Stop & Reveal Mushaf' : 'إيقاف وكشف المصحف')}
            </button>
          </div>`;
      }

      if (this.auditPhase === 'review' && this.auditMode === mode) {
        const audioHtml = this.auditUrl
          ? `<div class="attn-quiz-player-wrap">
               <div class="attn-quiz-player-head">
                 <span>🎧 ${esc(en ? 'Your recitation:' : 'تسجيل تلاوتك:')}</span>
               </div>
               <audio id="prayer-audit-audio" class="studio-audio-el" controls src="${esc(this.auditUrl)}"></audio>
             </div>`
          : '';

        const confirmBtn = mode === 'attention'
          ? `<button type="button" class="btn btn-primary attn-quiz-judge-btn is-correct" id="btn-prayer-audit-pass">
               ✓ ${esc(en ? 'Audit Clean — Ready to Pray' : 'التسميع متقن — جاهز للصلاة')}
             </button>`
          : `<button type="button" class="btn btn-primary attn-quiz-judge-btn is-correct" id="btn-late-prayed-batch">
               🕌 ${esc(en ? 'Audit Clean & Prayed 2 Rak\'ahs' : 'متقن وصليت ركعتين')}
             </button>`;

        return `
          <div class="prayer-glance-box" dir="rtl" style="max-height:26vh; overflow-y:auto;">
            <p class="prayer-glance-verses">
              ${verses.map((v) => `${esc(v.text)} <span class="ayah-num">﴿${fmtNum(v.ayah)}﴾</span>`).join(' ')}
            </p>
          </div>
          ${audioHtml}
          <div class="attn-quiz-qari-row">
            <button type="button" class="btn btn-ghost btn-sm js-qari-play-btn${this.playing ? ' hidden' : ''}" id="btn-audit-qari">
              🔊 ${esc(en ? 'Listen to Qari' : 'استمع للقارئ')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm js-qari-stop-btn${!this.playing ? ' hidden' : ''}" id="btn-audit-stop-qari">
              ⏹️ ${esc(en ? 'Stop Qari' : 'إيقاف القارئ')}
            </button>
          </div>
          <div class="attn-quiz-judge-row">
            ${confirmBtn}
            <button type="button" class="btn btn-danger attn-quiz-judge-btn" id="btn-prayer-audit-retry">
              🔄 ${esc(en ? 'Re-record' : 'إعادة التسجيل')}
            </button>
          </div>`;
      }

      return `
        <div class="attn-quiz-rec-box">
          <p class="hint" style="margin:0 0 0.65rem; text-align:center;">${esc(promptText)}</p>
          <button type="button" class="btn btn-primary btn-record-main" id="btn-prayer-audit-start" data-mode="${mode}">
            🎙️ ${esc(en ? 'Record Off-Head Audit' : 'بدء التسميع الغيبي')}
          </button>
        </div>`;
    },

    /* ------------------------------------------------------------------ */
    /*  Main Render & Event Binding                                       */
    /* ------------------------------------------------------------------ */

    render() {
      const ws = document.getElementById('prayer-workspace');
      if (!ws) return;

      if (this.loading && !this.state) {
        ws.innerHTML = `
          <div class="consolidation-loading">
            <div class="consolidation-spinner" aria-hidden="true"></div>
            <p>${esc(isEn() ? 'Loading prayer workspace...' : 'جارٍ تحميل أقسام الصلاة…')}</p>
          </div>`;
        return;
      }

      if (this.activeTab === 'attention') {
        ws.innerHTML = this.renderAttentionTab();
      } else if (this.activeTab === 'khatmah') {
        ws.innerHTML = this.renderKhatmahTab();
      } else {
        ws.innerHTML = this.renderLateTab();
      }

      this.bindEvents();

      const attn = this.state && this.state.attention;
      if (this.activeTab === 'attention' && attn && attn.locked_page && !attn.quiz_passed && this.attnQuizEngine) {
        this.attnQuizEngine.afterPaint();
      }
    },

    bindEvents() {
      const attn = this.state && this.state.attention;
      if (this.activeTab === 'attention' && attn && attn.locked_page && !attn.quiz_passed && this.attnQuizEngine) {
        const verses = mapVerses(attn.page_verses || []);
        const prevArr = attn.prev_page_last_verse ? mapVerses([attn.prev_page_last_verse]) : [];
        this.attnQuizEngine.bindEvents(() => verses, () => (prevArr.length ? prevArr[0] : null));
      }

      // Attention: select & lock page
      document.querySelectorAll('.js-select-attn-page').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const p = parseInt(btn.getAttribute('data-page'), 10);
          if (!p) return;
          btn.disabled = true;
          try {
            await API.call('prayer/attention_action.php', {
              method: 'POST',
              body: { action: 'select_page', page: p },
              redirectOn401: true,
            });
            this.attnQuizKey = null;
            await this.fetchState();
          } catch (err) {
            showToast(err.message || 'Error', true);
            btn.disabled = false;
          }
        });
      });

      // Attention: completed 2 rak'ahs (+2)
      const attnPrayedBtn = document.getElementById('btn-attn-prayed-2');
      if (attnPrayedBtn) {
        attnPrayedBtn.addEventListener('click', async () => {
          attnPrayedBtn.disabled = true;
          try {
            const res = await API.call('prayer/attention_action.php', {
              method: 'POST',
              body: { action: 'complete_prayer' },
              redirectOn401: true,
            });
            this.cleanupAuditRecording();
            this.auditPhase = 'idle';
            if (res.graduated) {
              showToast(isEn() ? `🎉 Page ${res.page} completed 20/20 rak'ahs and returned to Rabt/Muraja'ah!` : `🎉 أتممت ٢٠ ركعة لصفحة ${fmtNum(res.page)} وعادت للربط/المراجعة!`);
            } else {
              showToast(isEn() ? `🕌 +2 Rak'ahs logged (${res.rakah_count}/20).` : `🕌 تم تسجيل ركعتين (${fmtNum(res.rakah_count)}/٢٠).`);
            }
            await this.fetchState();
          } catch (err) {
            showToast(err.message || 'Error', true);
            attnPrayedBtn.disabled = false;
          }
        });
      }

      // Khatmah bindings
      const khToggle = document.getElementById('btn-khatmah-toggle-text');
      if (khToggle) {
        khToggle.addEventListener('click', () => {
          this.khatmahShowText = !this.khatmahShowText;
          this.render();
        });
      }
      const khQari = document.getElementById('btn-khatmah-qari');
      if (khQari) {
        khQari.addEventListener('click', () => {
          const pages = (this.state && this.state.khatmah && this.state.khatmah.pages) || [];
          const list = pages.reduce((acc, pg) => acc.concat(mapVerses(pg.verses)), []);
          this.playQariRange(list);
        });
      }
      const khStopQari = document.getElementById('btn-khatmah-stop-qari');
      if (khStopQari) khStopQari.addEventListener('click', () => this.stopAudio());

      const khPrayed = document.getElementById('btn-khatmah-prayed');
      if (khPrayed) {
        khPrayed.addEventListener('click', async () => {
          khPrayed.disabled = true;
          this.stopAudio();
          try {
            const res = await API.call('prayer/khatmah_action.php', {
              method: 'POST',
              body: { action: 'complete_prayer' },
              redirectOn401: true,
            });
            this.khatmahShowText = false;
            showToast(res.completed_khatmah
              ? (isEn() ? '🎉 Khatmah completed in Prayer! Starting again from page 2.' : '🎉 مبارك! أتممت ختمة الصلاة، وتبدأ من جديد من صفحة ٢.')
              : (isEn() ? `🕌 +2 Rak'ahs logged! Next: page ${res.current_page}.` : `🕌 تقبل الله! التالي: صفحة ${fmtNum(res.current_page)}.`));
            await this.fetchState();
          } catch (err) {
            showToast(err.message || 'Error', true);
            khPrayed.disabled = false;
          }
        });
      }

      // Shared Audit Recorder bindings (Attention & Running Late)
      const auditStart = document.getElementById('btn-prayer-audit-start');
      if (auditStart) {
        auditStart.addEventListener('click', () => this.startAuditRecording(auditStart.getAttribute('data-mode')));
      }
      const auditStop = document.getElementById('btn-prayer-audit-stop');
      if (auditStop) auditStop.addEventListener('click', () => this.stopAuditRecording());

      const auditRetry = document.getElementById('btn-prayer-audit-retry');
      if (auditRetry) {
        auditRetry.addEventListener('click', () => {
          const mode = this.auditMode;
          this.cleanupAuditRecording();
          this.auditPhase = 'idle';
          this.startAuditRecording(mode);
        });
      }

      const auditQari = document.getElementById('btn-audit-qari');
      if (auditQari) {
        auditQari.addEventListener('click', () => {
          if (this.auditMode === 'attention' && this.state && this.state.attention) {
            this.playQariRange(mapVerses(this.state.attention.page_verses || []));
          } else if (this.auditMode === 'late' && this.state && this.state.late) {
            const batch = this.state.late.current_batch || [];
            this.playQariRange(batch.reduce((acc, b) => acc.concat(mapVerses(b.verses)), []));
          }
        });
      }
      const auditStopQari = document.getElementById('btn-audit-stop-qari');
      if (auditStopQari) auditStopQari.addEventListener('click', () => this.stopAudio());

      const auditPass = document.getElementById('btn-prayer-audit-pass');
      if (auditPass) {
        auditPass.addEventListener('click', async () => {
          auditPass.disabled = true;
          this.stopAudio();
          try {
            await API.call('prayer/attention_action.php', {
              method: 'POST',
              body: { action: 'pass_audit' },
              redirectOn401: true,
            });
            this.cleanupAuditRecording();
            this.auditPhase = 'idle';
            await this.fetchState();
          } catch (err) {
            showToast(err.message || 'Error', true);
            auditPass.disabled = false;
          }
        });
      }

      const latePrayed = document.getElementById('btn-late-prayed-batch');
      if (latePrayed) {
        latePrayed.addEventListener('click', async () => {
          const batch = (this.state && this.state.late && this.state.late.current_batch) || [];
          const ids = batch.map((b) => b.id);
          if (!ids.length) return;
          latePrayed.disabled = true;
          this.stopAudio();
          try {
            await API.call('prayer/late_action.php', {
              method: 'POST',
              body: { ids },
              redirectOn401: true,
            });
            this.cleanupAuditRecording();
            this.auditPhase = 'idle';
            showToast(isEn() ? '🕌 Late pages prayed & cleared!' : '🕌 تقبل الله! تم إتمام صفحات المتأخرين.');
            await this.fetchState();
          } catch (err) {
            showToast(err.message || 'Error', true);
            latePrayed.disabled = false;
          }
        });
      }
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => PrayerApp.init());
  } else {
    PrayerApp.init();
  }
})();
