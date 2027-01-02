'use strict';

/* ==========================================================================
   Rafeequl Hifz - غريب القرآن لابن قتيبة
   Sequential study (Al-Fatiha -> An-Nas), 25/500 repetitions,
   3-session mastery test, and 30-day Muraja'ah-style daily review.
   ========================================================================== */

(function () {
  const state = {
    entry: null,
    view: 'daily',
    status: 'ALL',
    q: '',
    list: null,
    test: null,
    testAsked: [],
    adding: false,
    savingDaily: false,
    searchTimer: null,
  };

  const $ = (id) => document.getElementById(id);

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function fmt(value) {
    const n = Number(value) || 0;
    try {
      return n.toLocaleString('ar-EG');
    } catch (e) {
      return String(n);
    }
  }

  function surahName(id) {
    try {
      if (window.I18N && typeof I18N.getSurahName === 'function') {
        return I18N.getSurahName(Number(id));
      }
    } catch (e) {}
    return 'سورة ' + id;
  }

  function toast(message, isErr = false) {
    if (!message) return;
    if (typeof window.showToast === 'function') {
      window.showToast(message, isErr);
    } else {
      console.log('[Gharib]', message);
    }
  }

  function appTestSession() {
    const key = 'rh_gharib_test_session';
    let session = '';
    try { session = sessionStorage.getItem(key) || ''; } catch (e) {}
    if (/^[a-f0-9]{32}$/i.test(session)) return session;
    const bytes = new Uint8Array(16);
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      window.crypto.getRandomValues(bytes);
    } else {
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
    try { data = await res.json(); } catch (e) { data = { success: false, error: 'Invalid server response.' }; }
    if (res.status === 401) {
      window.location.href = 'index.html';
      throw new Error('Unauthorized');
    }
    return { ok: res.ok, status: res.status, data };
  }

  function renderHeader() {
    const e = state.entry || {};
    const stats = e.stats || {};
    const daily = e.daily_review || {};
    const locked = e.locked || null;

    if ($('gharib-stat-locked')) {
      $('gharib-stat-locked').textContent = locked ? `${fmt(locked.repeat_count)} / ${fmt(e.target || 500)}` : '—';
    }
    if ($('gharib-stat-ready')) $('gharib-stat-ready').textContent = fmt(stats.ready_words || 0);
    if ($('gharib-stat-mastered')) $('gharib-stat-mastered').textContent = fmt(stats.mastered_words || 0);
    if ($('gharib-stat-catalog')) $('gharib-stat-catalog').textContent = fmt(stats.catalog_total || 0);
    if ($('gharib-cycle-badge')) {
      $('gharib-cycle-badge').textContent = `الدورة: يوم ${fmt(daily.cycle_day || 1)} / ${fmt(daily.cycle_days || 30)}`;
    }
  }

  /* ---------------- Tab 1: Daily 30-day review ---------------- */

  function renderDailyReview() {
    const container = $('gharib-daily-body');
    const counter = $('gharib-daily-counter');
    if (!container) return;

    const daily = (state.entry && state.entry.daily_review) || {};
    if (state.entry && state.entry.catalog_ok === false) {
      if (counter) counter.textContent = '—';
      container.innerHTML = `
        <div class="kalimaat-empty">
          <strong>تعذر تحميل بيانات غريب القرآن</strong>
          <p>تأكد من رفع ملف <code>web/data/gharib/catalog.json</code> على الخادم.</p>
        </div>`;
      return;
    }
    if (!daily.active || !Array.isArray(daily.words) || !daily.words.length) {
      if (counter) counter.textContent = '0 / 0';
      container.innerHTML = `
        <div class="kalimaat-empty">
          <strong>لا توجد كلمات متقنة بعد</strong>
          <p>أتمم تكرار الكلمة المثبتة ثم اجتز اختبارها ٣ مرات لتدخل في ورد المراجعة اليومي (٣٠ يوماً).</p>
          <div style="margin-top:0.85rem;">
            <button type="button" class="btn btn-primary" id="btn-gharib-go-study">ابدأ بالكلمة المثبتة الآن ←</button>
          </div>
        </div>`;
      const goBtn = $('btn-gharib-go-study');
      if (goBtn) goBtn.addEventListener('click', () => switchView('study'));
      return;
    }

    const words = daily.words;
    const completedSet = new Set(daily.completed_keys || []);
    const doneCount = completedSet.size;
    const totalCount = words.length;
    const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

    if (counter) {
      counter.textContent = daily.is_completed
        ? `✓ مكتمل (${fmt(doneCount)} / ${fmt(totalCount)})`
        : `${fmt(doneCount)} / ${fmt(totalCount)}`;
    }

    const nextIdx = words.findIndex((w) => !completedSet.has(w.key));
    const currentWord = nextIdx >= 0 ? words[nextIdx] : null;

    const progressBarHtml = `
      <div class="progress-wrap" style="margin-bottom:1rem;">
        <div class="progress-header">
          <span>تقدم ورد اليوم (يوم ${fmt(daily.cycle_day)} / ${fmt(daily.cycle_days)})</span>
          <strong>${pct}%</strong>
        </div>
        <div class="progress-bar">
          <div class="progress-fill fill-green" style="width:${pct}%;"></div>
        </div>
      </div>`;

    const activeCardHtml = daily.is_completed
      ? `<div class="kalimaat-test-feedback is-correct" style="margin-bottom:0.85rem;">
           ✓ أتممت ورد اليوم من غريب القرآن لابن قتيبة (${fmt(doneCount)} / ${fmt(totalCount)} كلمة).
         </div>`
      : (currentWord ? `
          <div class="kalimaat-word-card" style="margin-bottom:1rem; border-color:var(--primary);">
            <div class="kalimaat-word-meta">
              <span>الكلمة الحالية (${fmt(nextIdx + 1)} / ${fmt(totalCount)}) · ${esc(surahName(currentWord.surah))} · آية ${fmt(currentWord.ayah)} · ص ${fmt(currentWord.page)}</span>
            </div>
            <div class="kalimaat-word-text">${esc(currentWord.text)}</div>
            <p class="kalimaat-word-meaning">${esc(currentWord.meaning)}</p>
            <div style="display:flex; flex-wrap:wrap; gap:0.6rem; align-items:center; margin-top:0.85rem;">
              <button type="button" class="btn btn-primary" id="btn-gharib-daily-done" data-key="${esc(currentWord.key)}">✓ تمت المراجعة — التالي</button>
              <span class="hint" style="margin:0;">لا يمكن التجاوز للأمام؛ يُحفظ التقدم تلقائياً بعد كل كلمة.</span>
            </div>
          </div>` : '');

    const listHtml = words.map((w, idx) => {
      const isDone = completedSet.has(w.key);
      const isCurrent = idx === nextIdx;
      return `
        <div class="kalimaat-item ${isDone ? 'is-done' : ''}" style="${isCurrent ? 'border-color:var(--primary); background:rgba(15,118,110,0.06);' : ''}">
          <div class="kalimaat-item-top">
            <strong class="kalimaat-word">${esc(w.text)}</strong>
            <span class="kalimaat-badge">${isDone ? '✓ تم' : (isCurrent ? '📍 الحالية' : 'بانتظار المراجعة')}</span>
          </div>
          <p class="kalimaat-meaning">${esc(w.meaning)}</p>
          <div class="kalimaat-meta">
            <span>${esc(surahName(w.surah))} · آية ${fmt(w.ayah)} · ص ${fmt(w.page)}</span>
          </div>
        </div>`;
    }).join('');

    container.innerHTML = `${progressBarHtml}${activeCardHtml}<div class="kalimaat-list">${listHtml}</div>`;

    const doneBtn = $('btn-gharib-daily-done');
    if (doneBtn) {
      doneBtn.addEventListener('click', () => markDailyWordDone(doneBtn.dataset.key));
    }
  }

  async function markDailyWordDone(wordKey) {
    if (state.savingDaily || !wordKey) return;
    state.savingDaily = true;
    const btn = $('btn-gharib-daily-done');
    if (btn) btn.disabled = true;
    try {
      const { ok, data } = await api('../api/gharib/daily_progress.php', {
        method: 'POST',
        body: { word_key: wordKey },
      });
      if (ok && data && data.daily_review) {
        state.entry.daily_review = data.daily_review;
        if (data.daily_review.is_completed) {
          toast('🎉 مبارك! أتممت ورد اليوم من غريب القرآن لابن قتيبة.');
        }
        renderHeader();
        renderDailyReview();
      }
    } catch (e) {
      toast('تعذر حفظ التقدم.', true);
      if (btn) btn.disabled = false;
    } finally {
      state.savingDaily = false;
    }
  }

  /* ---------------- Tab 2: Sequential study & repeat ---------------- */

  function renderLocked() {
    const box = $('gharib-locked');
    const counter = $('gharib-locked-counter');
    if (!box) return;
    const e = state.entry || {};
    if (e.catalog_ok === false) {
      if (counter) counter.textContent = '—';
      box.innerHTML = `<div class="kalimaat-empty"><strong>تعذر تحميل ملف الكتاب (catalog.json)</strong></div>`;
      return;
    }
    const word = e.locked;
    if (!word) {
      if (counter) counter.textContent = '—';
      box.innerHTML = `<div class="kalimaat-empty"><strong>أتممت جميع كلمات الكتاب!</strong></div>`;
      return;
    }

    const target = Number(word.target || e.target || 500);
    const count = Number(word.repeat_count || 0);
    const pct = Math.min(100, Math.round((count / target) * 100));
    if (counter) counter.textContent = `${fmt(count)} / ${fmt(target)}`;

    box.innerHTML = `
      <div class="kalimaat-word-card">
        <div class="kalimaat-word-meta">
          <span>#${fmt(word.order_index)} · ${esc(surahName(word.surah))} · آية ${fmt(word.ayah)} · ص ${fmt(word.page)}</span>
        </div>
        <div class="kalimaat-word-text">${esc(word.text)}</div>
        <p class="kalimaat-word-meaning">${esc(word.meaning)}</p>
        <div class="progress-wrap">
          <div class="progress-header"><span>التكرار</span><strong>${pct}%</strong></div>
          <div class="progress-bar"><div class="progress-fill fill-green" style="width:${pct}%;"></div></div>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:0.5rem; margin-top:0.85rem;">
          <button type="button" class="btn btn-primary" data-gh-add="1">تم التكرار +1</button>
          <button type="button" class="btn btn-ghost" data-gh-add="5">+5</button>
          <button type="button" class="btn btn-ghost" data-gh-add="10">+10</button>
        </div>
      </div>`;

    box.querySelectorAll('[data-gh-add]').forEach((btn) => {
      btn.addEventListener('click', () => addRepeat(parseInt(btn.dataset.ghAdd, 10) || 1));
    });
  }

  async function addRepeat(amount) {
    if (state.adding || !state.entry || !state.entry.locked) return;
    state.adding = true;
    const word = state.entry.locked;
    try {
      const { ok, data } = await api('../api/gharib/repeat.php', {
        method: 'POST',
        body: { word_key: word.key, amount },
      });
      if (ok && data && data.success) {
        if (data.completed) {
          toast('🎉 وصلت الكلمة إلى ٥٠٠ تكرار وانتقلت للاختبار! جاري فتح الكلمة التالية...');
          await loadEntry();
        } else {
          state.entry.locked = data.word;
          state.entry.stats = data.stats || state.entry.stats;
          renderHeader();
          renderLocked();
        }
      }
    } catch (e) {
      toast('تعذر حفظ التكرار.', true);
    } finally {
      state.adding = false;
    }
  }

  async function loadList() {
    const listEl = $('gharib-list');
    if (!listEl) return;
    try {
      const params = new URLSearchParams({
        status: state.status || 'ALL',
        q: state.q || '',
        limit: '50',
        offset: '0',
      });
      const { ok, data } = await api(`../api/gharib/list.php?${params.toString()}`);
      if (!ok || !data || !data.success) return;
      state.list = data;
      if ($('gharib-browser-count')) $('gharib-browser-count').textContent = `${fmt(data.total)} كلمة`;
      const items = data.items || [];
      if (!items.length) {
        listEl.innerHTML = `<div class="kalimaat-empty"><p>لا توجد نتائج مطابقة.</p></div>`;
        return;
      }
      listEl.innerHTML = items.map((w) => `
        <div class="kalimaat-item">
          <div class="kalimaat-item-top">
            <strong class="kalimaat-word">#${fmt(w.order_index)} · ${esc(w.text)}</strong>
            <span class="kalimaat-badge">${esc(w.status)} (${fmt(w.repeat_count)}/${fmt(w.target)})</span>
          </div>
          <p class="kalimaat-meaning">${esc(w.meaning)}</p>
          <div class="kalimaat-meta">
            <span>${esc(surahName(w.surah))} · آية ${fmt(w.ayah)} · ص ${fmt(w.page)}</span>
          </div>
        </div>`).join('');
    } catch (e) {}
  }

  /* ---------------- Tab 3: Test ---------------- */

  async function loadTestQuestion() {
    const body = $('gharib-test-body');
    const counter = $('gharib-test-counter');
    if (!body) return;
    try {
      const { ok, data } = await api('../api/gharib/test.php', {
        method: 'POST',
        body: { exclude: state.testAsked },
      });
      if (!ok || !data || !data.success) return;
      if (counter) counter.textContent = `${fmt(data.test_ready || 0)} جاهزة · ${fmt(data.test_pool || 0)} في الاختبار`;
      if (!data.available || !data.question) {
        body.innerHTML = `
          <div class="kalimaat-test-empty">
            <strong>لا توجد كلمات جاهزة بعد</strong>
            <p>أتمم ٥٠٠ تكرار لكلمة واحدة على الأقل لتدخل الاختبار.</p>
          </div>`;
        return;
      }
      state.test = data.question;
      if (!state.testAsked.includes(data.question.key)) state.testAsked.push(data.question.key);
      renderTestQuestion();
    } catch (e) {}
  }

  function renderTestQuestion() {
    const body = $('gharib-test-body');
    const q = state.test;
    if (!body || !q) return;
    body.innerHTML = `
      <div class="kalimaat-word-meta">
        <span>#${fmt(q.order_index)} · ${esc(surahName(q.surah))} · آية ${fmt(q.ayah)} · الإتقان (${fmt(q.test_correct_count)}/${fmt(q.test_target)})</span>
      </div>
      <div class="kalimaat-word-text" style="margin:0.65rem 0;">${esc(q.text)}</div>
      <div class="kalimaat-test-options">
        ${(q.options || []).map((opt, idx) => `
          <button type="button" class="kalimaat-test-opt" data-opt-idx="${idx}">${esc(opt)}</button>
        `).join('')}
      </div>`;
    body.querySelectorAll('.kalimaat-test-opt').forEach((btn) => {
      btn.addEventListener('click', () => submitTestAnswer(q.options[parseInt(btn.dataset.optIdx, 10)]));
    });
  }

  async function submitTestAnswer(selected) {
    const q = state.test;
    const body = $('gharib-test-body');
    if (!q || !body) return;
    try {
      const { ok, data } = await api('../api/gharib/test_answer.php', {
        method: 'POST',
        body: {
          word_key: q.key,
          selected_meaning: selected,
          test_session: appTestSession(),
        },
      });
      if (!ok || !data || !data.success) return;
      if (data.daily_review && state.entry) {
        state.entry.daily_review = data.daily_review;
      }
      if (data.stats && state.entry) {
        state.entry.stats = data.stats;
      }
      renderHeader();
      const feedback = data.correct
        ? (data.just_mastered
          ? '🎉 إجابة صحيحة! أتقنت هذه الكلمة ودخلت في ورد المراجعة اليومي (٣٠ يوماً).'
          : (data.already_counted ? '✓ إجابة صحيحة! (تُحتسب مرة واحدة في كل جلسة).' : '✓ إجابة صحيحة!'))
        : `✕ إجابة خاطئة. التفسير الصحيح: ${data.correct_meaning}`;
      body.innerHTML = `
        <div class="kalimaat-test-feedback ${data.correct ? 'is-correct' : 'is-wrong'}">${esc(feedback)}</div>
        <div style="margin-top:0.9rem;">
          <button type="button" class="btn btn-primary" id="btn-gharib-next-q">السؤال التالي ←</button>
        </div>`;
      const nxt = $('btn-gharib-next-q');
      if (nxt) nxt.addEventListener('click', loadTestQuestion);
    } catch (e) {}
  }

  /* ---------------- View switching & boot ---------------- */

  function switchView(view) {
    state.view = view;
    document.querySelectorAll('.kalimaat-tab').forEach((t) => {
      const active = t.dataset.view === view;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    ['daily', 'study', 'test'].forEach((v) => {
      const sec = $('gharib-' + v);
      if (sec) sec.classList.toggle('hidden', v !== view);
    });
    if (view === 'daily') renderDailyReview();
    if (view === 'study') {
      renderLocked();
      loadList();
    }
    if (view === 'test') loadTestQuestion();
  }

  async function loadEntry() {
    const { ok, data } = await api('../api/gharib/get_entry.php');
    if (ok && data && data.success) {
      state.entry = data;
      renderHeader();
      renderDailyReview();
      renderLocked();
    }
  }

  function bindUI() {
    document.querySelectorAll('.kalimaat-tab').forEach((tab) => {
      tab.addEventListener('click', () => switchView(tab.dataset.view || 'daily'));
    });
    const statusSel = $('gharib-status');
    if (statusSel) {
      statusSel.addEventListener('change', () => {
        state.status = statusSel.value;
        loadList();
      });
    }
    const searchInp = $('gharib-search');
    if (searchInp) {
      searchInp.addEventListener('input', () => {
        clearTimeout(state.searchTimer);
        state.searchTimer = setTimeout(() => {
          state.q = searchInp.value.trim();
          loadList();
        }, 250);
      });
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    bindUI();
    await loadEntry();
  });
})();
