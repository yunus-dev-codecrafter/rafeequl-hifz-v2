'use strict';

/* ==========================================================================
   Rafeequl Hifz - entry gate
   A single blocking overlay with three sequential steps:
     1. اختبار الكلمات (answer at least 10 studied words correctly)
     2. معاني كلمات القرآن (repetitions for the currently locked word)
     3. بطاقة خطأ واحدة (mistake card practice)
   The gate is re-armed once per browser app-session. It fails open only when
   the API or the optional catalog is unavailable, so a server problem never
   locks the user out of the app.
   ========================================================================== */

(function () {
  const SESSION_KEY = 'rh_entry_gate_done_v6';
  try {
    sessionStorage.removeItem('rh_entry_gate_done');
    sessionStorage.removeItem('rh_entry_gate_done_v2');
    sessionStorage.removeItem('rh_entry_gate_done_v3');
    sessionStorage.removeItem('rh_entry_gate_done_v4');
    sessionStorage.removeItem('rh_entry_gate_done_v5');
  } catch (e) {}
  let alreadyDone = false;
  try { alreadyDone = sessionStorage.getItem(SESSION_KEY) === '1'; } catch (e) {}
  if (alreadyDone) return;

  const KALIMAAT_TEST_ENTRY_MIN = 10;

  const state = {
    data: null,
    quran: null,
    quranPromise: null,
    step: 'kalimaat_test',
    steps: null,
    kalimaatTest: null,
    kalimaat: null,
    gharib: null,
    mistake: null,
    overlay: null,
    busy: false,
  };

  const STEP_ORDER = ['kalimaat_test', 'kalimaat', 'gharib', 'mistake'];
  const STEP_LABELS = {
    kalimaat_test: ['entry_gate_step_kalimaat_test', 'اختبار الكلمات'],
    kalimaat: ['entry_gate_step_kalimaat', 'معاني الكلمات'],
    gharib: ['entry_gate_step_gharib', 'غريب القرآن لابن قتيبة'],
    mistake: ['entry_gate_step_mistake', 'بطاقة الخطأ'],
  };

  function visibleSteps() {
    return STEP_ORDER.filter((key) => !state.steps || state.steps[key] !== false);
  }

  function t(key, fallback, params) {
    try {
      if (window.I18N && typeof I18N.t === 'function') {
        const value = I18N.t(key, params);
        if (value && value !== key) return value;
      }
    } catch (e) {}
    return fallback;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function surahName(id) {
    try {
      if (window.I18N && typeof I18N.getSurahName === 'function') {
        const name = I18N.getSurahName(Number(id));
        if (name) return name;
      }
    } catch (e) {}
    return t('entry_gate_surah', 'سورة') + ' ' + id;
  }

  function mistakeTypeLabel(type) {
    try {
      if (window.I18N && typeof I18N.getMistakeLabel === 'function') {
        return I18N.getMistakeLabel(type);
      }
    } catch (e) {}
    return type || '';
  }

  function mistakeTypeClass(type) {
    if (type === 'TRANSITION_FAILURE') return 'is-transition';
    if (type === 'MUTASHABIHAT') return 'is-mutashabihat';
    return 'is-ayah';
  }

  /** Normalise just enough to highlight the same option the server graded. */
  function kalSame(a, b) {
    const norm = (value) => String(value == null ? '' : value)
      .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[\u060C\u061B\u061F\u066A-\u066D\u06D4]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return norm(a) === norm(b);
  }

  /**
   * One test session per browser app-session. The API counts only the first
   * correct answer per word per session, so mastery needs three separate app
   * sessions rather than three clicks in one sitting.
   */
  function appTestSession() {
    const key = 'rh_kalimaat_test_session';
    let session = '';
    try {
      session = sessionStorage.getItem(key) || '';
    } catch (e) {}
    if (/^[a-f0-9]{32}$/i.test(session)) return session;

    const bytes = new Uint8Array(16);
    try {
      if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
        window.crypto.getRandomValues(bytes);
      } else {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
    } catch (e) {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    session = Array.prototype.map.call(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    try { sessionStorage.setItem(key, session); } catch (e) {}
    return session;
  }

  async function api(path, options) {
    const opts = Object.assign({ credentials: 'same-origin', headers: { Accept: 'application/json' } }, options || {});
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers = Object.assign({}, opts.headers, { 'Content-Type': 'application/json' });
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, opts);
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      data = { success: false, error: 'Invalid server response.' };
    }
    return { ok: res.ok, status: res.status, data };
  }

  function markDone() {
    try { sessionStorage.setItem(SESSION_KEY, '1'); } catch (e) {}
    if (state.overlay && state.overlay.parentNode) {
      state.overlay.parentNode.removeChild(state.overlay);
    }
    state.overlay = null;
    document.body.classList.remove('entry-gate-open');
    document.dispatchEvent(new CustomEvent('entrygate:done'));
  }

  function updateSteps() {
    if (!state.overlay) return;
    state.overlay.querySelectorAll('[data-entry-step]').forEach((el) => {
      const step = el.dataset.entryStep;
      const active = step === state.step;
      el.classList.toggle('is-active', active);
      const done = (step === 'kalimaat_test' && state.kalimaatTest && state.kalimaatTest.done)
        || (step === 'kalimaat' && state.kalimaat && state.kalimaat.done)
        || (step === 'gharib' && state.gharib && state.gharib.done)
        || (step === 'mistake' && state.mistake && state.mistake.done);
      el.classList.toggle('is-done', !!done);
    });
  }

  function shell(kicker, title, subtitle, bodyHtml) {
    return `
      <div class="entry-gate-top">
        <div>
          <span class="entry-gate-kicker">${esc(kicker)}</span>
          <div class="entry-gate-steps" aria-label="${esc(t('entry_gate_steps', 'خطوات الدخول'))}">
            ${visibleSteps().map((key) => {
              const label = STEP_LABELS[key];
              return `<span class="entry-gate-step" data-entry-step="${key}">${esc(t(label[0], label[1]))}</span>`;
            }).join('')}
          </div>
        </div>
        <span class="entry-gate-lock" aria-hidden="true">🔒</span>
      </div>
      <div class="entry-gate-heading">
        <h2 id="entry-gate-title">${esc(title)}</h2>
        <p>${esc(subtitle)}</p>
      </div>
      <div class="entry-gate-body">${bodyHtml}</div>`;
  }

  function render(html) {
    if (!state.overlay) return;
    const card = state.overlay.querySelector('.entry-gate-card');
    if (card) card.innerHTML = html;
    updateSteps();
  }

  function progressHtml(value, max, label) {
    const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
    return `
      <div class="entry-gate-progress">
        <div class="entry-gate-progress-head"><span>${esc(label)}</span><strong>${value} / ${max}</strong></div>
        <div class="entry-gate-progress-track"><span style="width:${pct}%"></span></div>
      </div>`;
  }

  function wordCardHtml(word, showMeaning) {
    return `
      <div class="entry-gate-word-card" dir="rtl">
        <div class="entry-gate-word">${esc(word.text)}</div>
        <div class="entry-gate-kind">${word.kind === 'expression'
          ? esc(t('entry_gate_kind_expression', 'تعبير قرآني'))
          : esc(t('entry_gate_kind_word', 'كلمة قرآنية'))}</div>
        ${showMeaning ? `<div class="entry-gate-meaning">${esc(word.meaning)}</div>` : ''}
        <div class="entry-gate-ref">
          <span>${esc(surahName(word.surah_number))}</span>
          <span>${esc(t('entry_gate_ayah', 'الآية'))} ${Number(word.ayah_number) || ''}</span>
          <span>${esc(t('entry_gate_page', 'صفحة'))} ${Number(word.page_number) || ''}</span>
        </div>
        ${word.book ? `<div class="entry-gate-book">${esc(word.book)}</div>` : ''}
      </div>`;
  }

  /* ------------------------------------------------------------------------
     Step 1: kalimat test (>= 10 correct answers)
     ------------------------------------------------------------------------ */

  function startKalimaatTest() {
    const payload = state.data && state.data.kalimaat;
    if (!payload || !payload.available || !payload.test_available) {
      nextAfterTest();
      return;
    }
    // Never require more questions than the pool actually holds. A user who has
    // studied, say, 7 words cannot answer 10 *distinct* ones, which is why the
    // test used to loop on the same card. Cap the target to the pool size so
    // every required question is a different studied word.
    const pool = Math.max(1, Number(payload.test_pool) || 0);
    state.step = 'kalimaat_test';
    state.kalimaatTest = {
      done: 0,
      target: Math.min(KALIMAAT_TEST_ENTRY_MIN, pool),
      question: null,
      result: null,
      asked: [],
      session: appTestSession(),
    };
    renderKalimaatTest();
    loadKalimaatTestQuestion();
  }

  async function loadKalimaatTestQuestion() {
    const kt = state.kalimaatTest;
    if (!kt) return;
    kt.asked = kt.asked || [];
    kt.result = null;
    kt.question = null;
    renderKalimaatTest();
    try {
      // Send the words already asked so the server never repeats a question
      // while other studied words remain, and cache-bust the GET so no stale
      // response can hand back the same card.
      const exclude = kt.asked.join(',');
      const url = '../api/kalimaat/test.php?t=' + Date.now()
        + (exclude ? '&exclude=' + encodeURIComponent(exclude) : '');
      const { ok, data } = await api(url, { method: 'GET', cache: 'no-store' });
      if (state.kalimaatTest !== kt) return;
      if (!ok || !data || !data.success) {
        const status = document.getElementById('entry-gate-status');
        if (status) status.textContent = (data && data.error) || t('entry_gate_network_error', 'تعذر الاتصال بالخادم. أعد المحاولة.');
        return;
      }
      if (data.state === 'NO_POOL' || !data.question) {
        // Every studied word has been asked once. Start a fresh pass so the
        // user can still reach the required number of correct answers instead
        // of ending early, then stop only when there is truly no pool.
        if (kt.asked.length && kt.done < kt.target) {
          kt.asked = [];
          loadKalimaatTestQuestion();
          return;
        }
        showKalimaatTestDone();
        return;
      }
      kt.question = data.question;
      renderKalimaatTest();
    } catch (e) {
      const status = document.getElementById('entry-gate-status');
      if (status) status.textContent = t('entry_gate_network_error', 'تعذر الاتصال بالخادم. أعد المحاولة.');
    }
  }

  function renderKalimaatTest() {
    const kt = state.kalimaatTest;
    if (!kt) return;
    const q = kt.question;
    const word = (q && q.word) || null;
    const options = (q && q.options) || [];
    const result = kt.result;

    const optionsHtml = options.length ? `
      <div class="kalimaat-options">
        ${options.map((option, index) => {
          let cls = '';
          if (result) {
            if (kalSame(option.text, result.correct_meaning)) cls = 'is-correct';
            else if (kalSame(option.text, result.selected_meaning)) cls = 'is-wrong';
          }
          return `
            <button type="button" class="kalimaat-option ${cls}" data-test-option="${esc(option.id)}" data-test-meaning="${esc(option.text)}" ${result ? 'disabled' : ''}>
              <span class="kalimaat-option-index">${Number(index) + 1}</span>
              <span>${esc(option.text)}</span>
            </button>`;
        }).join('')}
      </div>` : '';

    let feedbackHtml = '';
    if (result) {
      feedbackHtml = result.correct
        ? `<div class="kalimaat-test-feedback is-correct">✓ ${esc(t('entry_gate_test_correct', 'إجابة صحيحة!'))}</div>`
        : `<div class="kalimaat-test-feedback is-wrong">${esc(t('kalimaat_test_wrong', 'الإجابة الصحيحة: {meaning}', { meaning: result.correct_meaning || '' }))}</div>`;
    }

    const body = `
      ${progressHtml(kt.done, kt.target, t('entry_gate_test_progress', 'الإجابات الصحيحة'))}
      ${word ? wordCardHtml(word, false) : `<div class="entry-gate-loading">${esc(t('entry_gate_test_loading', 'جارٍ تحضير السؤال...'))}</div>`}
      ${optionsHtml}
      ${feedbackHtml}
      ${result ? `
        <div class="entry-gate-actions">
          <button type="button" class="btn btn-primary entry-gate-main-btn" id="entry-gate-test-next">
            ${esc(t('kalimaat_test_next', 'سؤال جديد'))}
          </button>
        </div>` : ''}
      <p class="entry-gate-hint" id="entry-gate-status">
        ${esc(t('entry_gate_test_hint', 'اختر المعنى الصحيح للكلمة. تُحسب الإجابة الصحيحة فقط.'))}
      </p>`;

    render(shell(
      t('entry_gate_kicker', 'بوابة الدخول'),
      t('entry_gate_test_title', 'اختبار معاني الكلمات'),
      t('entry_gate_test_sub', 'أجب صحيحًا عن ١٠ كلمات قبل المتابعة'),
      body
    ));

    document.querySelectorAll('[data-test-option]').forEach((btn) => {
      btn.addEventListener('click', () => answerKalimaatTest(btn.getAttribute('data-test-meaning')));
    });
    const next = document.getElementById('entry-gate-test-next');
    if (next) next.addEventListener('click', loadKalimaatTestQuestion);
  }

  async function answerKalimaatTest(selectedMeaning) {
    const kt = state.kalimaatTest;
    if (state.busy || !kt || !kt.question || kt.result) return;
    const word = kt.question.word || {};
    state.busy = true;
    const optBtns = document.querySelectorAll('[data-test-option]');
    optBtns.forEach((btn) => { btn.disabled = true; });
    const status = document.getElementById('entry-gate-status');
    if (status) status.textContent = t('entry_gate_saving', 'جارٍ الحفظ...');

    try {
      const { ok, data } = await api('../api/kalimaat/test_answer.php', {
        method: 'POST',
        body: {
          word_key: word.key,
          selected_meaning: selectedMeaning,
          test_session: kt.session || appTestSession(),
        },
      });

      if (!ok || !data || !data.success) {
        // A 409 means the question is stale (the word is no longer in the
        // user's progress). Reload a fresh question instead of a dead card.
        if (data && data.code) {
          loadKalimaatTestQuestion();
          return;
        }
        if (status) status.textContent = (data && (data.exception || data.error)) || t('entry_gate_error', 'تعذر الحفظ. أعد المحاولة.');
        optBtns.forEach((btn) => { btn.disabled = false; });
        return;
      }

      kt.result = Object.assign({}, data, { selected_meaning: selectedMeaning });
      kt.asked = kt.asked || [];
      const answeredKey = String(word.key || '');
      if (answeredKey && kt.asked.indexOf(answeredKey) === -1) kt.asked.push(answeredKey);
      if (data.correct) kt.done += 1;
      if (kt.done >= kt.target) {
        showKalimaatTestDone();
        return;
      }
      renderKalimaatTest();
    } catch (e) {
      if (status) status.textContent = t('entry_gate_network_error', 'تعذر الاتصال بالخادم. أعد المحاولة.');
      optBtns.forEach((btn) => { btn.disabled = false; });
    } finally {
      state.busy = false;
    }
  }

  function showKalimaatTestDone() {
    const kt = state.kalimaatTest;
    if (!kt) return;
    kt.done = true;
    const body = `
      <div class="entry-gate-success" role="status">
        <span class="entry-gate-success-icon" aria-hidden="true">✓</span>
        <div>
          <strong>${esc(t('entry_gate_test_done_title', 'أتممت اختبار الكلمات'))}</strong>
          <p>${esc(t('entry_gate_test_done_desc', 'أجبت صحيحًا عن العدد المطلوب. تابع الآن إلى تكرار الكلمات.'))}</p>
        </div>
      </div>
      <div class="entry-gate-actions">
        <button type="button" class="btn btn-primary entry-gate-main-btn" id="entry-gate-test-next">
          ${esc(t('entry_gate_next', 'التالي'))} ←
        </button>
      </div>`;
    render(shell(
      t('entry_gate_kicker', 'بوابة الدخول'),
      t('entry_gate_test_title', 'اختبار معاني الكلمات'),
      t('entry_gate_step_done', 'تمت الخطوة'),
      body
    ));
    const next = document.getElementById('entry-gate-test-next');
    if (next) next.addEventListener('click', nextAfterTest);
  }

  function nextAfterTest() {
    const kalimaat = state.data && state.data.kalimaat;
    if (kalimaat && kalimaat.available && kalimaat.locked) {
      startKalimaat();
      return;
    }
    startMistake();
  }

  /* ------------------------------------------------------------------------
     Step 2: kalimat repetition
     ------------------------------------------------------------------------ */

  function startKalimaat() {
    const payload = state.data && state.data.kalimaat;
    if (!payload || !payload.available || !payload.locked) {
      startMistake();
      return;
    }

    const word = payload.locked;
    const remaining = Math.max(0, Number(word.remaining) || 0);
    const target = Math.max(1, Math.min(25, remaining));

    state.step = 'kalimaat';
    state.kalimaat = {
      done: 0,
      target,
      word,
      startCount: Number(word.repeat_count) || 0,
    };
    renderKalimaat();
  }

  function renderKalimaat() {
    const k = state.kalimaat;
    if (!k) return;
    const word = k.word;
    const body = `
      ${progressHtml(k.done, k.target, t('entry_gate_this_entry', 'هذا الدخول'))}
      ${wordCardHtml(word, true)}
      <div class="entry-gate-lifetime">
        <span>${esc(t('entry_gate_lifetime', 'إجمالي التكرار'))}</span>
        <strong>${Number(word.repeat_count) || 0} / 500</strong>
      </div>
      <div class="entry-gate-actions">
        <button type="button" class="btn btn-primary entry-gate-main-btn" id="entry-gate-repeat">
          <span>${esc(t('entry_gate_repeat_btn', 'تم التكرار'))}</span>
          <span aria-hidden="true">+1</span>
        </button>
      </div>
      <p class="entry-gate-hint" id="entry-gate-status">
        ${esc(t('entry_gate_kalimaat_hint', 'راجع الكلمة ثم اضغط «تم التكرار». يلزم إتمام العدد المطلوب قبل دخول التطبيق.'))}
      </p>`;

    render(shell(
      t('entry_gate_kicker', 'بوابة الدخول'),
      t('entry_gate_kalimaat_title', 'معاني كلمات القرآن'),
      t('entry_gate_kalimaat_sub', 'مراجعة قصيرة قبل بدء المهام'),
      body
    ));

    const btn = document.getElementById('entry-gate-repeat');
    if (btn) btn.addEventListener('click', repeatKalimaat);
  }

  async function repeatKalimaat() {
    if (state.busy || !state.kalimaat) return;
    const k = state.kalimaat;
    state.busy = true;
    const btn = document.getElementById('entry-gate-repeat');
    if (btn) btn.disabled = true;
    const status = document.getElementById('entry-gate-status');
    if (status) status.textContent = t('entry_gate_saving', 'جارٍ الحفظ...');

    try {
      const { ok, data } = await api('../api/kalimaat/repeat.php', {
        method: 'POST',
        body: { word_key: k.word.key, amount: 1 },
      });

      if (ok && data && data.success) {
        k.done += 1;
        k.word = data.word || k.word;
        if (k.done >= k.target || data.completed || (data.word && data.word.status !== 'LOCKED')) {
          showKalimaatDone();
          return;
        }
        renderKalimaat();
      } else if (data && data.code === 'NOT_LOCKED') {
        k.done = k.target;
        showKalimaatDone();
      } else {
        if (status) status.textContent = (data && (data.exception || data.error)) || t('entry_gate_error', 'تعذر الحفظ. أعد المحاولة.');
        if (btn) btn.disabled = false;
      }
    } catch (e) {
      if (status) status.textContent = t('entry_gate_network_error', 'تعذر الاتصال بالخادم. أعد المحاولة.');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  function showKalimaatDone() {
    const k = state.kalimaat;
    if (!k) return;
    k.done = true;
    const body = `
      <div class="entry-gate-success" role="status">
        <span class="entry-gate-success-icon" aria-hidden="true">✓</span>
        <div>
          <strong>${esc(t('entry_gate_kalimaat_done_title', 'أتممت مراجعة الكلمة'))}</strong>
          <p>${esc(t('entry_gate_kalimaat_done_desc', 'وصلت الكلمة إلى العدد المطلوب لهذا الدخول. يمكنك متابعة التكرار لاحقًا من صفحة معاني الكلمات.'))}</p>
        </div>
      </div>
      ${wordCardHtml(k.word, false)}
      <div class="entry-gate-actions">
        <button type="button" class="btn btn-primary entry-gate-main-btn" id="entry-gate-next">
          ${esc(t('entry_gate_next', 'التالي'))} ←
        </button>
      </div>`;
    render(shell(
      t('entry_gate_kicker', 'بوابة الدخول'),
      t('entry_gate_kalimaat_title', 'معاني كلمات القرآن'),
      t('entry_gate_step_done', 'تمت الخطوة'),
      body
    ));
    const next = document.getElementById('entry-gate-next');
    if (next) next.addEventListener('click', startGharib);
  }

  /* ------------------------------------------------------------------------
     Step 2b: Gharib al-Quran by Ibn Qutaybah (25x with audio)
     ------------------------------------------------------------------------ */

  function startGharib() {
    const payload = state.data && state.data.gharib;
    if (!payload || !payload.available || !payload.locked) {
      startMistake();
      return;
    }

    const word = payload.locked;
    const remaining = Math.max(0, (Number(word.target) || 500) - (Number(word.repeat_count) || 0));
    const entryMin = Number(payload.entry_min) || 25;
    const target = Math.max(1, Math.min(entryMin, remaining || entryMin));

    state.step = 'gharib';
    state.gharib = {
      done: 0,
      target,
      word,
      startCount: Number(word.repeat_count) || 0,
    };
    renderGharib();
  }

  function renderGharib() {
    const g = state.gharib;
    if (!g) return;
    const word = g.word;
    const body = `
      ${progressHtml(g.done, g.target, 'هذا الدخول (٢٥ تكرار)')}
      ${wordCardHtml(word, true)}
      <div class="entry-gate-lifetime">
        <span>إجمالي التكرار في غريب ابن قتيبة</span>
        <strong>${Number(word.repeat_count) || 0} / ${Number(word.target) || 500}</strong>
      </div>
      <div class="entry-gate-actions">
        <button type="button" class="btn btn-primary entry-gate-main-btn" id="entry-gate-gharib-repeat">
          <span>${esc(t('entry_gate_repeat_btn', 'تم التكرار'))}</span>
          <span aria-hidden="true">+1</span>
        </button>
      </div>
      <p class="entry-gate-hint" id="entry-gate-status">
        اقرأ الكلمة وتفسير ابن قتيبة وكرّرها ٢٥ مرة قبل دخول التطبيق.
      </p>`;

    render(shell(
      t('entry_gate_kicker', 'بوابة الدخول'),
      'غريب القرآن لابن قتيبة',
      'من الفاتحة إلى الناس · دراسة متسلسلة',
      body
    ));

    const btn = document.getElementById('entry-gate-gharib-repeat');
    if (btn) btn.addEventListener('click', repeatGharib);
  }

  async function repeatGharib() {
    if (state.busy || !state.gharib) return;
    const g = state.gharib;
    state.busy = true;
    const btn = document.getElementById('entry-gate-gharib-repeat');
    if (btn) btn.disabled = true;
    const status = document.getElementById('entry-gate-status');
    if (status) status.textContent = t('entry_gate_saving', 'جارٍ الحفظ...');

    try {
      const { ok, data } = await api('../api/gharib/repeat.php', {
        method: 'POST',
        body: { word_key: g.word.key, amount: 1 },
      });

      if (ok && data && data.success) {
        g.done += 1;
        g.word = data.word || g.word;
        if (g.done >= g.target || data.completed || (data.word && data.word.status !== 'LOCKED')) {
          showGharibDone();
          return;
        }
        renderGharib();
      } else if (data && data.code === 'NOT_LOCKED') {
        g.done = g.target;
        showGharibDone();
      } else {
        if (status) status.textContent = (data && (data.exception || data.error)) || t('entry_gate_error', 'تعذر الحفظ. أعد المحاولة.');
        if (btn) btn.disabled = false;
      }
    } catch (e) {
      if (status) status.textContent = t('entry_gate_network_error', 'تعذر الاتصال بالخادم. أعد المحاولة.');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  function showGharibDone() {
    const g = state.gharib;
    if (!g) return;
    g.done = true;
    const body = `
      <div class="entry-gate-success" role="status">
        <span class="entry-gate-success-icon" aria-hidden="true">✓</span>
        <div>
          <strong>أتممت تكرار كلمة غريب القرآن لابن قتيبة</strong>
          <p>وصلت إلى ٢٥ تكراراً لهذا الدخول. يمكنك متابعة التكرار والورد اليومي من قسم غريب القرآن.</p>
        </div>
      </div>
      ${wordCardHtml(g.word, false)}
      <div class="entry-gate-actions">
        <button type="button" class="btn btn-primary entry-gate-main-btn" id="entry-gate-next">
          ${esc(t('entry_gate_next', 'التالي'))} ←
        </button>
      </div>`;
    render(shell(
      t('entry_gate_kicker', 'بوابة الدخول'),
      'غريب القرآن لابن قتيبة',
      'أحسنت',
      body
    ));
    const next = document.getElementById('entry-gate-next');
    if (next) next.addEventListener('click', startMistake);
  }

  /* ------------------------------------------------------------------------
     Step 3: mistake card
     ------------------------------------------------------------------------ */

  async function loadQuran() {
    if (state.quran) return state.quran;
    if (!state.quranPromise) {
      state.quranPromise = fetch('data/quran-uthmani.json', { credentials: 'same-origin' })
        .then((res) => res.ok ? res.json() : null)
        .then((data) => {
          state.quran = data || {};
          return state.quran;
        })
        .catch(() => {
          state.quran = {};
          return state.quran;
        });
    }
    return state.quranPromise;
  }

  function ayahTextAt(surahNumber, ayahNumber) {
    if (!state.quran) return '';
    const surah = state.quran[String(Number(surahNumber) || 0)];
    if (!Array.isArray(surah)) return '';
    return surah[Number(ayahNumber) - 1] || '';
  }

  function nextAyahRef(surahNumber, ayahNumber) {
    if (!state.quran) return null;
    const currentSurah = Number(surahNumber) || 0;
    const currentAyah = Number(ayahNumber) || 0;
    const current = state.quran[String(currentSurah)];
    if (!Array.isArray(current) || currentAyah < 1 || currentAyah > current.length) {
      return null;
    }
    if (currentAyah < current.length) {
      return { surah: currentSurah, ayah: currentAyah + 1 };
    }
    const nextSurah = Object.keys(state.quran)
      .map(Number)
      .filter((key) => Number.isFinite(key) && key > currentSurah)
      .sort((a, b) => a - b)
      .find((key) => Array.isArray(state.quran[String(key)]) && state.quran[String(key)].length);
    return nextSurah ? { surah: nextSurah, ayah: 1 } : null;
  }

  function ayahBlockHtml(surahNumber, ayahNumber, label, extraClass) {
    const text = ayahTextAt(surahNumber, ayahNumber);
    return `
      <div class="entry-gate-ayah-block ${extraClass || ''}">
        <div class="entry-gate-ayah-label">${esc(label)}</div>
        <div class="entry-gate-ayah">${text
          ? esc(text)
          : `<span class="entry-gate-loading">${esc(t('entry_gate_loading_ayah', 'جارٍ تحميل الآية...'))}</span>`}</div>
        <div class="entry-gate-ayah-ref">${esc(surahName(surahNumber))} • ${esc(t('entry_gate_ayah', 'الآية'))} ${Number(ayahNumber) || ''}</div>
      </div>`;
  }

  function startMistake() {
    const payload = state.data && state.data.mistake;
    const card = payload && payload.card;
    if (!payload || !payload.available || !card) {
      finish();
      return;
    }

    const remaining = Math.max(0, Number(card.remaining) || 0);
    const target = Math.max(1, Math.min(15, remaining || 15));
    state.step = 'mistake';
    state.mistake = {
      done: 0,
      target,
      card,
      lastResult: '',
    };

    renderMistake();
    loadQuran().then(() => {
      if (state.step === 'mistake' && state.mistake) renderMistake();
    });
  }

  function renderMistake() {
    const m = state.mistake;
    if (!m) return;
    const card = m.card;
    const type = String(card.mistake_type || 'AYAH_MISTAKE');
    const typeLabel = mistakeTypeLabel(type);
    const typeClass = mistakeTypeClass(type);
    let pairSurah = Number(card.confused_with_surah) || 0;
    let pairAyah = Number(card.confused_with_ayah) || 0;
    if (type === 'TRANSITION_FAILURE' && (!pairSurah || !pairAyah)) {
      const next = nextAyahRef(card.surah_number, card.ayah_number);
      if (next) {
        pairSurah = next.surah;
        pairAyah = next.ayah;
      }
    }
    const hasPair = type !== 'AYAH_MISTAKE' && pairSurah > 0 && pairAyah > 0;
    const quranReady = state.quran !== null;
    const currentLabel = t('entry_gate_mistake_current_ayah', 'الآية التي وقفت عندها');
    const pairLabel = type === 'MUTASHABIHAT'
      ? t('entry_gate_mistake_similar_ayah', 'الآية المتشابهة')
      : t('entry_gate_mistake_next_ayah', 'الآية التالية');
    const linkHint = type === 'MUTASHABIHAT'
      ? t('entry_gate_mistake_compare_hint', 'قارن بين الآيتين')
      : t('entry_gate_mistake_link_hint', 'صل الآيتين معًا');
    const typeHint = type === 'TRANSITION_FAILURE'
      ? t('entry_gate_mistake_hint_transition', 'اقرأ الآية الأولى ثم صلها بالآية التالية. أعد الربط كاملًا قبل اختيار النتيجة.')
      : type === 'MUTASHABIHAT'
        ? t('entry_gate_mistake_hint_mutashabihat', 'اقرأ الآيتين المتشابهتين وفرّق بينهما، ثم اختر النتيجة.')
        : t('entry_gate_mistake_hint', 'أعد الآية مرة واحدة ثم اختر النتيجة. تُحسب المحاولة الصحيحة فقط.');
    const currentText = ayahTextAt(card.surah_number, card.ayah_number);
    const verses = hasPair
      ? `<div class="entry-gate-ayah-stack">
          ${ayahBlockHtml(card.surah_number, card.ayah_number, currentLabel, 'is-current')}
          <div class="entry-gate-ayah-link">
            <span aria-hidden="true">↓</span>
            <span>${esc(linkHint)}</span>
          </div>
          ${ayahBlockHtml(pairSurah, pairAyah, pairLabel, 'is-pair')}
        </div>`
      : `<div class="entry-gate-ayah" id="entry-gate-ayah">${currentText
          ? esc(currentText)
          : `<span class="entry-gate-loading">${esc(t('entry_gate_loading_ayah', 'جارٍ تحميل الآية...'))}</span>`}</div>
        ${type !== 'AYAH_MISTAKE' && quranReady
          ? `<p class="entry-gate-note">${esc(t('entry_gate_mistake_pair_missing', 'لم تُحفظ الآية المرتبطة بهذه البطاقة.'))}</p>`
          : ''}`;
    const body = `
      ${progressHtml(m.done, m.target, t('entry_gate_this_entry', 'هذا الدخول'))}
      <div class="entry-gate-mistake-card" dir="rtl">
        <div class="entry-gate-mistake-ref">
          <span class="entry-gate-mistake-type ${typeClass}">${esc(typeLabel)}</span>
          <span>${esc(surahName(card.surah_number))} • ${esc(t('entry_gate_ayah', 'الآية'))} ${Number(card.ayah_number) || ''}</span>
          <span>${esc(t('entry_gate_page', 'صفحة'))} ${Number(card.page_number) || ''}</span>
        </div>
        ${verses}
        ${card.notes ? `<p class="entry-gate-note">${esc(card.notes)}</p>` : ''}
        <div class="entry-gate-lifetime">
          <span>${esc(t('entry_gate_mistake_lifetime', 'تكرار البطاقة'))}</span>
          <strong>${Number(card.practice_count) || 0} / ${Number(card.practice_target) || 15}</strong>
        </div>
      </div>
      <div class="entry-gate-actions entry-gate-actions-split">
        <button type="button" class="btn btn-success entry-gate-main-btn" id="entry-gate-correct">
          ${esc(t('entry_gate_correct', 'أعدت صحيحًا'))} ✓
        </button>
        <button type="button" class="btn btn-ghost entry-gate-main-btn" id="entry-gate-slip">
          ${esc(t('entry_gate_slip', 'تعثرت'))}
        </button>
      </div>
      <p class="entry-gate-hint" id="entry-gate-status">
        ${esc(m.lastResult === 'slip'
          ? t('entry_gate_slip_hint', 'التعثر لا يُحسب. أعد المحاولة حتى تصل إلى العدد المطلوب.')
          : typeHint)}
      </p>`;

    render(shell(
      t('entry_gate_kicker', 'بوابة الدخول'),
      t('entry_gate_mistake_title', 'بطاقة خطأ للمراجعة'),
      t('entry_gate_mistake_sub', 'ثلاثون ثانية تصنع فرقًا في الحفظ'),
      body
    ));

    const correct = document.getElementById('entry-gate-correct');
    const slip = document.getElementById('entry-gate-slip');
    if (correct) correct.addEventListener('click', () => reviewMistake('CORRECT'));
    if (slip) slip.addEventListener('click', () => reviewMistake('SLIP'));
  }

  async function reviewMistake(result) {
    if (state.busy || !state.mistake) return;
    const m = state.mistake;
    state.busy = true;
    const correctBtn = document.getElementById('entry-gate-correct');
    const slipBtn = document.getElementById('entry-gate-slip');
    if (correctBtn) correctBtn.disabled = true;
    if (slipBtn) slipBtn.disabled = true;
    const status = document.getElementById('entry-gate-status');
    if (status) status.textContent = t('entry_gate_saving', 'جارٍ الحفظ...');

    try {
      const { ok, data } = await api('../api/mistakes/review_mistake.php', {
        method: 'POST',
        body: { mistake_id: m.card.mistake_id, result },
      });

      if (ok && data && data.success) {
        m.card.practice_count = Number(data.practice_count) || m.card.practice_count;
        m.card.practice_target = Number(data.practice_target) || m.card.practice_target;
        m.card.remaining = Math.max(0, m.card.practice_target - m.card.practice_count);

        if (result === 'CORRECT') {
          m.done += 1;
          if (m.done >= m.target || data.completed || data.deleted || data.status === 'ARCHIVED' || data.status === 'DELETED' || m.card.remaining <= 0) {
            showMistakeDone();
            return;
          }
          m.lastResult = 'correct';
        } else {
          m.lastResult = 'slip';
        }
        renderMistake();
      } else if (data && /already completed|mistake not found/i.test(String(data.error || ''))) {
        showMistakeDone();
      } else {
        m.lastResult = result === 'CORRECT' ? '' : 'slip';
        if (status) status.textContent = (data && (data.exception || data.error)) || t('entry_gate_error', 'تعذر الحفظ. أعد المحاولة.');
        if (correctBtn) correctBtn.disabled = false;
        if (slipBtn) slipBtn.disabled = false;
      }
    } catch (e) {
      if (status) status.textContent = t('entry_gate_network_error', 'تعذر الاتصال بالخادم. أعد المحاولة.');
      if (correctBtn) correctBtn.disabled = false;
      if (slipBtn) slipBtn.disabled = false;
    } finally {
      state.busy = false;
      if (state.step === 'mistake' && state.mistake && !state.mistake.done) {
        const cBtn = document.getElementById('entry-gate-correct');
        const sBtn = document.getElementById('entry-gate-slip');
        if (cBtn) cBtn.disabled = false;
        if (sBtn) sBtn.disabled = false;
      }
    }
  }

  function showMistakeDone() {
    const m = state.mistake;
    if (!m) return;
    m.done = true;
    const finished = Number(m.done) >= Number(m.target) ||
      Number(m.card.practice_count) >= Number(m.card.practice_target);
    const body = `
      <div class="entry-gate-success" role="status">
        <span class="entry-gate-success-icon" aria-hidden="true">✓</span>
        <div>
          <strong>${esc(t('entry_gate_mistake_done_title', 'أتممت بطاقة الخطأ'))}</strong>
          <p>${esc(finished
            ? t('entry_gate_mistake_deleted_desc', 'أكملت التكرارات المطلوبة، فحُذفت البطاقة تلقائيًا. إن تكرر الخطأ لاحقًا فسجّله من جديد.')
            : t('entry_gate_mistake_done_desc', 'أكملت هذه الجولة. ستحضر بطاقة جديدة في الدخول القادم.'))}</p>
        </div>
      </div>
      <div class="entry-gate-lifetime">
        <span>${esc(t('entry_gate_mistake_lifetime', 'تكرار البطاقة'))}</span>
        <strong>${Number(m.card.practice_count) || 0} / ${Number(m.card.practice_target) || 15}</strong>
      </div>
      <div class="entry-gate-actions">
        <button type="button" class="btn btn-primary entry-gate-main-btn" id="entry-gate-enter">
          ${esc(t('entry_gate_enter', 'ادخل إلى التطبيق'))} ←
        </button>
      </div>`;
    render(shell(
      t('entry_gate_kicker', 'بوابة الدخول'),
      t('entry_gate_mistake_title', 'بطاقة خطأ للمراجعة'),
      t('entry_gate_step_done_last', 'تمت الخطوة الأخيرة'),
      body
    ));
    const enter = document.getElementById('entry-gate-enter');
    if (enter) enter.addEventListener('click', finish);
  }

  function finish() {
    if (!state.overlay) {
      markDone();
      return;
    }
    state.step = 'done';
    const body = `
      <div class="entry-gate-finish" role="status">
        <span class="entry-gate-finish-icon" aria-hidden="true">✓</span>
        <h3>${esc(t('entry_gate_finish_title', 'بوابة الدخول مكتملة'))}</h3>
        <p>${esc(t('entry_gate_finish_desc', 'أنت جاهز لمهام اليوم. لن تظهر هذه البوابة مرة أخرى في هذه الجلسة.'))}</p>
      </div>
      <div class="entry-gate-summary">
        ${visibleSteps().map((key) => {
          const label = STEP_LABELS[key];
          const doneFlag = key === 'kalimaat_test'
            ? state.kalimaatTest
            : (key === 'kalimaat' ? state.kalimaat : (key === 'gharib' ? state.gharib : state.mistake));
          return `<div><span>${esc(t(label[0], label[1]))}</span><strong>${doneFlag ? '✓' : '—'}</strong></div>`;
        }).join('')}
      </div>
      <div class="entry-gate-actions">
        <button type="button" class="btn btn-primary entry-gate-main-btn" id="entry-gate-close">
          ${esc(t('entry_gate_close', 'متابعة إلى التطبيق'))} ←
        </button>
      </div>`;
    render(shell(
      t('entry_gate_kicker', 'بوابة الدخول'),
      t('entry_gate_finish_title', 'بوابة الدخول مكتملة'),
      t('entry_gate_finish_sub', 'بارك الله فيك'),
      body
    ));
    const close = document.getElementById('entry-gate-close');
    if (close) close.addEventListener('click', markDone);
  }

  function showOverlay() {
    if (state.overlay) return;
    const overlay = document.createElement('div');
    overlay.className = 'entry-gate-overlay';
    overlay.id = 'entry-gate-overlay';
    overlay.innerHTML = `<div class="entry-gate-card" role="dialog" aria-modal="true" aria-labelledby="entry-gate-title"></div>`;
    document.body.appendChild(overlay);
    document.body.classList.add('entry-gate-open');
    state.overlay = overlay;
    requestAnimationFrame(() => overlay.classList.add('is-visible'));
    overlay.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      const focusable = overlay.querySelectorAll('button:not(:disabled), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  async function boot() {
    let done = false;
    try { done = sessionStorage.getItem(SESSION_KEY) === '1'; } catch (e) {}
    if (done) return;
    try {
      const { ok, status, data } = await api('../api/kalimaat/get_entry.php', { method: 'GET' });
      if (status === 401) return;
      if (!ok || !data || !data.success) {
        markDone();
        return;
      }
      if (data.must_change_password) {
        markDone();
        return;
      }

      state.data = data;
      const kalimaat = data.kalimaat || {};
      const gharib = data.gharib || {};
      const mistake = data.mistake || {};
      const hasTest = !!(kalimaat.available && kalimaat.test_available);
      const hasKalimaat = !!(kalimaat.available && kalimaat.locked);
      const hasGharib = !!(gharib.available && gharib.locked);
      const hasMistake = !!(mistake.available && mistake.card);
      if (!hasTest && !hasKalimaat && !hasGharib && !hasMistake) {
        markDone();
        return;
      }

      state.steps = {
        kalimaat_test: hasTest,
        kalimaat: hasKalimaat,
        gharib: hasGharib,
        mistake: hasMistake,
      };

      showOverlay();
      if (hasTest) startKalimaatTest();
      else if (hasKalimaat) startKalimaat();
      else if (hasGharib) startGharib();
      else startMistake();
    } catch (e) {
      markDone();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
