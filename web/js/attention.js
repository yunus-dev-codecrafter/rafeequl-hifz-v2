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
      pendingPages = (res && res.pending) || [];
      completedPages = (res && res.completed) || [];

      // Update counters
      const pendingBadge = document.getElementById('pending-count-badge');
      const tabPendingCount = document.getElementById('tab-pending-count');
      const tabCompCount = document.getElementById('tab-completed-count');

      if (pendingBadge) {
        pendingBadge.textContent = isEnglish()
          ? `${pendingPages.length} to master`
          : `${pendingPages.length} بحاجة لإتقان`;
      }
      if (tabPendingCount) tabPendingCount.textContent = String(pendingPages.length);
      if (tabCompCount) tabCompCount.textContent = String(completedPages.length);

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
        <div class="attention-empty-state" style="grid-column: 1 / -1;">
          <div class="attention-empty-icon">⚠️</div>
          <p>${esc(t('attention_load_error', {}, 'تعذر تحميل صفحات العناية الخاصة.'))}</p>
          <button type="button" class="btn btn-primary" onclick="window.loadAttentionPages()">${esc(t('retry', {}, 'إعادة المحاولة'))}</button>
        </div>`;
    }
  }

  function renderPendingList(pages) {
    const container = document.getElementById('pending-pages-container');
    if (!container) return;

    if (!pages || !pages.length) {
      container.innerHTML = `
        <div class="attention-empty-state" style="grid-column: 1 / -1;">
          <div class="attention-empty-icon">✨</div>
          <h3 style="font-size:1.15rem; color:var(--text-main); font-weight:700;">
            ${esc(t('attention_empty_title', {}, 'لا توجد صفحات في العناية الخاصة حالياً'))}
          </h3>
          <p style="color:var(--text-soft); max-width:440px; font-size:0.92rem; line-height:1.6;">
            ${esc(t('attention_empty_desc', {}, 'ممتاز! جميع صفحاتك تسير بإتقان. إذا تعثرت في صفحة مستقبلاً بعد عدة محاولات تسجيل فستجدها هنا لإتقانها بنظام الحفظ الجديد.'))}
          </p>
        </div>`;
      return;
    }

    container.innerHTML = pages.map((item) => {
      const pageNum = Number(item.page_number);
      const verseSummary = (typeof formatPageVerseSummary === 'function')
        ? formatPageVerseSummary(pageNum, isEnglish())
        : '';
      const createdDate = item.created_at ? item.created_at.split(' ')[0] : '';
      const srcText = sourceLabel(item.source_task);

      return `
        <div class="attention-card" data-page="${pageNum}">
          <div class="attention-card-header">
            <span class="attention-page-badge">
              📖 ${isEnglish() ? `Page ${pageNum}` : `صفحة ${pageNum}`}
            </span>
            <span class="attention-source-badge">${esc(srcText)}</span>
          </div>

          <div class="attention-card-body">
            <div class="attention-surah-title">${esc(verseSummary || (isEnglish() ? `Page ${pageNum}` : `صفحة ${pageNum}`))}</div>
            <div class="attention-meta-row">
              <span>${esc(t('attention_escalated_date', {}, 'تاريخ التحويل:'))} ${esc(createdDate)}</span>
              <span style="color:#d97706; font-weight:600;">⏳ ${esc(t('status_in_progress', {}, 'قيد الممارسة'))}</span>
            </div>
          </div>

          <button type="button" class="btn btn-primary btn-block btn-start-attention" data-page="${pageNum}">
            🎯 ${esc(t('attention_btn_start', {}, 'بدء الإتقان بالحفظ الجديد'))}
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
        <div class="attention-empty-state" style="grid-column: 1 / -1;">
          <div class="attention-empty-icon">📁</div>
          <p style="color:var(--text-soft); font-size:0.92rem;">
            ${esc(t('attention_no_completed', {}, 'لم تُتقن أي صفحة هنا بعد.'))}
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
        <div class="attention-card" style="opacity:0.9;">
          <div class="attention-card-header">
            <span class="attention-page-badge" style="color:var(--text-soft);">
              📖 ${isEnglish() ? `Page ${pageNum}` : `صفحة ${pageNum}`}
            </span>
            <span class="badge" style="background:#10b981; color:#fff; font-size:0.75rem;">
              ✓ ${esc(t('status_completed', {}, 'متقنة'))}
            </span>
          </div>

          <div class="attention-card-body">
            <div class="attention-surah-title">${esc(verseSummary || (isEnglish() ? `Page ${pageNum}` : `صفحة ${pageNum}`))}</div>
            <div class="attention-meta-row">
              <span>${esc(t('completed_at', {}, 'تاريخ الإتمام:'))} ${esc(compDate)}</span>
            </div>
          </div>

          <button type="button" class="btn btn-ghost btn-block btn-start-attention" data-page="${pageNum}">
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
      backBtn.addEventListener('click', () => {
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
