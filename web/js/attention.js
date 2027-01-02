'use strict';

/* ==========================================================================
   Rafeequl Hifz — Special Attention Pages (صفحات العناية الخاصة)
   ========================================================================== */

(function () {
  let pendingPages = [];
  let completedPages = [];
  let currentPracticingPage = null;

  function isEnglish() {
    return !!(window.I18N && I18N.lang === 'en');
  }

  function t(key, params, fallback) {
    try {
      if (window.I18N && typeof I18N.t === 'function') {
        const val = I18N.t(key, params || {});
        if (val != null && val !== key) return val;
      }
    } catch (e) {}
    return fallback;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function sourceLabel(src) {
    if (src === 'RABT') return isEnglish() ? 'Rabt Task' : 'مهمة الربط';
    return isEnglish() ? "Muraja'ah Task" : 'مهمة المراجعة';
  }

  async function loadAttentionPages() {
    const pendingCont = document.getElementById('pending-pages-container');
    const compCont = document.getElementById('completed-pages-container');
    if (!pendingCont || !compCont) return;

    try {
      const res = await API.call('tasks/get_attention_pages.php');
      pendingPages = (res && (res.pending_pages || res.pending)) || [];
      completedPages = (res && (res.completed_pages || res.completed)) || [];
      // Total mastered pages is returned separately because the list may be
      // capped; fall back to the array length for older API responses.
      const completedTotalRaw = res ? Number(res.completed_total) : NaN;
      const completedTotal = Number.isFinite(completedTotalRaw) && completedTotalRaw >= 0
        ? completedTotalRaw
        : completedPages.length;

      // Update counters
      const pendingStat = document.getElementById('pending-stat-val');
      const compStat = document.getElementById('completed-stat-val');
      const tabPendingCount = document.getElementById('tab-pending-count');
      const tabCompCount = document.getElementById('tab-completed-count');

      if (pendingStat) pendingStat.textContent = String(pendingPages.length);
      if (compStat) compStat.textContent = String(completedTotal);
      if (tabPendingCount) tabPendingCount.textContent = String(pendingPages.length);
      if (tabCompCount) tabCompCount.textContent = String(completedTotal);

      renderPendingList(pendingPages);
      renderCompletedList(completedPages);

      // Check if URL has ?page=X to auto-start
      const urlParams = new URLSearchParams(window.location.search);
      const urlPage = parseInt(urlParams.get('page'), 10);
      if (urlPage && urlPage >= 1 && urlPage <= 604 && !currentPracticingPage) {
        startPracticing(urlPage);
      }
    } catch (err) {
      console.error('Failed to load attention pages:', err);
      pendingCont.innerHTML = `
        <div class="attention-empty-card">
          <div class="attention-empty-circle" style="background:#fee2e2; color:#b91c1c;">⚠️</div>
          <h2 class="attention-empty-title">${esc(t('attention_load_error', {}, 'تعذر تحميل صفحات العناية الخاصة.'))}</h2>
          <button type="button" class="btn btn-primary" onclick="window.loadAttentionPages()">${esc(t('retry', {}, 'إعادة المحاولة'))}</button>
        </div>`;
    }
  }

  function renderPendingList(pages) {
    const container = document.getElementById('pending-pages-container');
    if (!container) return;

    if (!pages || !pages.length) {
      container.innerHTML = `
        <div class="attention-empty-card">
          <div class="attention-empty-circle">✨</div>
          <h2 class="attention-empty-title">
            ${esc(t('attention_empty_title', {}, 'لا توجد صفحات في العناية الخاصة حالياً'))}
          </h2>
          <p class="attention-empty-desc">
            ${esc(t('attention_empty_desc', {}, 'ممتاز! جميع صفحاتك تسير بإتقان. إذا تعثرت في صفحة مستقبلاً بعد محاولتي تسجيل فستجدها هنا لإتقانها بنظام الحفظ الجديد دون ضغط الوقت ودون احتساب تفريط.'))}
          </p>
          <a href="dashboard.html" class="btn btn-primary" style="margin-top:0.4rem; padding:0.6rem 1.4rem; font-weight:700;">
            ${esc(t('back_to_dashboard', {}, 'العودة لدفتر اليوم ←'))}
          </a>
        </div>`;
      return;
    }

    container.innerHTML = pages.map((item) => {
      const pageNum = Number(item.page_number);
      const verseSummary = (typeof formatPageVerseSummary === 'function')
        ? formatPageVerseSummary(pageNum, isEnglish())
        : '';
      const createdDate = (item.escalated_at || item.created_at) ? (item.escalated_at || item.created_at).split(' ')[0] : '';
      const srcText = sourceLabel(item.source_task);
      const prog = item.hifz_progress || {};
      const attnReps = Math.max(0, Math.min(5, Number(prog.attn_reps) || 0));
      const mistakeCount = Number(item.mistake_count) || (Array.isArray(item.mistakes) ? item.mistakes.length : 0);
      const stageBadge = attnReps > 0
        ? (isEnglish() ? `🪜 Ladder ${attnReps}/5` : `🪜 التثبيت ${attnReps}/٥`)
        : (isEnglish() ? '🪜 Not started' : '🪜 لم يبدأ');

      return `
        <div class="attention-card" data-page="${pageNum}">
          <div class="attention-card-top">
            <span class="attention-page-badge">
              📖 ${isEnglish() ? `Page ${pageNum}` : `صفحة ${pageNum}`}
            </span>
            <span class="attention-source-badge">${esc(srcText)}</span>
          </div>

          <div class="attention-card-body">
            <div class="attention-surah-title">${esc(verseSummary || (isEnglish() ? `Page ${pageNum}` : `صفحة ${pageNum}`))}</div>
            <div class="attention-meta-row">
              <span>${esc(t('attention_escalated_date', {}, 'تاريخ التحويل:'))} ${esc(createdDate)}</span>
              <span style="color:var(--task-amber); font-weight:700;">${esc(stageBadge)}</span>
            </div>
            ${mistakeCount > 0 ? `
              <div class="attention-card-mistakes">
                ⚠️ ${isEnglish() ? `${mistakeCount} logged mistake(s) highlighted` : `${mistakeCount} أخطاء سابقة مميزة للمعالجة`}
              </div>` : ''}
          </div>

          <button type="button" class="btn btn-primary btn-block btn-start-attention" data-page="${pageNum}" style="padding:0.65rem 1rem; font-weight:700;">
            🎯 ${esc(t('attention_btn_start', {}, 'متابعة بروتوكول التثبيت والتخرّج'))}
          </button>
        </div>`;
    }).join('');

    container.querySelectorAll('.btn-start-attention').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = parseInt(btn.getAttribute('data-page'), 10);
        if (p) startPracticing(p);
      });
    });
  }

  function renderCompletedList(pages) {
    const container = document.getElementById('completed-pages-container');
    if (!container) return;

    if (!pages || !pages.length) {
      container.innerHTML = `
        <div class="attention-empty-card">
          <div class="attention-empty-circle" style="background:var(--task-green-bg); color:var(--task-green);">✓</div>
          <h2 class="attention-empty-title" style="font-size:1.15rem;">
            ${esc(t('attention_no_completed', {}, 'لم تُتقن أي صفحة هنا بعد.'))}
          </h2>
          <p class="attention-empty-desc">
            ${esc(isEnglish() ? 'Mastered attention pages will be recorded here.' : 'عند إتمامك لأي صفحة تم نقلها إلى العناية الخاصة ستجد سجل إتقانها موثقاً هنا.')}
          </p>
        </div>`;
      return;
    }

    container.innerHTML = pages.map((item) => {
      const pageNum = Number(item.page_number);
      const verseSummary = (typeof formatPageVerseSummary === 'function')
        ? formatPageVerseSummary(pageNum, isEnglish())
        : '';
      const compDate = item.completed_at ? item.completed_at.split(' ')[0] : '';

      return `
        <div class="attention-card" style="opacity:0.92;">
          <div class="attention-card-top">
            <span class="attention-page-badge" style="color:var(--muted);">
              📖 ${isEnglish() ? `Page ${pageNum}` : `صفحة ${pageNum}`}
            </span>
            <span class="badge" style="background:#10b981; color:#fff; font-size:0.75rem; font-weight:700;">
              ✓ ${esc(t('status_completed', {}, 'متقنة'))}
            </span>
          </div>

          <div class="attention-card-body">
            <div class="attention-surah-title">${esc(verseSummary || (isEnglish() ? `Page ${pageNum}` : `صفحة ${pageNum}`))}</div>
            <div class="attention-meta-row">
              <span>${esc(t('completed_at', {}, 'تاريخ الإتمام:'))} ${esc(compDate)}</span>
            </div>
          </div>

          <button type="button" class="btn btn-ghost btn-block btn-start-attention" data-page="${pageNum}" style="padding:0.6rem 1rem; font-weight:600;">
            🔄 ${esc(t('attention_review_again', {}, 'مراجعة الصفحة ثانية'))}
          </button>
        </div>`;
    }).join('');

    container.querySelectorAll('.btn-start-attention').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = parseInt(btn.getAttribute('data-page'), 10);
        if (p) startPracticing(p);
      });
    });
  }

  function startPracticing(pageNumber) {
    currentPracticingPage = pageNumber;
    const listView = document.getElementById('attention-list-view');
    const practiceView = document.getElementById('attention-practice-view');
    const pageBadge = document.getElementById('practice-current-page-badge');

    if (listView) listView.classList.add('hidden');
    if (practiceView) practiceView.classList.remove('hidden');

    if (pageBadge) {
      pageBadge.textContent = isEnglish() ? `Page ${pageNumber}` : `صفحة ${pageNumber}`;
    }

    // Find progress if available
    const pageObj = pendingPages.find((p) => Number(p.page_number) === Number(pageNumber))
      || completedPages.find((p) => Number(p.page_number) === Number(pageNumber));

    const taskStub = {
      id: 'attention_' + pageNumber,
      task_type: 'SPECIAL_ATTENTION',
      title_ar: 'صفحة عناية خاصة',
      title_en: 'Special Attention Page',
      start_page: pageNumber,
      end_page: pageNumber,
      page_count: 1,
      is_completed: false,
      hifz_progress: (pageObj && pageObj.hifz_progress) ? pageObj.hifz_progress : null,
      attention_mistakes: (pageObj && Array.isArray(pageObj.mistakes)) ? pageObj.mistakes : [],
    };

    if (window.HifzPage && typeof HifzPage.render === 'function') {
      HifzPage.render(taskStub, {
        isSpecialAttention: true,
        containerId: 'task-content',
        onComplete: () => {
          showToast(t('attention_mastered_toast', { page: pageNumber }, `مبارك! أتممت إتقان صفحة ${pageNumber} بنجاح.`), false);
          showListView();
          loadAttentionPages();
        },
      });
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function showListView() {
    currentPracticingPage = null;
    const listView = document.getElementById('attention-list-view');
    const practiceView = document.getElementById('attention-practice-view');
    if (practiceView) practiceView.classList.add('hidden');
    if (listView) listView.classList.remove('hidden');

    if (window.HifzPage) {
      if (typeof HifzPage.stopAudio === 'function') HifzPage.stopAudio();
      if (typeof HifzPage.cleanupRecording === 'function') HifzPage.cleanupRecording();
    }
  }

  function initTabs() {
    const tabPending = document.getElementById('tab-pending');
    const tabCompleted = document.getElementById('tab-completed');
    const pendingCont = document.getElementById('pending-pages-container');
    const compCont = document.getElementById('completed-pages-container');

    if (tabPending && tabCompleted && pendingCont && compCont) {
      tabPending.addEventListener('click', () => {
        tabPending.classList.add('active');
        tabCompleted.classList.remove('active');
        pendingCont.classList.remove('hidden');
        compCont.classList.add('hidden');
      });

      tabCompleted.addEventListener('click', () => {
        tabCompleted.classList.add('active');
        tabPending.classList.remove('active');
        compCont.classList.remove('hidden');
        pendingCont.classList.add('hidden');
      });
    }

    const backBtn = document.getElementById('btn-back-to-list');
    if (backBtn) {
      backBtn.addEventListener('click', async () => {
        if (window.HifzPage && HifzPage.dirty && typeof HifzPage.saveNow === 'function') {
          await HifzPage.saveNow(true);
        }
        showListView();
        loadAttentionPages();
      });
    }
  }

  window.loadAttentionPages = loadAttentionPages;
  window.startPracticingAttention = startPracticing;

  document.addEventListener('DOMContentLoaded', () => {
    initTabs();
    loadAttentionPages();
  });
})();
