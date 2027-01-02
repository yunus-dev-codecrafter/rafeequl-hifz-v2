'use strict';

/* ==========================================================================
   Rafeequl Hifz — Shared Oral Recitation Quiz Engine ("ما الآية التي بعدها؟")
   Used by Special Attention (hifz.js) and Tikrar (tikrar.js).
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

  function fmtVerseRef(v, en) {
    if (!v) return '';
    if (typeof formatWaqfArabicLabel === 'function' && v.isWaqfSegment) {
      return formatWaqfArabicLabel(v, fmtNum, false);
    }
    return en ? `v.${v.ayah}` : `آية ${fmtNum(v.ayah)}`;
  }

  function fmtChainChip(v, en) {
    if (!v) return '';
    if (typeof formatWaqfArabicLabel === 'function' && v.isWaqfSegment) {
      return `${v.surahName} ${formatWaqfArabicLabel(v, fmtNum, true)}`;
    }
    return `${v.surahName} ${fmtNum(v.ayah)}`;
  }

  function tr(key, fallback) {
    try {
      if (window.I18N && typeof I18N.t === 'function') {
        const v = I18N.t(key);
        if (v != null && v !== key) return v;
      }
    } catch (e) {}
    return fallback;
  }

  class OralQuizEngine {
    constructor(opts) {
      this.opts = opts || {};
      this.totalRounds = opts.totalRounds || 10;
      this.timeLimitMs = opts.timeLimitMs || 30000;
      this.idPrefix = opts.idPrefix || 'oq';
      this.showCircles = !!opts.showCircles;

      this.steps = [];
      this.index = 0;
      this.roundsCompleted = 0;
      this.attempts = 0;
      this.phase = 'ready'; // 'ready' | 'recording' | 'review' | 'help'
      this.chain = [];
      this.playbackRate = 1;

      this.timerId = null;
      this.deadline = 0;
      this.recordingPending = false;
      this.recording = false;
      this.recordingStopping = false;
      this.autoRecordAttempted = false;
      this.preReciting = false;
      this.prevAnchorRecited = false;
      this.timedOut = false;
      this.recordedUrl = null;
      this.mediaRecorder = null;
      this.mediaStream = null;
      this.recordingChunks = [];
      this.recordingSession = 0;
      this.waveCtrl = null;
      this.stopWatchdogTimer = null;
    }

    buildSteps(verses, prevVerse) {
      const list = verses || [];
      if (!list.length) return [];
      const steps = [];
      if (prevVerse) {
        steps.push({ anchor: prevVerse, expected: list[0], isPrevPageAnchor: true });
      }
      for (let i = 0; i < list.length - 1; i++) {
        steps.push({ anchor: list[i], expected: list[i + 1], isPrevPageAnchor: false });
      }
      return steps;
    }

    clearTimers() {
      if (this.timerId) {
        clearInterval(this.timerId);
        this.timerId = null;
      }
    }

    cleanupRecording() {
      this.recordingSession += 1;
      this.clearTimers();
      if (this.waveCtrl && typeof this.waveCtrl.stop === 'function') {
        this.waveCtrl.stop();
      }
      this.waveCtrl = null;
      if (this.stopWatchdogTimer) {
        clearTimeout(this.stopWatchdogTimer);
        this.stopWatchdogTimer = null;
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
      if (this.recordedUrl) {
        URL.revokeObjectURL(this.recordedUrl);
        this.recordedUrl = null;
      }
      this.recordingPending = false;
      this.recording = false;
      this.recordingStopping = false;
      this.preReciting = false;
      this.recordingChunks = [];
    }

    startRound(verses, prevVerse, resetRounds = false, shouldPaint = true) {
      this.cleanupRecording();
      if (this.opts.stopAudio) this.opts.stopAudio();
      if (resetRounds) {
        this.roundsCompleted = 0;
        this.attempts = 0;
      }
      this.steps = this.buildSteps(verses, prevVerse);
      this.index = 0;
      this.phase = 'ready';
      this.autoRecordAttempted = false;
      this.preReciting = false;
      this.prevAnchorRecited = false;
      this.timedOut = false;
      this.chain = this.steps.length ? [this.steps[0].anchor] : [];
      if (shouldPaint && this.opts.paint) this.opts.paint();
    }

    startTimer() {
      this.clearTimers();
      this.deadline = Date.now() + this.timeLimitMs;
      const p = this.idPrefix;
      const tick = () => {
        const pill = document.getElementById(`${p}-timer-pill`);
        const numEl = document.getElementById(`${p}-timer-num`);
        const barEl = document.getElementById(`${p}-timer-bar`);
        if (!pill || !numEl || !barEl) { this.clearTimers(); return; }
        const remMs = Math.max(0, this.deadline - Date.now());
        const remSec = Math.ceil(remMs / 1000);
        const pct = Math.max(0, Math.min(100, (remMs / this.timeLimitMs) * 100));
        numEl.textContent = isEn() ? `${remSec}s` : `${fmtNum(remSec)} ث`;
        barEl.style.width = `${pct.toFixed(1)}%`;
        pill.classList.toggle('is-warn', remSec <= 10 && remSec > 5);
        pill.classList.toggle('is-danger', remSec <= 5);
        barEl.classList.toggle('is-warn', remSec <= 10 && remSec > 5);
        barEl.classList.toggle('is-danger', remSec <= 5);
        if (remMs <= 0 && this.recording) {
          this.stopRecording(true);
        }
      };
      tick();
      this.timerId = setInterval(tick, 100);
    }

    playPrevAnchorThenRecord(anchor) {
      if (!anchor || !this.preReciting) return;
      const audio = this.opts.ensureAudio ? this.opts.ensureAudio() : null;
      const url = this.opts.audioUrl ? this.opts.audioUrl(anchor.surah, anchor.ayah) : '';
      if (!audio || !url) {
        this.preReciting = false;
        this.autoRecordAttempted = true;
        this.startRecording();
        return;
      }

      const session = this.recordingSession;
      if (this.opts.setPlaying) this.opts.setPlaying(true);

      const proceedToRecord = () => {
        if (session !== this.recordingSession || !this.preReciting) return;
        this.preReciting = false;
        if (this.opts.setPlaying) this.opts.setPlaying(false);
        audio.onended = null;
        audio.onerror = null;
        this.autoRecordAttempted = true;
        if (!this.opts.isActive || this.opts.isActive()) {
          if (this.phase === 'ready') this.startRecording();
        }
      };

      if (typeof playQuranAudioSegment === 'function' && anchor.audioStartSec !== undefined) {
        playQuranAudioSegment(
          audio,
          url,
          anchor.audioStartSec,
          anchor.audioEndSec,
          proceedToRecord,
          proceedToRecord
        );
      } else {
        audio.onended = proceedToRecord;
        audio.onerror = proceedToRecord;
        audio.src = url;
        try {
          const pr = audio.play();
          if (pr && typeof pr.catch === 'function') pr.catch(() => proceedToRecord());
        } catch (e) {
          proceedToRecord();
        }
      }
    }

    skipPreRecite() {
      if (!this.preReciting) return;
      this.preReciting = false;
      if (this.opts.stopAudio) this.opts.stopAudio();
      this.autoRecordAttempted = true;
      this.startRecording();
    }

    async startRecording() {
      if (this.recording || this.recordingPending || this.phase !== 'ready') return;
      const supported = this.opts.isRecordingSupported ? this.opts.isRecordingSupported() : (typeof MediaRecorder !== 'undefined');
      if (!supported) {
        if (typeof showToast === 'function') showToast(tr('page_mic_unsupported', 'التسجيل الصوتي غير مدعوم في هذا المتصفح.'), true);
        return;
      }
      if (this.opts.stopAudio) this.opts.stopAudio();
      this.cleanupRecording();
      this.timedOut = false;

      const session = this.recordingSession;
      this.recordingPending = true;
      if (this.opts.paint) this.opts.paint();

      let stream;
      try {
        stream = await this.opts.requestMic();
      } catch (err) {
        if (session === this.recordingSession) {
          this.recordingPending = false;
          if (typeof showToast === 'function') {
            showToast(tr('page_mic_permission_denied', 'تعذر الوصول إلى الميكروفون. يرجى السماح بالإذن لبدء التسميع.'), true);
          }
          if (this.opts.paint) this.opts.paint();
        }
        return;
      }

      this.recordingPending = false;
      if (session !== this.recordingSession) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      this.mediaStream = stream;
      const chunks = this.recordingChunks = [];
      const mimeType = this.opts.getBestMimeType ? this.opts.getBestMimeType() : '';
      let recorder;
      try {
        recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
      } catch (e) {
        try {
          recorder = new MediaRecorder(stream);
        } catch (err) {
          stream.getTracks().forEach((t) => t.stop());
          this.mediaStream = null;
          if (typeof showToast === 'function') showToast(tr('page_recording_failed', 'تعذر بدء التسجيل. يمكنك إعادة المحاولة.'), true);
          if (this.opts.paint) this.opts.paint();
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
        this.phase = 'ready';
        if (typeof showToast === 'function') showToast(tr('page_recording_failed', 'حدث خطأ أثناء التسجيل.'), true);
        if (this.opts.paint) this.opts.paint();
      };

      let finished = false;
      const finalize = (blob) => {
        if (finished || session !== this.recordingSession) return;
        finished = true;
        if (this.stopWatchdogTimer) {
          clearTimeout(this.stopWatchdogTimer);
          this.stopWatchdogTimer = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        if (this.mediaStream === stream) this.mediaStream = null;
        if (this.mediaRecorder === recorder) this.mediaRecorder = null;
        if (this.waveCtrl && typeof this.waveCtrl.stop === 'function') this.waveCtrl.stop();
        this.waveCtrl = null;

        if (blob && blob.size > 0) {
          this.recordedUrl = URL.createObjectURL(blob);
        }
        this.recording = false;
        this.recordingStopping = false;
        this.phase = 'review';
        if (this.opts.paint) this.opts.paint();

        const player = document.getElementById(`${this.idPrefix}-recorded-audio`);
        if (this.recordedUrl && player) {
          player.src = this.recordedUrl;
          player.playbackRate = this.playbackRate || 1;
          try {
            const pr = player.play();
            if (pr && typeof pr.catch === 'function') pr.catch(() => {});
          } catch (e) {}
        }
      };

      recorder.onstop = () => {
        if (session !== this.recordingSession) {
          stream.getTracks().forEach((t) => t.stop());
          if (this.mediaStream === stream) this.mediaStream = null;
          return;
        }
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        finalize(new Blob(chunks, { type: finalMime }));
      };

      this.recording = true;
      this.phase = 'recording';
      try {
        recorder.start(250);
      } catch (e) {
        stream.getTracks().forEach((t) => t.stop());
        this.mediaStream = null;
        this.mediaRecorder = null;
        this.recording = false;
        this.phase = 'ready';
        if (typeof showToast === 'function') showToast(tr('page_recording_failed', 'تعذر بدء التسجيل.'), true);
        if (this.opts.paint) this.opts.paint();
        return;
      }

      if (this.opts.paint) this.opts.paint();
      if (window.StudioRecorderUI && typeof StudioRecorderUI.startWaveform === 'function') {
        this.waveCtrl = StudioRecorderUI.startWaveform(
          `${this.idPrefix}-recording-wave`,
          stream,
          () => false,
          () => this.recording
        );
      }
      this.startTimer();
    }

    stopRecording(isTimeout = false) {
      if (this.recordingStopping || !this.recording) return;
      this.timedOut = !!isTimeout;
      this.recordingStopping = true;
      this.clearTimers();
      if (this.waveCtrl && typeof this.waveCtrl.stop === 'function') this.waveCtrl.stop();
      this.waveCtrl = null;
      const stopBtn = document.getElementById(`${this.idPrefix}-stop-record`);
      if (stopBtn) {
        stopBtn.disabled = true;
        stopBtn.textContent = '⏳ ' + tr('page_recording_finishing', 'جارٍ تجهيز التسجيل…');
      }
      this.recording = false;
      const recorder = this.mediaRecorder;
      const stopSession = this.recordingSession;
      if (recorder && recorder.state !== 'inactive') {
        if (this.stopWatchdogTimer) clearTimeout(this.stopWatchdogTimer);
        this.stopWatchdogTimer = setTimeout(() => {
          if (stopSession === this.recordingSession && this.recordingStopping) {
            try {
              if (typeof recorder.onstop === 'function') recorder.onstop();
            } catch (err) {
              this.recordingStopping = false;
              this.phase = 'review';
              if (this.opts.paint) this.opts.paint();
            }
          }
        }, 1200);
        try {
          recorder.stop();
        } catch (e) {
          try { recorder.onstop(); } catch (err) {
            this.recordingStopping = false;
            this.phase = 'review';
            if (this.opts.paint) this.opts.paint();
          }
        }
        return;
      }
      if (this.mediaStream) {
        this.mediaStream.getTracks().forEach((t) => t.stop());
        this.mediaStream = null;
      }
      this.recordingStopping = false;
      this.phase = 'review';
      if (this.opts.paint) this.opts.paint();
    }

    confirmCorrect() {
      const step = this.steps[this.index];
      if (!step || this.phase !== 'review') return;
      if (this.opts.stopAudio) this.opts.stopAudio();
      this.cleanupRecording();
      this.chain.push(step.expected);
      if (window.AudioEngine && typeof AudioEngine.playSuccess === 'function') AudioEngine.playSuccess();

      this.index += 1;
      this.phase = 'ready';
      this.autoRecordAttempted = false;
      this.preReciting = false;
      this.timedOut = false;

      if (this.index >= this.steps.length) {
        this.roundsCompleted += 1;
        if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') AudioEngine.playCelebration();
        if (this.opts.onRoundComplete) {
          this.opts.onRoundComplete(this.roundsCompleted, this.totalRounds);
        }
      } else if (this.opts.paint) {
        this.opts.paint();
      }
    }

    confirmWrong(verses, prevVerse) {
      if (this.phase !== 'review') return;
      if (this.opts.stopAudio) this.opts.stopAudio();
      this.cleanupRecording();
      this.attempts += 1;
      if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') AudioEngine.playUndo();
      if (typeof showToast === 'function') {
        showToast(
          isEn()
            ? '❌ Incorrect! Restarting round from the first verse...'
            : '❌ تلاوة غير صحيحة! سيتم إعادة الجولة من أول آية...',
          true
        );
      }
      this.startRound(verses, prevVerse, false, true);
    }

    triggerHelp() {
      if (this.phase !== 'recording') return;
      if (this.opts.stopAudio) this.opts.stopAudio();
      this.cleanupRecording();
      this.phase = 'help';
      if (this.opts.paint) this.opts.paint();
    }

    confirmHelpDone(verses, prevVerse) {
      if (this.phase !== 'help') return;
      if (this.opts.stopAudio) this.opts.stopAudio();
      this.cleanupRecording();
      this.attempts += 1;
      if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') AudioEngine.playUndo();
      if (typeof showToast === 'function') {
        showToast(
          isEn()
            ? '🔄 Restarting round from the first verse...'
            : '🔄 سيتم إعادة الجولة من أول آية...',
          false
        );
      }
      this.startRound(verses, prevVerse, false, true);
    }

    afterPaint() {
      if (
        this.phase === 'ready' &&
        !this.recording &&
        !this.recordingPending &&
        !this.recordingStopping &&
        !this.preReciting &&
        this.steps.length > 0 &&
        this.index < this.steps.length
      ) {
        const curStep = this.steps[this.index];
        if (curStep && curStep.isPrevPageAnchor && !this.prevAnchorRecited) {
          this.prevAnchorRecited = true;
          this.preReciting = true;
          if (this.opts.paint) this.opts.paint();
          this.playPrevAnchorThenRecord(curStep.anchor);
        } else if (!this.autoRecordAttempted) {
          this.autoRecordAttempted = true;
          setTimeout(() => {
            if (
              (!this.opts.isActive || this.opts.isActive()) &&
              this.phase === 'ready' &&
              !this.recording &&
              !this.recordingPending &&
              !this.preReciting
            ) {
              this.startRecording();
            }
          }, 0);
        }
      }
    }

    renderHtml(renderOpts = {}) {
      const en = isEn();
      const p = this.idPrefix;
      const step = this.steps[this.index];
      if (!step) {
        return `<div class="consolidation-stage"><p class="hint" style="text-align:center;">${esc(en ? 'Loading quiz...' : 'جارٍ تحميل الاختبار…')}</p></div>`;
      }

      const totalSec = Math.round(this.timeLimitMs / 1000);
      const totalLinks = this.steps.length;
      const pct = totalLinks > 0 ? Math.round((this.index / totalLinks) * 100) : 0;
      const isFirst = this.index === 0;
      const isPlaying = !!(this.opts.isPlaying && this.opts.isPlaying());
      const title = renderOpts.title || (en ? 'What Comes Next? Oral Test' : 'اختبار: ما الآية التي بعدها؟');
      const subtitle = renderOpts.subtitle || (en
        ? `Recite the next ayah within ${totalSec}s, then verify. Any mistake resets the round (${this.totalRounds} clean rounds).`
        : `سمّع الآية التالية غيباً خلال ${fmtNum(totalSec)} ثانية ثم طابق تسجيلك. أي خطأ يُعيد الجولة (${fmtNum(this.totalRounds)} جولات نظيفة).`);

      const circlesHtml = this.showCircles
        ? `<div class="attn-quiz-circles-row">${Array.from({ length: this.totalRounds }, (_, i) => {
            const done = i < this.roundsCompleted;
            const active = i === this.roundsCompleted;
            const cls = done ? 'attn-quiz-circle is-done' : (active ? 'attn-quiz-circle is-active' : 'attn-quiz-circle');
            return `<div class="${cls}" title="${en ? `Round ${i + 1}` : `الجولة ${fmtNum(i + 1)}`}">${done ? '✓' : fmtNum(i + 1)}</div>`;
          }).join('')}</div>`
        : '';

      const chainHtml = this.chain.length > 1
        ? `<details class="tikrar-backward-trail oq-trail-details" dir="rtl">
             <summary class="tikrar-backward-trail-title">
               🔗 ${esc(en ? `Chain so far (${this.chain.length - 1} linked)` : `ما تم ربطه حتى الآن (${fmtNum(this.chain.length - 1)})`)}
             </summary>
             <div class="tikrar-backward-trail-chips" style="margin-top:0.45rem;">
               ${this.chain.map((v, idx) => `<span>${esc(fmtChainChip(v, en))}</span>${idx < this.chain.length - 1 ? '<em>→</em>' : ''}`).join('')}
             </div>
           </details>`
        : '';

      const anchorBadge = step.isPrevPageAnchor
        ? `<span class="tikrar-attempt-chip" style="background:#fef3c7; color:#b45309;">📖 ${esc(en ? 'Last ayah of previous page' : 'آخر آية من الصفحة السابقة')}</span>`
        : (isFirst
            ? `<span class="tikrar-attempt-chip" style="background:#ecfdf5; color:#047857;">🟢 ${esc(en ? 'First ayah of page' : 'أول آية في الصفحة')}</span>`
            : '');

      let phaseHtml = '';
      if (this.preReciting) {
        phaseHtml = `
          <div class="attn-quiz-rec-box">
            <div class="recording-pulse-badge" style="background:rgba(15,118,110,0.12); color:#0f766e; border-color:rgba(15,118,110,0.28); margin-bottom:0.45rem;">
              <span>🔊</span>
              <span>${esc(en ? 'Listening to previous page last ayah...' : 'جارٍ تلاوة آخر آية من الصفحة السابقة...')}</span>
            </div>
            <p class="hint oq-mobile-hide-hint" style="margin:0 0 0.6rem; text-align:center;">
              ${esc(en ? 'Recording starts automatically right after.' : 'سيبدأ التسجيل تلقائياً فور انتهاء القارئ.')}
            </p>
            <button type="button" class="btn btn-ghost btn-sm" id="${p}-skip-prerecite">
              ⏭️ ${esc(en ? 'Skip & Record Now' : 'تخطي وبدء التسجيل الآن')}
            </button>
          </div>`;
      } else if (this.recordingPending) {
        phaseHtml = `
          <div class="attn-quiz-rec-box">
            <div class="consolidation-spinner" aria-hidden="true"></div>
            <p class="hint" style="margin:0.45rem 0 0;">${esc(tr('page_mic_requesting', 'جارٍ تجهيز الميكروفون…'))}</p>
          </div>`;
      } else if (this.phase === 'recording') {
        phaseHtml = `
          <div class="attn-quiz-rec-box is-recording">
            <div class="recording-pulse-badge" style="margin-bottom:0.35rem;">
              <span class="recording-dot"></span>
              <span>${esc(en ? `Recite next ayah now (${totalSec}s)...` : `سمّع الآية التالية غيباً (${fmtNum(totalSec)} ث)...`)}</span>
            </div>
            <div class="studio-wave-wrap" style="width:100%; max-width:340px; margin:0.25rem auto;">
              <canvas id="${p}-recording-wave" class="studio-wave-canvas" width="340" height="44"></canvas>
            </div>
            <div class="consolidation-actions oq-rec-actions">
              <button type="button" class="btn btn-danger btn-stop-record" id="${p}-stop-record">
                ⏹️ ${esc(en ? 'Done Reciting' : 'تم التسميع')}
              </button>
              <button type="button" class="btn btn-ghost" id="${p}-help">
                💡 ${esc(en ? 'Help' : 'مساعدة')}
              </button>
            </div>
          </div>`;
      } else if (this.phase === 'help') {
        phaseHtml = `
          <div class="studio-autostop-banner oq-compact-banner" role="status">
            <span class="studio-autostop-icon">💡</span>
            <div class="studio-autostop-copy">
              <strong>${esc(en ? 'Ayah revealed (Timer stopped)' : 'تم كشف الآية (توقف المؤقت)')}</strong>
              <span>${esc(en ? 'Review below, then restart round.' : 'راجع الآية ثم أعد الجولة من البداية.')}</span>
            </div>
          </div>
          <div class="attn-quiz-reveal-box" dir="rtl">
            <div class="attn-quiz-reveal-label">
              <span>📖 ${esc(en ? 'Next ayah:' : 'الآية التالية:')}</span>
              <span class="tikrar-attempt-chip">${esc(step.expected.surahName)} · ${esc(fmtVerseRef(step.expected, en))}</span>
            </div>
            <p class="attn-quiz-reveal-text">﴿ ${esc(step.expected.text)} ﴾</p>
          </div>
          <div class="attn-quiz-qari-row">
            <button type="button" class="btn btn-ghost btn-sm${isPlaying ? ' hidden' : ''}" id="${p}-qari">
              🔊 ${esc(en ? 'Listen to Qari' : 'استمع للقارئ')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm${!isPlaying ? ' hidden' : ''}" id="${p}-stop-qari">
              ⏹️ ${esc(en ? 'Stop Qari' : 'إيقاف القارئ')}
            </button>
          </div>
          <div class="consolidation-actions" style="justify-content:center; margin-top:0.65rem;">
            <button type="button" class="btn btn-primary btn-record-main" id="${p}-help-done">
              ✓ ${esc(en ? 'Done — Restart Round' : 'تمت المراجعة — إعادة الجولة')}
            </button>
          </div>`;
      } else if (this.phase === 'review') {
        const timeoutBanner = this.timedOut
          ? `<div class="studio-autostop-banner oq-compact-banner" role="status">
               <span class="studio-autostop-icon">⏱️</span>
               <div class="studio-autostop-copy">
                 <strong>${esc(en ? `${totalSec}s elapsed` : `انتهت الـ ${fmtNum(totalSec)} ثانية`)}</strong>
                 <span>${esc(en ? 'Compare your recitation below.' : 'استمع لتلاوتك وطابقها مع الآية.')}</span>
               </div>
             </div>`
          : '';
        const speedPills = [1, 1.25, 1.5].map((sp) => `
          <button type="button" class="studio-speed-pill${(this.playbackRate || 1) === sp ? ' active' : ''}" data-${p}-speed="${sp}">${sp}x</button>
        `).join('');
        const audioPlayerHtml = this.recordedUrl
          ? `<div class="attn-quiz-player-wrap">
               <div class="attn-quiz-player-head">
                 <span>🎧 ${esc(en ? 'Your recitation:' : 'تسجيل تلاوتك:')}</span>
                 <div class="studio-speed-pills">${speedPills}</div>
               </div>
               <audio id="${p}-recorded-audio" class="studio-audio-el" controls src="${esc(this.recordedUrl)}"></audio>
             </div>`
          : `<p class="hint" style="text-align:center;">${esc(en ? 'No audio captured.' : 'لم يتم التقاط صوت.')}</p>`;

        phaseHtml = `
          ${timeoutBanner}
          <div class="attn-quiz-reveal-box" dir="rtl">
            <div class="attn-quiz-reveal-label">
              <span>📖 ${esc(en ? 'Correct next ayah:' : 'الآية الصحيحة التالية:')}</span>
              <span class="tikrar-attempt-chip">${esc(step.expected.surahName)} · ${esc(fmtVerseRef(step.expected, en))}</span>
            </div>
            <p class="attn-quiz-reveal-text">﴿ ${esc(step.expected.text)} ﴾</p>
          </div>
          ${audioPlayerHtml}
          <div class="attn-quiz-qari-row">
            <button type="button" class="btn btn-ghost btn-sm${isPlaying ? ' hidden' : ''}" id="${p}-qari">
              🔊 ${esc(en ? 'Listen to Qari' : 'استمع للقارئ')}
            </button>
            <button type="button" class="btn btn-ghost btn-sm${!isPlaying ? ' hidden' : ''}" id="${p}-stop-qari">
              ⏹️ ${esc(en ? 'Stop Qari' : 'إيقاف القارئ')}
            </button>
          </div>
          <div class="attn-quiz-judge-row">
            <button type="button" class="btn btn-primary attn-quiz-judge-btn is-correct" id="${p}-correct">
              ✓ ${esc(en ? 'Correct — Next' : 'صحيح — التالي')}
            </button>
            <button type="button" class="btn btn-danger attn-quiz-judge-btn is-wrong" id="${p}-wrong">
              ✕ ${esc(en ? 'Wrong — Reset' : 'خطأ — إعادة')}
            </button>
          </div>`;
      } else {
        phaseHtml = `
          <div class="attn-quiz-rec-box">
            <p class="hint oq-mobile-hide-hint" style="margin:0 0 0.65rem; text-align:center;">
              ${esc(en ? `Open the microphone and recite the next ayah within ${totalSec}s.` : `افتح الميكروفون وسمّع الآية التالية خلال ${fmtNum(totalSec)} ثانية.`)}
            </p>
            <button type="button" class="btn btn-primary btn-record-main" id="${p}-start-record">
              🎙️ ${esc(en ? `Open Recorder & Recite (${totalSec}s)` : `افتح المسجل وابدأ التسميع (${fmtNum(totalSec)} ث)`)}
            </button>
          </div>`;
      }

      return `
        <section class="consolidation-stage oq-stage">
          <div class="consolidation-stage-head oq-stage-head">
            <h2>🎙️ ${esc(title)}</h2>
            <p class="hint oq-mobile-hide-hint">${esc(subtitle)}</p>
          </div>

          ${circlesHtml}

          <div class="tikrar-timer-box oq-timer-box">
            <div class="tikrar-timer-top">
              <span class="tikrar-timer-label">
                ${esc(en ? `Round ${this.roundsCompleted + 1}/${this.totalRounds}` : `الجولة ${fmtNum(this.roundsCompleted + 1)}/${fmtNum(this.totalRounds)}`)}
                <em class="tikrar-attempt-chip">${esc(en ? `${this.index + 1}/${totalLinks}` : `${fmtNum(this.index + 1)}/${fmtNum(totalLinks)}`)}</em>
                ${this.attempts > 0 ? `<em class="tikrar-attempt-chip">${esc(en ? `Try ${this.attempts + 1}` : `محاولة ${fmtNum(this.attempts + 1)}`)}</em>` : ''}
              </span>
              <span class="tikrar-timer-pill" id="${p}-timer-pill">
                ⏱️ <strong id="${p}-timer-num">${esc(en ? `${totalSec}s` : `${fmtNum(totalSec)} ث`)}</strong>
              </span>
            </div>
            <div class="tikrar-timer-track" aria-hidden="true">
              <div class="tikrar-timer-bar" id="${p}-timer-bar" style="width:100%;"></div>
            </div>
          </div>

          <div class="consolidation-progress oq-slim-progress">
            <span style="width:${pct}%; background:#d97706;"></span>
          </div>

          <div class="tikrar-drill-box" dir="rtl">
            <div class="tikrar-drill-head">
              <span class="tikrar-drill-pill">🔗 ${esc(en ? 'What comes next?' : 'ما الآية التي بعدها؟')}</span>
              <span class="tikrar-drill-pill">${esc(step.anchor.surahName)} · ${esc(fmtVerseRef(step.anchor, en))}</span>
            </div>
            <div class="tikrar-drill-card tikrar-backward-card">
              <div class="tikrar-backward-anchor-label">
                <span>📍 ${esc(en ? 'Current ayah' : 'الآية الحالية')}</span>
                ${anchorBadge}
              </div>
              <div class="tikrar-drill-prompt-box tikrar-backward-anchor-box oq-anchor-box">
                <p class="tikrar-drill-prompt-text">﴿ ${esc(step.anchor.text)} ﴾</p>
              </div>
              ${phaseHtml}
            </div>
          </div>

          ${chainHtml}
        </section>`;
    }

    bindEvents(getVerses, getPrevVerse) {
      const p = this.idPrefix;
      const skipBtn = document.getElementById(`${p}-skip-prerecite`);
      if (skipBtn) skipBtn.addEventListener('click', () => this.skipPreRecite());

      const startBtn = document.getElementById(`${p}-start-record`);
      if (startBtn) startBtn.addEventListener('click', () => this.startRecording());

      const stopBtn = document.getElementById(`${p}-stop-record`);
      if (stopBtn) stopBtn.addEventListener('click', () => this.stopRecording(false));

      const helpBtn = document.getElementById(`${p}-help`);
      if (helpBtn) helpBtn.addEventListener('click', () => this.triggerHelp());

      const helpDoneBtn = document.getElementById(`${p}-help-done`);
      if (helpDoneBtn) helpDoneBtn.addEventListener('click', () => this.confirmHelpDone(getVerses(), getPrevVerse()));

      const qariBtn = document.getElementById(`${p}-qari`);
      if (qariBtn) {
        qariBtn.addEventListener('click', () => {
          const step = this.steps[this.index];
          if (step && step.expected && this.opts.playQariRange) {
            this.opts.playQariRange([step.expected]);
          }
        });
      }

      const stopQariBtn = document.getElementById(`${p}-stop-qari`);
      if (stopQariBtn) {
        stopQariBtn.addEventListener('click', () => {
          if (this.opts.stopAudio) this.opts.stopAudio();
        });
      }

      const correctBtn = document.getElementById(`${p}-correct`);
      if (correctBtn) correctBtn.addEventListener('click', () => this.confirmCorrect());

      const wrongBtn = document.getElementById(`${p}-wrong`);
      if (wrongBtn) wrongBtn.addEventListener('click', () => this.confirmWrong(getVerses(), getPrevVerse()));

      document.querySelectorAll(`[data-${p}-speed]`).forEach((btn) => {
        btn.addEventListener('click', () => {
          const num = Number(btn.getAttribute(`data-${p}-speed`)) || 1;
          this.playbackRate = num;
          const qp = document.getElementById(`${p}-recorded-audio`);
          if (qp) qp.playbackRate = num;
          document.querySelectorAll(`[data-${p}-speed]`).forEach((b) => {
            b.classList.toggle('active', Number(b.getAttribute(`data-${p}-speed`)) === num);
          });
        });
      });

      const player = document.getElementById(`${p}-recorded-audio`);
      if (player && this.playbackRate && this.playbackRate !== 1) {
        player.playbackRate = this.playbackRate;
      }
    }
  }

  window.OralQuizEngine = OralQuizEngine;
})();
