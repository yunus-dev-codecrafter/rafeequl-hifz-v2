'use strict';

/* ==========================================================================
   Rafeequl Hifz (رفيق الحفظ) — Application Core
   Features:
   1. Modern Theme Engine (Light / Dark / System)
   2. Screen Stay-Awake Engine (Wake Lock API)
   3. Individual Page-by-Page Completion Tracking
   4. Dedicated Task Pages Controller
   5. Dynamic Mistake Logging & Badging
   ========================================================================== */

/* ---------------- 1. API Helper ---------------- */

const API = window.API = {
  async call(path, { method = 'GET', body = null, redirectOn401 = false } = {}) {
    const opts = {
      method,
      credentials: 'same-origin',
      headers: {
        'Accept': 'application/json',
      },
    };
    if (body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }

    // Only safe (GET) requests are retried. A POST may have already changed
    // data even if the gateway timed out.
    const maxAttempts = method === 'GET' ? 2 : 1;
    let res = null;
    let lastNetworkError = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      try {
        res = await fetch('../api/' + path, { ...opts, signal: controller.signal });
      } catch (e) {
        lastNetworkError = e;
        if (attempt + 1 < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 700));
          continue;
        }
        throw new Error(e && e.name === 'AbortError'
          ? 'انتهت مهلة الاتصال بالخادم. يرجى المحاولة مرة أخرى.'
          : 'تعذر الاتصال بالخادم. يرجى التحقق من الاتصال.');
      } finally {
        clearTimeout(timeoutId);
      }

      if ([502, 503, 504].includes(res.status) && attempt + 1 < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        continue;
      }
      break;
    }

    if (!res) {
      throw new Error(lastNetworkError ? 'تعذر الاتصال بالخادم. يرجى التحقق من الاتصال.' : 'تعذر الاتصال بالخادم.');
    }

    let data = null;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
      try {
        data = await res.json();
      } catch (e) {
        data = null;
      }
    }

    if (res.status === 401 && redirectOn401) {
      location.href = 'index.html';
      const authErr = new Error('انتهت الجلسة. يرجى تسجيل الدخول مجدداً.');
      authErr.status = 401;
      throw authErr;
    }

    if (!res.ok) {
      let message = apiMessage(data);
      if (!data && [502, 503, 504].includes(res.status)) {
        message = 'الخادم مشغول مؤقتاً. يرجى المحاولة مرة أخرى بعد لحظات.';
      }
      const err = new Error(message);
      err.status = res.status;
      err.data = data;
      throw err;
    }

    if (data === null) {
      const err = new Error('تعذر قراءة استجابة الخادم. يرجى إعادة تحميل الصفحة.');
      err.status = res.status;
      throw err;
    }

    return data;
  },
};

function apiMessage(data) {
  if (!data) return 'حدث خطأ غير متوقع.';
  if (data.exception) return data.exception;
  if (data.error) return data.error;
  if (data.errors) {
    const list = Object.values(data.errors);
    if (list.length) return list.join(' · ');
  }
  return 'حدث خطأ غير متوقع.';
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

let toastTimer = null;
const TOAST_VARIANTS = ['error', 'success', 'warning', 'info'];
function showToast(message, variant = false) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast hidden';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = message;
  // Backward compatible: `true` == error. Also accepts a variant string.
  el.classList.remove.apply(el.classList, TOAST_VARIANTS);
  if (variant === true) {
    el.classList.add('error');
  } else if (typeof variant === 'string' && TOAST_VARIANTS.indexOf(variant) !== -1) {
    el.classList.add(variant);
  }
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
}
window.showToast = showToast;

/* ---------------- Accessible dialog primitive ----------------
   Shared by page modals (plan/reset/absence/edit), the admin drawer and
   RHDialog.confirm(). Provides: aria-modal dialog wiring, background inert,
   focus trap, Escape-to-close, focus return and body scroll locking. */
window.RHDialog = (function () {
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const entries = new Map();
  let uid = 0;

  function isVisible(el) {
    if (!el || el.hidden || !el.isConnected) return false;
    if (el.getClientRects().length === 0) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }

  function focusables(root) {
    return Array.from(root.querySelectorAll(FOCUSABLE)).filter(function (el) {
      return !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true' && isVisible(el);
    });
  }

  function topEntry() {
    let top = null;
    entries.forEach(function (entry) { top = entry; });
    return top;
  }

  function setBackgroundInert(overlay, activate) {
    if (!activate) {
      (overlay || []).forEach(function (item) {
        if (!item.node) return;
        item.node.inert = item.inert;
        if (item.ariaHidden === null) item.node.removeAttribute('aria-hidden');
        else item.node.setAttribute('aria-hidden', item.ariaHidden);
      });
      return [];
    }
    const saved = [];
    Array.from(document.body.children).forEach(function (node) {
      if (node === overlay) return;
      const tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'TEMPLATE') return;
      saved.push({ node: node, inert: !!node.inert, ariaHidden: node.getAttribute('aria-hidden') });
      node.inert = true;
      node.setAttribute('aria-hidden', 'true');
    });
    return saved;
  }

  function open(overlay, options) {
    if (!overlay || entries.has(overlay)) return false;
    options = options || {};
    const panel = options.panel
      || overlay.querySelector('[role="dialog"], [role="alertdialog"]')
      || overlay.querySelector('.modal')
      || overlay.firstElementChild
      || overlay;

    if (panel && panel !== overlay) {
      if (!panel.hasAttribute('role')) panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'true');
      if (!panel.hasAttribute('aria-label') && !panel.hasAttribute('aria-labelledby')) {
        const heading = panel.querySelector('h1, h2, h3, h4');
        if (heading) {
          if (!heading.id) heading.id = 'rh-dialog-title-' + (++uid);
          panel.setAttribute('aria-labelledby', heading.id);
        }
      }
    }
    if (options.labelledby && panel && panel !== overlay) {
      panel.setAttribute('aria-labelledby', options.labelledby);
    }

    let trigger = options.trigger || document.activeElement;
    if (trigger === document.body || trigger === document.documentElement) trigger = null;

    overlay.classList.remove('hidden');
    overlay.removeAttribute('aria-hidden');
    overlay.inert = false;

    const saved = setBackgroundInert(overlay, true);
    document.body.classList.add('rh-dialog-open');

    const entry = {
      overlay: overlay,
      panel: panel,
      trigger: trigger,
      options: options,
      saved: saved,
      keyHandler: null,
    };

    entry.keyHandler = function (event) {
      if (entries.get(overlay) !== entry || topEntry() !== entry) return;
      if (event.key === 'Escape') {
        if (options.escapeCloses === false) return;
        event.preventDefault();
        event.stopPropagation();
        close(overlay, { restoreFocus: true });
        return;
      }
      if (event.key !== 'Tab') return;
      const list = focusables(panel);
      if (!list.length) {
        event.preventDefault();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (!panel.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    entries.set(overlay, entry);
    document.addEventListener('keydown', entry.keyHandler, true);

    let initial = options.initialFocus || null;
    if (typeof initial === 'string') initial = panel.querySelector(initial);
    if (!initial || !isVisible(initial)) {
      const list = focusables(panel);
      initial = list[0] || panel;
    }
    if (initial && !/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(initial.tagName) && !initial.hasAttribute('tabindex')) {
      initial.setAttribute('tabindex', '-1');
    }
    if (initial && typeof initial.focus === 'function') {
      try { initial.focus({ preventScroll: true }); } catch (e) { initial.focus(); }
    }
    return true;
  }

  function close(overlay, options) {
    const entry = entries.get(overlay);
    if (!entry) return false;
    options = options || {};
    entries.delete(overlay);
    document.removeEventListener('keydown', entry.keyHandler, true);
    setBackgroundInert(entry.saved, false);
    overlay.classList.add('hidden');
    if (!entries.size) document.body.classList.remove('rh-dialog-open');

    if (typeof entry.options.onClose === 'function') {
      try { entry.options.onClose(); } catch (e) { console.error(e); }
    }

    const shouldRestore = options.restoreFocus !== false && entry.options.restoreFocus !== false;
    if (shouldRestore) {
      let target = entry.trigger;
      if (!target || !isVisible(target)) {
        target = entry.options.fallbackFocus || null;
        if (typeof target === 'string') target = document.querySelector(target);
        if (typeof target === 'function') target = target();
      }
      if (target && isVisible(target) && typeof target.focus === 'function') {
        try { target.focus({ preventScroll: true }); } catch (e2) { target.focus(); }
      }
    }
    return true;
  }

  function isOpen(overlay) {
    return entries.has(overlay);
  }

  let confirmSeq = 0;
  function confirmDialog(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      const id = 'rh-confirm-' + (++confirmSeq);
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay rh-confirm-overlay';
      overlay.id = id;
      overlay.innerHTML =
        '<div class="modal rh-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="' + id + '-title" aria-describedby="' + id + '-msg">' +
          '<div class="modal-head"><h2 id="' + id + '-title" class="rh-confirm-title"></h2></div>' +
          '<p id="' + id + '-msg" class="rh-confirm-message"></p>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn btn-ghost" data-rh-confirm-cancel></button>' +
            '<button type="button" class="btn ' + (opts.danger ? 'btn-danger-confirm' : 'btn-primary') + '" data-rh-confirm-ok></button>' +
          '</div>' +
        '</div>';
      const panel = overlay.firstElementChild;
      const titleEl = overlay.querySelector('.rh-confirm-title');
      const msgEl = overlay.querySelector('.rh-confirm-message');
      const cancelBtn = overlay.querySelector('[data-rh-confirm-cancel]');
      const okBtn = overlay.querySelector('[data-rh-confirm-ok]');
      titleEl.textContent = opts.title || (window.I18N ? I18N.t('confirm_title') : 'تأكيد الإجراء');
      msgEl.textContent = opts.message || '';
      cancelBtn.textContent = opts.cancelLabel || (window.I18N ? I18N.t('btn_cancel') : 'إلغاء');
      okBtn.textContent = opts.confirmLabel || (window.I18N ? I18N.t('confirm_ok') : 'تأكيد');

      let settled = false;
      function settle(value) {
        if (settled) return;
        settled = true;
        resolve(value);
      }
      function finish(value) {
        settle(value);
        close(overlay, { restoreFocus: true });
      }

      cancelBtn.addEventListener('click', function () { finish(false); });
      okBtn.addEventListener('click', function () { finish(true); });
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) finish(false);
      });

      document.body.appendChild(overlay);
      open(overlay, {
        panel: panel,
        initialFocus: cancelBtn,
        trigger: opts.trigger || document.activeElement,
        fallbackFocus: opts.fallbackFocus,
        onClose: function () { settle(false); },
      });
    });
  }

  return {
    open: open,
    close: close,
    isOpen: isOpen,
    confirm: confirmDialog,
  };
})();

/* ---------------- 2. Theme Engine (Light / Dark) ---------------- */

const THEME_KEY = 'hifz-theme';
let currentTheme = 'system';

try {
  currentTheme = localStorage.getItem(THEME_KEY) || 'system';
} catch (e) {
  currentTheme = 'system';
}

function applyTheme(theme) {
  currentTheme = theme;
  const html = document.documentElement;
  if (theme === 'system') {
    const isDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    html.setAttribute('data-theme', isDark ? 'dark' : 'light');
  } else {
    html.setAttribute('data-theme', theme);
  }
  updateThemeIcon();
  try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
}

function updateThemeIcon() {
  const btns = document.querySelectorAll('.theme-toggle-btn');
  const active = document.documentElement.getAttribute('data-theme');
  btns.forEach((btn) => {
    btn.setAttribute('data-current-theme', active);
    btn.title = active === 'dark'
      ? (window.I18N ? I18N.t('theme_toggle_title_dark') : 'الوضع الحالي: داكن (انقر للتحويل إلى الفاتح)')
      : (window.I18N ? I18N.t('theme_toggle_title_light') : 'الوضع الحالي: فاتح (انقر للتحويل إلى الداكن)');
    btn.setAttribute('aria-label', btn.title);
  });
}

function cycleTheme() {
  const currentActive = document.documentElement.getAttribute('data-theme');
  if (currentActive === 'dark') {
    applyTheme('light');
    showToast(window.I18N ? I18N.t('toast_theme_light') : 'تم التحويل إلى الوضع الفاتح ☀️');
  } else {
    applyTheme('dark');
    showToast(window.I18N ? I18N.t('toast_theme_dark') : 'تم التحويل إلى الوضع الداكن 🌙');
  }
}

function initThemeEngine() {
  applyTheme(currentTheme);
  document.querySelectorAll('.theme-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', cycleTheme);
  });
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (currentTheme === 'system') applyTheme('system');
    });
  }
}

/* ---------------- 3. Wake Lock Engine (Stay Awake) ---------------- */

const WAKELOCK_KEY = 'hifz-wakelock';
let wakeLockSentinel = null;
let wakeLockEnabled = true;

try {
  const storedWake = localStorage.getItem(WAKELOCK_KEY);
  if (storedWake !== null) wakeLockEnabled = storedWake === '1';
} catch (e) {
  wakeLockEnabled = true;
}

function wakeLockSupported() {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
}

function updateWakeLockUI() {
  const btns = document.querySelectorAll('.wakelock-toggle-btn');
  btns.forEach((btn) => {
    btn.setAttribute('data-wakelock', wakeLockEnabled ? 'on' : 'off');
    btn.title = wakeLockEnabled
      ? (window.I18N ? I18N.t('wakelock_title_on') : 'إبقاء الشاشة مضاءة: مفعّل (لن تنطفئ الشاشة أثناء التلاوة)')
      : (window.I18N ? I18N.t('wakelock_title_off') : 'إبقاء الشاشة مضاءة: متوقف (ستنطفئ الشاشة بشكل طبيعي)');
    btn.setAttribute('aria-label', btn.title);
  });
}

async function requestWakeLock() {
  if (!wakeLockEnabled || !wakeLockSupported()) {
    updateWakeLockUI();
    return;
  }
  try {
    if (wakeLockSentinel && !wakeLockSentinel.released) return;
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel.addEventListener('release', () => {
      wakeLockSentinel = null;
      updateWakeLockUI();
    });
    updateWakeLockUI();
  } catch (err) {
    updateWakeLockUI();
  }
}

async function releaseWakeLock() {
  if (wakeLockSentinel) {
    try { await wakeLockSentinel.release(); } catch (e) {}
    wakeLockSentinel = null;
  }
  updateWakeLockUI();
}

function toggleWakeLock() {
  wakeLockEnabled = !wakeLockEnabled;
  try { localStorage.setItem(WAKELOCK_KEY, wakeLockEnabled ? '1' : '0'); } catch (e) {}
  if (wakeLockEnabled) {
    requestWakeLock();
    showToast(window.I18N ? I18N.t('toast_wake_on') : 'تم تفعيل إبقاء الشاشة مضاءة 💡');
  } else {
    releaseWakeLock();
    showToast(window.I18N ? I18N.t('toast_wake_off') : 'تم إيقاف إبقاء الشاشة مضاءة');
  }
  updateWakeLockUI();
}

function initWakeLockEngine() {
  updateWakeLockUI();
  if (wakeLockEnabled) requestWakeLock();

  document.querySelectorAll('.wakelock-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', toggleWakeLock);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && wakeLockEnabled) {
      requestWakeLock();
    } else if (document.hidden) {
      releaseWakeLock();
    }
  });
}

/* ---------------- 3b. Web Audio Feedback Engine ---------------- */

const AudioEngine = {
  enabled: true,
  init() {
    try {
      const stored = localStorage.getItem('hifz-sound');
      if (stored !== null) this.enabled = stored === '1';
    } catch (e) {
      this.enabled = true;
    }
    this.updateUI();
    document.querySelectorAll('.sound-toggle-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.toggle());
    });
  },
  updateUI() {
    document.querySelectorAll('.sound-toggle-btn').forEach((btn) => {
      btn.setAttribute('data-sound', this.enabled ? 'on' : 'off');
      btn.title = this.enabled
        ? (window.I18N ? I18N.t('sound_toggle_title_on') : 'المؤثرات الصوتية: مفعّلة (انقر للكتم)')
        : (window.I18N ? I18N.t('sound_toggle_title_off') : 'المؤثرات الصوتية: مكتومة (انقر للتفعيل)');
      btn.setAttribute('aria-label', btn.title);
    });
  },
  toggle() {
    this.enabled = !this.enabled;
    try { localStorage.setItem('hifz-sound', this.enabled ? '1' : '0'); } catch (e) {}
    this.updateUI();
    showToast(this.enabled ? (window.I18N ? I18N.t('toast_sound_on') : 'تم تفعيل المؤثرات الصوتية 🔊') : (window.I18N ? I18N.t('toast_sound_off') : 'تم كتم المؤثرات الصوتية 🔇'));
    if (this.enabled) this.playSuccess();
  },
  playSuccess() {
    if (!this.enabled) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, ctx.currentTime); // C5
      osc.frequency.exponentialRampToValueAtTime(659.25, ctx.currentTime + 0.12); // E5
      osc.frequency.exponentialRampToValueAtTime(783.99, ctx.currentTime + 0.28); // G5
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.5);
    } catch (e) {}
  },
  playCelebration() {
    if (!this.enabled) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const notes = [523.25, 659.25, 783.99, 1046.50]; // C5, E5, G5, C6
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.09);
        gain.gain.setValueAtTime(0.1, ctx.currentTime + idx * 0.09);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + idx * 0.09 + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + idx * 0.09);
        osc.stop(ctx.currentTime + idx * 0.09 + 0.35);
      });
    } catch (e) {}
  },
  playUndo() {
    if (!this.enabled) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(659.25, ctx.currentTime); // E5
      osc.frequency.exponentialRampToValueAtTime(440.00, ctx.currentTime + 0.18); // A4
      gain.gain.setValueAtTime(0.09, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.3);
    } catch (e) {}
  }
};

/* ---------------- 3c. PWA Installation Engine ---------------- */

let deferredInstallPrompt = null;

function isAppStandalone() {
  return (
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true ||
    document.referrer.includes('android-app://')
  );
}

// True if the user installed the app on a previous visit (persisted flag).
// This is what keeps the install button from coming back in a browser tab
// after the app has been installed.
function wasInstalledPreviously() {
  try { return localStorage.getItem('pwa_installed') === 'true'; } catch (e) { return false; }
}

function markAppInstalled() {
  try { localStorage.setItem('pwa_installed', 'true'); } catch (e) {}
}

function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

function isAndroid() {
  return /Android/.test(navigator.userAgent);
}

// The install flow only makes sense on phones/tablets. On a desktop browser the
// install button / banner is just noise, so we keep it hidden there entirely.
function isMobileDevice() {
  if (isIOS() || isAndroid()) return true;
  // iPadOS 13+ reports itself as "Macintosh" but is touch-capable.
  if (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) return true;
  return false;
}

// Register sw.js with a single retry. InfinityFree's "Browser Security System"
// serves sw.js as an HTML challenge (wrong MIME type) until its __test cookie
// is set, so the very first registration attempt can transiently fail.
function registerServiceWorker(attempt = 0) {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) {
    console.warn('[PWA] Insecure origin (http://): Service Worker requires HTTPS to enable automatic installation.');
    return;
  }
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      console.log('[PWA] Service Worker registered with scope:', reg.scope);
      try { reg.update(); } catch (e) {}
    })
    .catch((err) => {
      if (attempt < 1) {
        console.warn('[PWA] Service Worker registration failed, retrying:', err);
        setTimeout(() => registerServiceWorker(attempt + 1), 1500);
      } else {
        console.warn('[PWA] Service Worker registration failed:', err);
      }
    });

  if (!window._swControllerChangeBound) {
    window._swControllerChangeBound = true;
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });
  }
}

async function initPWAEngine() {
  // 1. Register Service Worker if in secure context (https:// or localhost)
  registerServiceWorker();

  // Warm the 1.3 MB Qur'an text bundle after the app shell is ready. It is no
  // longer part of the blocking install precache, but this keeps flashcards
  // readable offline after the first visit without slowing installation.
  setTimeout(() => {
    if (navigator.onLine) {
      fetch('data/quran-uthmani.json').catch(() => {});
    }
  }, 6000);

  const headerInstallBtn = document.getElementById('btn-install-app');
  const banner = document.getElementById('pwa-install-banner');
  const bannerInstallBtn = document.getElementById('btn-banner-install');
  const bannerDismissBtn = document.getElementById('btn-banner-dismiss');

  const hideInstallUI = () => {
    if (headerInstallBtn) headerInstallBtn.classList.add('hidden');
    if (banner) banner.classList.add('hidden');
  };

  // Single source of truth for whether we may offer installation at all.
  // Once the app has been installed it must NEVER be offered again — on any
  // device — so this checks the persisted flag, standalone mode and device type.
  const shouldOfferInstall = () => {
    if (isAppStandalone()) {
      markAppInstalled();
      return false;
    }
    if (wasInstalledPreviously()) return false;
    if (!isMobileDevice()) return false;
    return true;
  };

  const showInstallUI = () => {
    // Hard gate: never reveal the button/banner once installed (or on desktop).
    if (!shouldOfferInstall()) {
      hideInstallUI();
      return;
    }
    if (headerInstallBtn) headerInstallBtn.classList.remove('hidden');
    if (banner) {
      let dismissed = false;
      try {
        const t = localStorage.getItem('pwa_banner_dismissed');
        if (t && Date.now() - parseInt(t, 10) < 7 * 86400000) dismissed = true;
      } catch (e) {}
      if (!dismissed) banner.classList.remove('hidden');
    }
  };

  // Wire up click handlers immediately
  const triggerInstall = (e) => {
    if (e) {
      try { e.preventDefault(); e.stopPropagation(); } catch (err) {}
    }
    showInstallGuideModal();
  };

  if (headerInstallBtn) {
    headerInstallBtn.addEventListener('click', triggerInstall);
  }
  if (bannerInstallBtn) {
    bannerInstallBtn.addEventListener('click', triggerInstall);
  }
  if (bannerDismissBtn && banner) {
    bannerDismissBtn.addEventListener('click', () => {
      banner.classList.add('hidden');
      try { localStorage.setItem('pwa_banner_dismissed', String(Date.now())); } catch (e) {}
    });
  }

  // These listeners are attached on EVERY device / page (before any early
  // return) so a completed installation is always remembered and the install
  // button can never reappear afterwards.
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    markAppInstalled();
    hideInstallUI();
    const modal = document.getElementById('install-guide-modal');
    if (modal) modal.classList.add('hidden');
    showToast(window.I18N ? I18N.t('app_installed_toast') : '🎉 تم تثبيت التطبيق بنجاح!');
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    showInstallUI(); // gated by shouldOfferInstall()
  });

  // Persist the "installed" state if we ever find ourselves running as the
  // installed (standalone) app, in case the install event was missed.
  if (window.matchMedia) {
    const onStandaloneChange = () => {
      if (isAppStandalone()) {
        markAppInstalled();
        hideInstallUI();
      }
    };
    try {
      window.matchMedia('(display-mode: standalone)').addEventListener('change', onStandaloneChange);
    } catch (e) {
      try { window.matchMedia('(display-mode: standalone)').addListener(onStandaloneChange); } catch (e2) {}
    }
  }

  // 2. Already installed (or running standalone, or on desktop)? Never show UI.
  if (!shouldOfferInstall()) {
    hideInstallUI();
    return;
  }

  // 3. Chromium installed-apps check
  if (typeof navigator.getInstalledRelatedApps === 'function') {
    try {
      const relatedApps = await navigator.getInstalledRelatedApps();
      if (relatedApps && relatedApps.length > 0) {
        markAppInstalled();
        hideInstallUI();
        return;
      }
    } catch (e) {}
  }

  // 4. Normal browser tab on a phone/tablet: offer installation.
  showInstallUI();
}

function showInstallGuideModal() {
  let modal = document.getElementById('install-guide-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'install-guide-modal';
    modal.className = 'modal-overlay hidden';
    
    const userIsIOS = isIOS();
    const userIsAndroid = isAndroid();
    const userIsDesktop = !userIsIOS && !userIsAndroid;
    const insecureOrigin = !window.isSecureContext;

    modal.innerHTML = `
      <div class="modal ios-install-box" style="max-width:490px;" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 data-i18n="install_modal_title">تثبيت رفيق الحفظ على جهازك</h3>
          <button type="button" class="btn btn-ghost btn-close-guide" style="padding:0.25rem 0.6rem;">✕</button>
        </div>
        <div class="modal-body" style="padding:0.8rem 0;">
          ${insecureOrigin ? `
          <div style="background:#fef3c7; border:1px solid #f59e0b; border-radius:8px; padding:0.7rem 0.9rem; margin-bottom:1rem; font-size:0.85rem; color:#92400e; line-height:1.6;">
            <strong data-i18n="install_insecure_title">⚠️ اتصال غير آمن (http://)</strong><br>
            <span data-i18n="install_insecure_desc">لتثبيت التطبيق كأيقونة مستقلة بملء الشاشة، افتح الموقع عبر الرابط الآمن (https://) ثم أعد المحاولة.</span>
          </div>` : ''}
          <div style="display:flex; gap:0.4rem; margin-bottom:1rem; border-bottom:1px solid var(--border-color); padding-bottom:0.5rem; flex-wrap:wrap;">
            <button type="button" id="tab-guide-android" class="btn btn-ghost ${userIsAndroid ? 'btn-primary' : ''}" style="flex:1 1 auto; font-size:0.82rem; padding:0.4rem 0.6rem;" data-i18n="android_install_tab">
              🤖 أندرويد (Chrome)
            </button>
            <button type="button" id="tab-guide-ios" class="btn btn-ghost ${userIsIOS ? 'btn-primary' : ''}" style="flex:1 1 auto; font-size:0.82rem; padding:0.4rem 0.6rem;" data-i18n="ios_install_tab">
              🍎 آيفون (Safari)
            </button>
            <button type="button" id="tab-guide-desktop" class="btn btn-ghost ${userIsDesktop ? 'btn-primary' : ''}" style="flex:1 1 auto; font-size:0.82rem; padding:0.4rem 0.6rem;" data-i18n="desktop_install_tab">
              💻 كمبيوتر (Chrome / Edge)
            </button>
          </div>

          <!-- Android Steps -->
          <div id="guide-steps-android" class="${userIsAndroid ? '' : 'hidden'}">
            <div id="quick-install-container-android" class="${deferredInstallPrompt ? '' : 'hidden'}" style="margin-bottom:1.2rem; text-align:center;">
              <button type="button" id="btn-quick-install-prompt-android" class="btn btn-primary" style="width:100%; justify-content:center; padding:0.75rem; font-weight:700; font-size:0.95rem;">
                <span data-i18n="install_quick_btn">⚡ محاولة التثبيت التلقائي الفوري</span>
              </button>
              <p style="font-size:0.8rem; color:var(--text-muted, #64748b); margin-top:0.4rem; margin-bottom:0;" data-i18n="install_quick_hint">
                إذا ظهر تنبيه المتصفح «تعذر تثبيت التطبيق»، اتبع الخطوات السريعة أدناه:
              </p>
            </div>

            <ul class="ios-guide-list">
              <li class="ios-guide-step">
                <span class="ios-step-num">1</span>
                <span class="ios-step-text" data-i18n="android_install_step1">اضغط على زر القائمة (الثلاث نقاط ⋮) في أعلى المتصفح.</span>
              </li>
              <li class="ios-guide-step">
                <span class="ios-step-num">2</span>
                <span class="ios-step-text" data-i18n="android_install_step2">اختر «الإضافة إلى الشاشة الرئيسية» (Add to Home screen) أو «تثبيت التطبيق».</span>
              </li>
              <li class="ios-guide-step">
                <span class="ios-step-num">3</span>
                <span class="ios-step-text" data-i18n="android_install_step3">اضغط «إضافة» وسيتم تثبيت التطبيق فوراً ليعمل كأي تطبيق أصيل بملء الشاشة!</span>
              </li>
            </ul>
          </div>

          <!-- iOS Steps -->
          <div id="guide-steps-ios" class="${userIsIOS ? '' : 'hidden'}">
            <div style="background:rgba(15, 118, 110, 0.08); border:1px solid var(--accent, #0f766e); border-radius:8px; padding:0.6rem 0.8rem; margin-bottom:0.8rem; font-size:0.82rem; line-height:1.6;">
              <strong>💡 تنبيه لمستخدمي iPhone:</strong><br>
              تأكد من فتح الرابط عبر متصفح <strong>Safari الأصلي</strong> (إذا فتحته من واتساب أو تطبيق آخر، اضغط أولاً على فتح في Safari).
            </div>
            <ul class="ios-guide-list">
              <li class="ios-guide-step">
                <span class="ios-step-num">1</span>
                <span class="ios-step-text" data-i18n="ios_install_step1">اضغط على زر المشاركة (Share ⎋) في شريط متصفح Safari السفلي.</span>
              </li>
              <li class="ios-guide-step">
                <span class="ios-step-num">2</span>
                <span class="ios-step-text" data-i18n="ios_install_step2">مرر للأسفل في القائمة واختر «إضافة إلى الشاشة الرئيسية» (Add to Home Screen ⊞).</span>
              </li>
              <li class="ios-guide-step">
                <span class="ios-step-num">3</span>
                <span class="ios-step-text" data-i18n="ios_install_step3">اضغط «إضافة» (Add) في الزاوية العلوية وسيتم تثبيت التطبيق كأيقونة مستقلة.</span>
              </li>
            </ul>
          </div>

          <!-- Desktop Steps -->
          <div id="guide-steps-desktop" class="${userIsDesktop ? '' : 'hidden'}">
            <div id="quick-install-container-desktop" class="${deferredInstallPrompt ? '' : 'hidden'}" style="margin-bottom:1.2rem; text-align:center;">
              <button type="button" id="btn-quick-install-prompt-desktop" class="btn btn-primary" style="width:100%; justify-content:center; padding:0.75rem; font-weight:700; font-size:0.95rem;">
                <span data-i18n="install_quick_btn">⚡ محاولة التثبيت التلقائي الفوري</span>
              </button>
            </div>
            <ul class="ios-guide-list">
              <li class="ios-guide-step">
                <span class="ios-step-num">1</span>
                <span class="ios-step-text" data-i18n="desktop_install_step1">انقر على أيقونة التثبيت (⊕) في شريط العنوان أعلى المتصفح.</span>
              </li>
              <li class="ios-guide-step">
                <span class="ios-step-num">2</span>
                <span class="ios-step-text" data-i18n="desktop_install_step2">أو اضغط على قائمة المتصفح (الثلاث نقاط ⋮) واختر «تثبيت رفيق الحفظ» (Install).</span>
              </li>
              <li class="ios-guide-step">
                <span class="ios-step-num">3</span>
                <span class="ios-step-text" data-i18n="desktop_install_step3">اضغط «تثبيت» وسيفتح التطبيق فوراً في نافذة مستقلة وسريعة كأي برنامج أصيل!</span>
              </li>
            </ul>
          </div>

          <!-- Note box -->
          <div style="background:var(--bg-card, #f8f9fa); border:1px solid var(--border-color, #e2e8f0); border-radius:8px; padding:0.75rem 1rem; margin-top:1rem; font-size:0.85rem; color:var(--text-muted, #64748b); line-height:1.5;">
            <span data-i18n="install_modal_note">💡 ملاحظة: خيار «الإضافة إلى الشاشة الرئيسية» من قائمة المتصفح يثبّت التطبيق فوراً على هاتفك ليعمل كتطبيق أصيل مستقل مع أيقونة المصحف وبملء الشاشة!</span>
          </div>
        </div>
        <div class="modal-foot" style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; flex-wrap:wrap;">
          <button type="button" id="btn-guide-already-installed" class="btn btn-ghost" style="font-size:0.82rem;" data-i18n="install_already_done_btn">✓ قمت بتثبيته بالفعل (إخفاء الزر)</button>
          <button type="button" class="btn btn-primary btn-close-guide" data-i18n="ios_install_modal_close">فهمت ذلك</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    const btnAndroid = modal.querySelector('#tab-guide-android');
    const btnIos = modal.querySelector('#tab-guide-ios');
    const btnDesktop = modal.querySelector('#tab-guide-desktop');
    const stepsAndroid = modal.querySelector('#guide-steps-android');
    const stepsIos = modal.querySelector('#guide-steps-ios');
    const stepsDesktop = modal.querySelector('#guide-steps-desktop');

    const handlePrompt = async () => {
      if (!deferredInstallPrompt) return;
      try {
        const promptEvent = deferredInstallPrompt;
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        if (choice && choice.outcome === 'accepted') {
          console.log('[PWA] User accepted prompt');
          modal.classList.add('hidden');
          markAppInstalled();
          const headerBtn = document.getElementById('btn-install-app');
          if (headerBtn) headerBtn.classList.add('hidden');
          const pwaBanner = document.getElementById('pwa-install-banner');
          if (pwaBanner) pwaBanner.classList.add('hidden');
          showToast(window.I18N ? I18N.t('app_installed_toast') : '🎉 تم تثبيت التطبيق بنجاح!');
        }
      } catch (err) {
        console.warn('[PWA] Prompt error:', err);
      }
    };

    const btnAlreadyInstalled = modal.querySelector('#btn-guide-already-installed');
    if (btnAlreadyInstalled) {
      btnAlreadyInstalled.addEventListener('click', () => {
        markAppInstalled();
        const headerBtn = document.getElementById('btn-install-app');
        if (headerBtn) headerBtn.classList.add('hidden');
        const pwaBanner = document.getElementById('pwa-install-banner');
        if (pwaBanner) pwaBanner.classList.add('hidden');
        modal.classList.add('hidden');
        showToast(window.I18N ? I18N.t('app_installed_toast') : '🎉 تم تثبيت التطبيق بنجاح على جهازك!');
      });
    }

    const btnQuickAndroid = modal.querySelector('#btn-quick-install-prompt-android');
    if (btnQuickAndroid) btnQuickAndroid.addEventListener('click', handlePrompt);

    const btnQuickDesktop = modal.querySelector('#btn-quick-install-prompt-desktop');
    if (btnQuickDesktop) btnQuickDesktop.addEventListener('click', handlePrompt);

    const selectTab = (activeBtn, activeSteps) => {
      [btnAndroid, btnIos, btnDesktop].forEach((b) => b && b.classList.remove('btn-primary'));
      [stepsAndroid, stepsIos, stepsDesktop].forEach((s) => s && s.classList.add('hidden'));
      if (activeBtn) activeBtn.classList.add('btn-primary');
      if (activeSteps) activeSteps.classList.remove('hidden');
    };

    if (btnAndroid) btnAndroid.addEventListener('click', () => selectTab(btnAndroid, stepsAndroid));
    if (btnIos) btnIos.addEventListener('click', () => selectTab(btnIos, stepsIos));
    if (btnDesktop) btnDesktop.addEventListener('click', () => selectTab(btnDesktop, stepsDesktop));

    modal.querySelectorAll('.btn-close-guide').forEach((b) => {
      b.addEventListener('click', () => modal.classList.add('hidden'));
    });
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.add('hidden');
    });
  }

  // Update quick install button visibility if deferredInstallPrompt changed
  const quickContainerAndroid = modal.querySelector('#quick-install-container-android');
  if (quickContainerAndroid) {
    quickContainerAndroid.classList.toggle('hidden', !deferredInstallPrompt);
  }
  const quickContainerDesktop = modal.querySelector('#quick-install-container-desktop');
  if (quickContainerDesktop) {
    quickContainerDesktop.classList.toggle('hidden', !deferredInstallPrompt);
  }

  if (window.I18N && typeof window.I18N.translateContainer === 'function') {
    window.I18N.translateContainer(modal);
  }
  modal.classList.remove('hidden');
}

/* ---------------- 4. Shared State & Metadata ---------------- */

const sharedState = {
  tasks: [],
  user: null,
  date: '',
  history: [],
  badges: {},
  surahs: null,
  cycle: null,
  tafreet: null,
  absence: null,
};

let sharedDataPromise = null;
let lastSharedFetchLogicalDate = '';

function getClientLogicalDateStr() {
  const d = new Date();
  d.setHours(d.getHours() - 6); // 6:00 AM logical day cutoff
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

async function loadSharedData() {
  if (sharedDataPromise) return sharedDataPromise;

  sharedDataPromise = (async () => {
    lastSharedFetchLogicalDate = getClientLogicalDateStr();
    const [tasksRes, historyRes] = await Promise.all([
      API.call('tasks/get_daily_tasks.php', { redirectOn401: true }),
      API.call('mistakes/get_history.php', { redirectOn401: true }),
    ]);

    sharedState.tasks = tasksRes.tasks || [];
    sharedState.user = tasksRes.user || null;
    sharedState.date = tasksRes.date || '';
    sharedState.cycle = tasksRes.cycle || null;
    sharedState.tafreet = tasksRes.tafreet || null;
    sharedState.absence = tasksRes.absence || null;
    sharedState.strongPages = tasksRes.strong_pages || {};
    sharedState.ramadanMode = Boolean(tasksRes.ramadan_mode);
    sharedState.ramadanModeSince = tasksRes.ramadan_mode_since || null;
    try {
      localStorage.setItem('rh_ramadan_mode', sharedState.ramadanMode ? '1' : '0');
    } catch (e) {}
    if (typeof window.RHNavUpdateRamadan === 'function') {
      window.RHNavUpdateRamadan();
    }
    sharedState.specialAttentionCount = parseInt(tasksRes.special_attention_count || '0', 10);
    sharedState.specialAttentionDaily = tasksRes.special_attention_daily || null;
    sharedState.gharibDaily = tasksRes.gharib_daily || null;

    // A forced first-login password change takes priority over everything else.
    if (sharedState.user && sharedState.user.must_change_password) {
      location.replace('change-password.html');
      return { tasks: [], user: sharedState.user, history: [] };
    }

    sharedState.history = historyRes.history || [];
    sharedState.analytics = historyRes.analytics || null;
    sharedState.badges = {};
    sharedState.history.forEach((m) => {
      sharedState.badges[m.page_number] = (sharedState.badges[m.page_number] || 0) + 1;
    });

    return { tasks: sharedState.tasks, user: sharedState.user, history: sharedState.history };
  })();

  try {
    return await sharedDataPromise;
  } finally {
    sharedDataPromise = null;
  }
}

/* ---------------- 5. Auth Controller (index.html) ---------------- */

/** A new login should re-arm the entry gate in this tab. */
function clearEntryGateSession() {
  try {
    sessionStorage.removeItem('rh_entry_gate_done');
    sessionStorage.removeItem('rh_entry_gate_done_v2');
    sessionStorage.removeItem('rh_entry_gate_done_v3');
    sessionStorage.removeItem('rh_entry_gate_done_v4');
    sessionStorage.removeItem('rh_entry_gate_done_v5');
    sessionStorage.removeItem('rh_kalimaat_test_session');
  } catch (e) {}
}

function initAuthPage() {
  const tabs = document.querySelectorAll('.tab');
  const registerForm = document.getElementById('register-form');
  const loginForm = document.getElementById('login-form');
  const registerPanel = document.getElementById('register-panel');
  const loginPanel = document.getElementById('login-panel');
  const errorBox = document.getElementById('auth-error');
  const existingFields = document.getElementById('existing-fields');

  // If user already has an active session, route them to the right landing page.
  API.call('auth/me.php', { method: 'GET' })
    .then((res) => {
      if (res && res.success && res.user) {
        if (res.user.must_change_password) {
          location.href = 'change-password.html';
        } else if (res.user.role === 'SUPER_ADMIN' || res.user.role === 'ADMIN') {
          location.href = 'admin.html';
        } else {
          location.href = 'dashboard.html';
        }
      }
    })
    .catch(() => {});

  function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.toggle('hidden', !message);
  }

  function setActiveTab(tab) {
    tabs.forEach((t) => {
      const active = t === tab;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
      t.setAttribute('tabindex', active ? '0' : '-1');
    });
    const isRegister = tab.dataset.tab === 'register';
    if (registerPanel) registerPanel.classList.toggle('hidden', !isRegister);
    if (loginPanel) loginPanel.classList.toggle('hidden', isRegister);
    showError('');
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => setActiveTab(tab));
    tab.addEventListener('keydown', (e) => {
      let next = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        next = tabs[(index + 1) % tabs.length];
      } else if (e.key === 'Home') {
        next = tabs[0];
      } else if (e.key === 'End') {
        next = tabs[tabs.length - 1];
      }
      if (!next) return;
      e.preventDefault();
      setActiveTab(next);
      next.focus();
    });
  });

  registerForm.querySelectorAll('input[name="user_type"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      const isExisting = radio.value === 'EXISTING';
      existingFields.classList.toggle('hidden', !isExisting);
      const pageInput = document.getElementById('reg-page');
      if (isExisting) {
        pageInput.setAttribute('required', 'required');
        pageInput.focus();
      } else {
        pageInput.removeAttribute('required');
      }
    });
  });

  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('');
    const btn = registerForm.querySelector('button[type="submit"]');
    btn.disabled = true;

    const daysSelect = document.getElementById('reg-days');
    const body = {
      name: document.getElementById('reg-name').value.trim(),
      email: document.getElementById('reg-email').value.trim(),
      password: document.getElementById('reg-password').value,
      user_type: registerForm.querySelector('input[name="user_type"]:checked')?.value || 'NEW',
      murajaah_days: daysSelect ? (parseInt(daysSelect.value, 10) || 6) : 6,
    };

    if (body.user_type === 'EXISTING') {
      body.current_hifz_page = parseInt(document.getElementById('reg-page').value, 10);
    }

    try {
      const res = await API.call('auth/register.php', { method: 'POST', body });
      if (res.user && res.user.name) {
        localStorage.setItem('hifz_name', res.user.name);
      }
      clearEntryGateSession();
      showToast(window.I18N ? I18N.t('auth_welcome_toast') : 'تم إنشاء الحساب بنجاح! مرحباً بك 📖');
      setTimeout(() => { location.href = 'dashboard.html'; }, 400);
    } catch (err) {
      showError(err.message);
      btn.disabled = false;
    }
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('');
    const btn = loginForm.querySelector('button[type="submit"]');
    btn.disabled = true;

    const body = {
      email: document.getElementById('login-email').value.trim(),
      password: document.getElementById('login-password').value,
    };

    try {
      const res = await API.call('auth/login.php', { method: 'POST', body });
      if (res.user && res.user.name) {
        localStorage.setItem('hifz_name', res.user.name);
      }
      clearEntryGateSession();
      showToast(window.I18N ? I18N.t('auth_login_toast') : 'تم تسجيل الدخول بنجاح ✓');
      const isAdmin = res.user && (res.user.role === 'SUPER_ADMIN' || res.user.role === 'ADMIN');
      const dest = res.user && res.user.must_change_password
        ? 'change-password.html'
        : (isAdmin ? 'admin.html' : 'dashboard.html');
      setTimeout(() => { location.href = dest; }, 300);
    } catch (err) {
      showError(err.message);
      btn.disabled = false;
    }
  });
}

/* ---------------- 6. Dashboard Controller (dashboard.html) ---------------- */

const TASK_DESTINATIONS = {
  HIFZ_JADID: { url: 'hifz.html',       cls: 'task-green',  keyTitle: 'task_hifz_title',     keySub: 'task_hifz_sub',     title: 'الحفظ الجديد',     sub: 'صفحة جديدة اليوم' },
  TIKRAR_AMS: { url: 'tikrar.html',     cls: 'task-amber',  keyTitle: 'task_tikrar_title',   keySub: 'task_tikrar_sub',   title: 'تكرار حفظ الأمس',   sub: 'تثبيت صفحة الأمس عبر مراحل متدرجة قبل انتقالها للربط' },
  RABT:       { url: 'rabt.html',       cls: 'task-blue',   keyTitle: 'task_rabt_title',     keySub: 'task_rabt_sub',     title: 'الربط',            sub: 'جلسة واحدة حرة لربط الحفظ القريب' },
  MURAJAAH:   { url: 'murajaah.html',   cls: 'task-purple', keyTitle: 'task_murajaah_title', keySub: 'task_murajaah_sub', title: 'المراجعة',         sub: 'مقسمة قبل الصلوات الخمس وبعدها' },
  MISTAKES:   { url: 'flashcards.html', cls: 'task-red',    keyTitle: 'task_mistakes_title', keySub: 'task_mistakes_sub', title: 'المعالجة',         sub: 'تدريب البطاقات الذكية' },
};

function formatAyahRefLabel(ref) {
  if (!ref) return '';
  const parts = String(ref).split(':');
  const surahId = parseInt(parts[0], 10);
  const ayah = parts[1] || '';
  const name = window.I18N ? I18N.getSurahName(surahId) : ('سورة ' + surahId);
  return name + ' ' + ayah;
}

async function initDashboard() {
  const name = localStorage.getItem('hifz_name');
  if (name && document.getElementById('greeting')) {
    document.getElementById('greeting').textContent = (window.I18N ? I18N.t('greeting_prefix') : 'مرحباً، ') + name;
  }

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      try {
        await API.call('auth/logout.php', { method: 'POST' });
      } catch (e) {
        // Even if the request fails (offline), leave the UI.
      }
      localStorage.removeItem('hifz_name');
      clearEntryGateSession();
      location.href = 'index.html';
    });
  }

  initHeaderDropdown();
  initResetModal();
  initPlanModal();
  initAbsenceModal();
  initPrayerModal();
  initRamadanToggle();

  if (window.I18N && !window._dashLangBound) {
    I18N.onChange(() => {
      const n = localStorage.getItem('hifz_name');
      if (n && document.getElementById('greeting')) {
        document.getElementById('greeting').textContent = I18N.t('greeting_prefix') + n;
      }
      const adminLink = document.getElementById('menu-admin-link');
      if (adminLink) adminLink.textContent = I18N.t('admin_menu');
      renderDashboardUI();
    });
    window._dashLangBound = true;
  }

  try {
    await loadSharedData();
    injectAdminMenuLink(sharedState.user);
    renderDashboardUI();
  } catch (err) {
    if (err.status !== 401) {
      const grid = document.getElementById('tasks-grid');
      if (grid) grid.innerHTML = '<p class="hint" style="color:var(--danger)">' + esc(err.message) + '</p>';
      showToast(err.message, true);
    }
  }
}

/** Add the "Admin panel" entry for administrators (dashboard dropdown). */
function injectAdminMenuLink(user) {
  if (!user || (user.role !== 'SUPER_ADMIN' && user.role !== 'ADMIN')) return;
  const dropdown = document.getElementById('header-dropdown-menu');
  if (!dropdown || document.getElementById('menu-admin-link')) return;

  const link = document.createElement('a');
  link.id = 'menu-admin-link';
  link.className = 'header-dropdown-item';
  link.href = 'admin.html';
  link.textContent = window.I18N ? I18N.t('admin_menu') : 'لوحة الإدارة';

  const divider = dropdown.querySelector('.header-dropdown-divider');
  if (divider) dropdown.insertBefore(link, divider);
  else dropdown.appendChild(link);
}

function initHeaderDropdown() {
  const menuBtn = document.getElementById('btn-header-menu');
  const dropdown = document.getElementById('header-dropdown-menu');
  if (!menuBtn || !dropdown) return;

  function isOpen() {
    return !dropdown.classList.contains('hidden');
  }
  function items() {
    return Array.from(dropdown.querySelectorAll('button:not([disabled]), a[href]')).filter((el) => el.getClientRects().length > 0);
  }
  function setOpen(open) {
    dropdown.classList.toggle('hidden', !open);
    menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function close(returnFocus) {
    if (!isOpen()) return;
    setOpen(false);
    if (returnFocus) menuBtn.focus();
  }
  function openAndFocus(which) {
    setOpen(true);
    const list = items();
    if (!list.length) return;
    const target = which === 'last' ? list[list.length - 1] : list[0];
    target.focus();
  }

  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpen(!isOpen());
  });

  menuBtn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      openAndFocus('first');
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      openAndFocus('last');
    } else if (e.key === 'Escape') {
      close(false);
    }
  });

  dropdown.addEventListener('keydown', (e) => {
    const list = items();
    if (!list.length) return;
    const idx = list.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      list[(idx + 1 + list.length) % list.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      list[(idx - 1 + list.length) % list.length].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      list[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      list[list.length - 1].focus();
    }
  });

  document.addEventListener('click', (e) => {
    if (isOpen() && !dropdown.contains(e.target) && e.target !== menuBtn && !menuBtn.contains(e.target)) {
      close(false);
    }
  });

  document.addEventListener('focusin', (e) => {
    if (isOpen() && !dropdown.contains(e.target) && e.target !== menuBtn && !menuBtn.contains(e.target)) {
      close(false);
    }
  });

  dropdown.querySelectorAll('button, a').forEach((item) => {
    item.addEventListener('click', () => close(false));
  });
}

function initResetModal() {
  const resetModal = document.getElementById('reset-modal');
  const openBtn = document.getElementById('btn-open-reset');
  const closeBtn = document.getElementById('reset-modal-close');
  const cancelBtn = document.getElementById('reset-modal-cancel');
  const confirmBtn = document.getElementById('btn-confirm-reset');

  if (!resetModal || !confirmBtn) return;

  function openReset(e) {
    RHDialog.open(resetModal, {
      trigger: (e && e.currentTarget) || openBtn,
      initialFocus: cancelBtn || closeBtn,
      fallbackFocus: () => document.getElementById('btn-header-menu') || openBtn,
    });
  }
  function closeReset() {
    RHDialog.close(resetModal);
  }

  if (openBtn) openBtn.addEventListener('click', openReset);
  if (closeBtn) closeBtn.addEventListener('click', closeReset);
  if (cancelBtn) cancelBtn.addEventListener('click', closeReset);
  resetModal.addEventListener('click', (e) => {
    if (e.target === resetModal) closeReset();
  });

  confirmBtn.addEventListener('click', async () => {
    confirmBtn.disabled = true;
    confirmBtn.textContent = window.I18N ? I18N.t('resetting_in_progress') : 'جاري التصفير…';

    try {
      const body = sharedState.user && sharedState.user.id ? { user_id: sharedState.user.id } : null;
      await API.call('auth/reset.php', { method: 'POST', body, redirectOn401: true });
      closeReset();
      if (window.AudioEngine) AudioEngine.playSuccess();
      showToast(window.I18N ? I18N.t('reset_success_toast') : 'تم تصفير الحساب ومسح جميع السجلات بنجاح 🔄');
      await loadSharedData();
      renderDashboardUI();
    } catch (err) {
      showToast(err.message, true);
    } finally {
      confirmBtn.disabled = false;
      confirmBtn.textContent = window.I18N ? I18N.t('btn_confirm_reset') : 'نعم، صفّر كل شيء وابدأ من جديد';
    }
  });
}

function initPlanModal() {
  const modal = document.getElementById('plan-modal');
  if (!modal) return;

  const openBtns = [
    document.getElementById('btn-open-plan'),
    document.getElementById('btn-quick-plan'),
    document.getElementById('btn-target-stat'),
  ];
  const closeBtn = document.getElementById('plan-modal-close');
  const cancelBtn = document.getElementById('plan-modal-cancel');
  const form = document.getElementById('plan-form');
  const daysInput = document.getElementById('plan-days');
  const pageInput = document.getElementById('plan-current-page');
  const typeSelect = document.getElementById('plan-user-type');
  const dayChips = document.querySelectorAll('#days-chip-grid .day-chip');
  const calcPreview = document.getElementById('plan-calc-preview');

  function updateCalcPreview() {
    if (!calcPreview) return;
    const days = parseInt(daysInput.value, 10) || 6;
    const current = parseInt(pageInput.value, 10) || 0;
    const type = typeSelect.value;
    const base = (sharedState.user && sharedState.user.rabt_base_pages != null) ? Number(sharedState.user.rabt_base_pages) : 10;
    const extra = (sharedState.user && sharedState.user.rabt_extra_pages) ? sharedState.user.rabt_extra_pages : 0;
    const rabtWindow = base + extra;

    let pool = 0;
    if (type === 'COMPLETE') {
      pool = 604;
    } else {
      const rabtStart = Math.max(1, Math.min(current + 1, 604) - (rabtWindow - 1));
      if (rabtStart > 1) {
        pool = rabtStart - 1;
      }
    }

    if (pool <= 0) {
      calcPreview.innerHTML = window.I18N ? I18N.t('plan_calc_inactive') : `📊 <strong>المراجعة غير نشطة حالياً:</strong> ستنطلق المراجعة الدورية تلقائياً بعد تجاوز أول ١٠ صفحات حفظ.`;
    } else {
      const dailyPages = Math.ceil(pool / days);
      const hizb = dailyPages / 10;
      const hizbText = Number.isInteger(hizb) ? hizb : hizb.toFixed(1);
      calcPreview.innerHTML = window.I18N
        ? I18N.t('plan_calc_active', { pool, days, daily: dailyPages, hizb: hizbText })
        : `📊 <strong>الحساب التلقائي:</strong> إجمالي صفحات المراجعة (${pool} صفحة) مقسومة على <strong>${days} أيام</strong> = <strong>${dailyPages} صفحة يومياً</strong> (~${hizbText} أحزاب) لختم المراجعة في اليوم الأخير تماماً.`;
    }
  }

  function openPlanModal(e) {
    if (sharedState.user) {
      const curDays = sharedState.user.murajaah_days || 6;
      daysInput.value = curDays;
      pageInput.value = sharedState.user.current_hifz_page ?? 0;
      typeSelect.value = sharedState.user.user_type || 'NEW';

      dayChips.forEach((btn) => {
        btn.classList.toggle('active', parseInt(btn.dataset.days, 10) === curDays);
      });
      updateCalcPreview();
    }
    RHDialog.open(modal, {
      trigger: (e && e.currentTarget) || openBtns.find(Boolean),
      initialFocus: pageInput || closeBtn,
      fallbackFocus: () => document.getElementById('btn-header-menu') || openBtns.find(Boolean),
    });
  }

  function closePlanModal() {
    RHDialog.close(modal);
  }

  openBtns.forEach((b) => {
    if (b) b.addEventListener('click', openPlanModal);
  });

  if (closeBtn) closeBtn.addEventListener('click', closePlanModal);
  if (cancelBtn) cancelBtn.addEventListener('click', closePlanModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closePlanModal();
  });

  dayChips.forEach((btn) => {
    btn.addEventListener('click', () => {
      dayChips.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      daysInput.value = btn.dataset.days;
      updateCalcPreview();
    });
  });

  if (pageInput) pageInput.addEventListener('input', updateCalcPreview);
  if (typeSelect) typeSelect.addEventListener('change', updateCalcPreview);

  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById('plan-modal-save');
      saveBtn.disabled = true;

      const body = {
        murajaah_days: parseInt(daysInput.value, 10) || 6,
        current_hifz_page: parseInt(pageInput.value, 10) || 0,
        user_type: typeSelect.value,
        recalculate_today: true,
      };

      try {
        const res = await API.call('tasks/update_plan.php', { method: 'POST', body, redirectOn401: true });
        if (res.user) {
          sharedState.user = { ...sharedState.user, ...res.user };
        }
        await loadSharedData();
        renderDashboardUI();
        closePlanModal();
        if (window.AudioEngine) AudioEngine.playSuccess();
        showToast(window.I18N ? I18N.t('plan_updated_toast') : 'تم تحديث خطة المراجعة بنجاح 🎯');
      } catch (err) {
        showToast(err.message, true);
      } finally {
        saveBtn.disabled = false;
      }
    });
  }
}

function initRamadanToggle() {
  const btn = document.getElementById('btn-toggle-ramadan');
  const menuBtn = document.getElementById('btn-menu-ramadan');
  const dropdown = document.getElementById('header-dropdown-menu');

  const handleToggle = async () => {
    if (dropdown) dropdown.classList.add('hidden');
    const currentlyOn = Boolean(sharedState.ramadanMode);
    const nextOn = !currentlyOn;
    const confirmMsg = window.I18N
      ? I18N.t(nextOn ? 'ramadan_confirm_on' : 'ramadan_confirm_off')
      : (nextOn
        ? 'هل تريد تفعيل وضع رمضان؟ ستنتقل صفحات الربط والحفظ الحالي وتكرار الأمس نهائياً إلى المراجعة.'
        : 'هل تريد إيقاف وضع رمضان؟ سيُفتح الحفظ الجديد وتكرار الأمس والربط.');

    const isEn = window.I18N && I18N.lang === 'en';
    const confirmed = await window.RHDialog.confirm({
      title: isEn ? (nextOn ? 'Enable Ramadan Mode?' : 'Turn off Ramadan Mode?') : (nextOn ? 'تفعيل وضع رمضان؟' : 'إيقاف وضع رمضان؟'),
      message: confirmMsg,
      confirmLabel: isEn ? (nextOn ? 'Enable' : 'Turn off') : (nextOn ? 'تفعيل' : 'إيقاف'),
      danger: !nextOn,
      trigger: document.activeElement,
      fallbackFocus: () => document.getElementById('btn-header-menu') || btn || menuBtn,
    });
    if (!confirmed) return;

    if (btn) btn.disabled = true;
    if (menuBtn) menuBtn.disabled = true;

    try {
      await API.call('tasks/toggle_ramadan_mode.php', {
        method: 'POST',
        body: { enabled: nextOn },
        redirectOn401: true,
      });
      await loadSharedData();
      renderDashboardUI();
      showToast(window.I18N
        ? I18N.t(nextOn ? 'ramadan_toggled_on' : 'ramadan_toggled_off')
        : (nextOn ? 'تم تفعيل وضع رمضان 🌙' : 'تم إيقاف وضع رمضان'));
    } catch (err) {
      if (err && err.status !== 401) {
        showToast(err.message || 'تعذر تغيير وضع رمضان', true);
      }
    } finally {
      if (btn) btn.disabled = false;
      if (menuBtn) menuBtn.disabled = false;
    }
  };

  if (btn) btn.addEventListener('click', handleToggle);
  if (menuBtn) menuBtn.addEventListener('click', handleToggle);
}

function initAbsenceModal() {
  const modal = document.getElementById('absence-modal');
  const openBtn = document.getElementById('btn-open-absences');
  const statBtn = document.getElementById('stat-tafreet-item');
  const closeBtn = document.getElementById('absence-modal-close');
  const doneBtn = document.getElementById('absence-modal-done');
  const addForm = document.getElementById('absence-add-form');
  const dateInput = document.getElementById('absence-date-input');
  const quotaDisplay = document.getElementById('absence-quota-display');
  const listContainer = document.getElementById('absence-dates-list');

  if (!modal) return;

  const getAppDateStr = () => {
    if (sharedState.date) return sharedState.date;
    const d = new Date();
    d.setHours(d.getHours() - 6); // 6:00 AM logical day cutoff
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  const todayStr = getAppDateStr();
  if (dateInput) {
    dateInput.min = todayStr;
    dateInput.value = todayStr;
  }

  async function refreshAbsenceList() {
    try {
      const res = await API.call('tasks/manage_absences.php');
      if (res && res.success) {
        sharedState.absence = {
          is_absence_today: Array.isArray(res.absences) && res.absences.includes(sharedState.date || todayStr),
          remaining_quota: res.remaining,
          total_planned: res.total,
          max: res.max,
        };
        if (quotaDisplay) {
          quotaDisplay.textContent = window.I18N
            ? I18N.t('absence_remaining_label') + ` ${res.remaining} من ${res.max} يوماً`
            : `رصيد الغياب المتبقي: ${res.remaining} من ${res.max} يوماً`;
        }
        if (listContainer) {
          if (!res.absences || res.absences.length === 0) {
            listContainer.innerHTML = `<div style="color:var(--muted); font-size:0.85rem;">${window.I18N ? I18N.t('absence_no_dates') : 'لا توجد أيام غياب مجدولة حالياً.'}</div>`;
          } else {
            listContainer.innerHTML = res.absences.map((d) => `
              <div style="display:flex; justify-content:space-between; align-items:center; background:var(--bg); border:1px solid var(--line); padding:0.4rem 0.75rem; border-radius:6px; font-size:0.88rem;">
                <span>📅 <strong>${d}</strong></span>
                <button type="button" class="btn btn-ghost btn-remove-absence" data-date="${d}" style="padding:0.2rem 0.5rem; font-size:0.8rem; color:var(--danger);" title="إلغاء">✕</button>
              </div>
            `).join('');

            listContainer.querySelectorAll('.btn-remove-absence').forEach((btn) => {
              btn.addEventListener('click', async () => {
                const targetDate = btn.getAttribute('data-date');
                const isEn = window.I18N && I18N.lang === 'en';
                const okRemove = await window.RHDialog.confirm({
                  title: isEn ? 'Cancel absence day' : 'إلغاء يوم الغياب',
                  message: isEn
                    ? `Are you sure you want to cancel the absence day (${targetDate})?`
                    : `هل تريد بالتأكيد إلغاء يوم الغياب (${targetDate})؟`,
                  confirmLabel: isEn ? 'Cancel day' : 'إلغاء اليوم',
                  danger: true,
                  trigger: btn,
                });
                if (!okRemove) return;
                try {
                  await API.call('tasks/manage_absences.php', {
                    method: 'POST',
                    body: { action: 'REMOVE', date: targetDate },
                  });
                  await refreshAbsenceList();
                  await loadSharedData();
                  renderDashboardUI();
                } catch (e) {
                  showToast(e.message || 'تعذر إلغاء يوم الغياب', true);
                }
              });
            });
          }
        }
      }
    } catch (e) {
      console.error('Failed to load absences', e);
    }
  }

  function openModal(e) {
    RHDialog.open(modal, {
      trigger: (e && e.currentTarget) || openBtn || statBtn,
      initialFocus: dateInput || closeBtn,
      fallbackFocus: openBtn || statBtn,
    });
    refreshAbsenceList();
  }

  function closeModal() {
    RHDialog.close(modal);
  }

  if (openBtn) openBtn.addEventListener('click', openModal);
  if (statBtn) statBtn.addEventListener('click', openModal);
  if (closeBtn) closeBtn.addEventListener('click', closeModal);
  if (doneBtn) doneBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  if (addForm) {
    addForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const chosenDate = dateInput ? dateInput.value : '';
      if (!chosenDate) return;
      try {
        await API.call('tasks/manage_absences.php', {
          method: 'POST',
          body: { action: 'ADD', date: chosenDate },
        });
        showToast('تمت إضافة يوم الغياب بنجاح');
        await refreshAbsenceList();
        await loadSharedData();
        renderDashboardUI();
      } catch (err) {
        showToast(err.message || 'تعذر إضافة يوم الغياب', true);
      }
    });
  }
}

function initPrayerModal() {
  const modal = document.getElementById('prayer-modal');
  const openBtn = document.getElementById('btn-open-prayer-modal');
  const closeBtn = document.getElementById('prayer-modal-close');
  const lengthBtns = document.querySelectorAll('.prayer-length-btn');
  const loadingEl = document.getElementById('prayer-verses-loading');
  const contentEl = document.getElementById('prayer-verses-content');
  const surahBadge = document.getElementById('prayer-surah-badge');
  const retryBadge = document.getElementById('prayer-retry-badge');
  const textDisplay = document.getElementById('prayer-text-display');
  const btnMastered = document.getElementById('btn-prayer-mastered');
  const btnRetry = document.getElementById('btn-prayer-retry');
  const btnChange = document.getElementById('btn-prayer-change');

  if (!modal || !openBtn) return;

  let currentLength = 'SHORT';
  let currentRecitationId = null;

  const openModal = () => {
    modal.classList.remove('hidden');
    fetchPrayerVerses(false);
  };

  const closeModal = () => {
    modal.classList.add('hidden');
  };

  openBtn.addEventListener('click', openModal);
  if (closeBtn) closeBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  lengthBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      lengthBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentLength = btn.getAttribute('data-len') || 'SHORT';
      fetchPrayerVerses(true);
    });
  });

  async function fetchPrayerVerses(forceNew = false) {
    if (loadingEl) loadingEl.classList.remove('hidden');
    if (contentEl) contentEl.classList.add('hidden');

    try {
      const res = await API.call('prayer/get_verses.php', {
        method: 'POST',
        body: { length: currentLength, force_new: forceNew },
      });

      if (!res || !res.success) {
        throw new Error(res?.error || 'تعذر استحضار الآيات');
      }

      currentRecitationId = res.recitation_id;

      if (surahBadge) {
        surahBadge.textContent = `${res.surah_name_ar} • الآيات ${res.start_ayah} – ${res.end_ayah}`;
      }

      if (retryBadge) {
        if (res.is_retry) {
          retryBadge.classList.remove('hidden');
        } else {
          retryBadge.classList.add('hidden');
        }
      }

      if (textDisplay) {
        const versesHtml = (res.verses || []).map((v) => {
          return `<span class="ayah-text">${v.text}</span> <span class="ayah-end" style="color:var(--accent); font-weight:700; margin:0 0.35rem;">﴿${v.ayah}﴾</span>`;
        }).join(' ');
        textDisplay.innerHTML = versesHtml;
      }

      // Update active length button if server returned existing retry length
      if (res.length_type) {
        currentLength = res.length_type;
        lengthBtns.forEach((b) => {
          if (b.getAttribute('data-len') === res.length_type) {
            b.classList.add('active');
          } else {
            b.classList.remove('active');
          }
        });
      }

      if (loadingEl) loadingEl.classList.add('hidden');
      if (contentEl) contentEl.classList.remove('hidden');
    } catch (err) {
      if (loadingEl) loadingEl.classList.add('hidden');
      if (contentEl) contentEl.classList.remove('hidden');
      if (textDisplay) {
        textDisplay.innerHTML = `<div style="color:var(--danger); text-align:center;">${err.message}</div>`;
      }
    }
  }

  if (btnMastered) {
    btnMastered.addEventListener('click', async () => {
      if (!currentRecitationId) return;
      btnMastered.disabled = true;
      try {
        const res = await API.call('prayer/update_status.php', {
          method: 'POST',
          body: { recitation_id: currentRecitationId, status: 'MASTERED' },
        });
        if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') {
          AudioEngine.playCelebration();
        }
        showToast(res.message || 'تقبل الله صلاتك وطاعتك! أتقنت التلاوة مباركاً 🎉');
        closeModal();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        btnMastered.disabled = false;
      }
    });
  }

  if (btnRetry) {
    btnRetry.addEventListener('click', async () => {
      if (!currentRecitationId) return;
      btnRetry.disabled = true;
      try {
        const res = await API.call('prayer/update_status.php', {
          method: 'POST',
          body: { recitation_id: currentRecitationId, status: 'PENDING_RETRY' },
        });
        showToast(res.message || 'تم حفظ الآيات لمراجعتها في صلاتك القادمة 👍');
        closeModal();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        btnRetry.disabled = false;
      }
    });
  }

  if (btnChange) {
    btnChange.addEventListener('click', () => {
      fetchPrayerVerses(true);
    });
  }
}

/* ---------------- Anti-Procrastination Machine & Prayer Sessions ---------------- */

const PRAYER_SESSIONS = [
  { key: 'fajr', labelKey: 'prayer_fajr', nameAr: 'الفجر', icon: '🌅' },
  { key: 'dhuhr', labelKey: 'prayer_dhuhr', nameAr: 'الظهر', icon: '☀️' },
  { key: 'asr', labelKey: 'prayer_asr', nameAr: 'العصر', icon: '🌤️' },
];

function prayerSessionName(session) {
  if (!session) return '';
  if (window.I18N) return I18N.t(session.labelKey);
  return session.nameAr;
}

function buildPrayerSessions(task, completedList) {
  const start = parseInt(task && task.start_page, 10);
  const end = parseInt(task && task.end_page, 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];

  const totalPages = end - start + 1;
  const base = Math.floor(totalPages / PRAYER_SESSIONS.length);
  const remainder = totalPages % PRAYER_SESSIONS.length;
  const doneSet = new Set((Array.isArray(completedList) ? completedList : []).map((p) => parseInt(p, 10)));
  const attentionSet = new Set((Array.isArray(task && task.attention_pages) ? task.attention_pages : []).map((p) => parseInt(p, 10)));

  let cursor = start;
  return PRAYER_SESSIONS.map((prayer, index) => {
    const size = base + (index < remainder ? 1 : 0);
    const sessionStart = cursor;
    const sessionEnd = size > 0 ? cursor + size - 1 : cursor - 1;
    cursor += size;

    const beforeCount = size > 0 ? Math.ceil(size / 2) : 0;
    const afterCount = size - beforeCount;
    const beforeStart = size > 0 ? sessionStart : null;
    const beforeEnd = beforeCount > 0 ? sessionStart + beforeCount - 1 : null;
    const afterStart = afterCount > 0 ? beforeEnd + 1 : null;
    const afterEnd = afterCount > 0 ? sessionEnd : null;

    let completed = 0;
    let activeTotal = 0;
    let attentionCount = 0;
    let beforeCompleted = 0;
    let afterCompleted = 0;
    let firstUncompleted = null;

    for (let p = sessionStart; p <= sessionEnd; p++) {
      if (attentionSet.has(p)) {
        attentionCount++;
        continue;
      }
      activeTotal++;
      const isDone = doneSet.has(p);
      if (isDone) {
        completed++;
        if (beforeEnd !== null && p <= beforeEnd) {
          beforeCompleted++;
        } else {
          afterCompleted++;
        }
      } else if (firstUncompleted === null) {
        firstUncompleted = p;
      }
    }

    const isEmpty = size === 0;
    return {
      ...prayer,
      start: sessionStart,
      end: sessionEnd,
      total: activeTotal,
      rawTotal: size,
      attentionCount,
      completed,
      beforeCount,
      afterCount,
      beforeStart,
      beforeEnd,
      afterStart,
      afterEnd,
      beforeCompleted,
      afterCompleted,
      done: !isEmpty && (activeTotal === 0 || completed >= activeTotal),
      isEmpty,
      percent: isEmpty ? 0 : (activeTotal === 0 ? 100 : Math.round((completed / activeTotal) * 100)),
      firstUncompleted: firstUncompleted !== null ? firstUncompleted : (isEmpty ? null : sessionStart),
    };
  });
}

function prayerSessionRangeLabel(session) {
  if (!session || session.isEmpty) return '—';
  if (session.total === 1) {
    return window.I18N
      ? I18N.t('prayer_session_flexible_one', { page: session.start })
      : `ص ${session.start} (قبل أو بعد)`;
  }
  if (session.afterCount === 0) {
    return window.I18N
      ? I18N.t('prayer_session_range', { start: session.start, end: session.end })
      : `ص ${session.start}–${session.end}`;
  }
  const beforeRange = session.beforeStart === session.beforeEnd
    ? `${session.beforeStart}`
    : `${session.beforeStart}–${session.beforeEnd}`;
  const afterRange = session.afterStart === session.afterEnd
    ? `${session.afterStart}`
    : `${session.afterStart}–${session.afterEnd}`;

  if (window.I18N && window.I18N.lang === 'en') {
    return `Before: p.${beforeRange} · After: p.${afterRange}`;
  }
  return `قبل: ص ${beforeRange} · بعد: ص ${afterRange}`;
}

const AntiProcrastination = {
  getLocalIsoString(now = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const year = now.getFullYear();
    const month = pad(now.getMonth() + 1);
    const day = pad(now.getDate());
    const hours = pad(now.getHours());
    const mins = pad(now.getMinutes());
    const secs = pad(now.getSeconds());
    const tzOffset = -now.getTimezoneOffset();
    const sign = tzOffset >= 0 ? '+' : '-';
    const absOff = Math.abs(tzOffset);
    const offH = pad(Math.floor(absOff / 60));
    const offM = pad(absOff % 60);
    return `${year}-${month}-${day}T${hours}:${mins}:${secs}${sign}${offH}:${offM}`;
  },

  getMinutesSince6am(now = new Date()) {
    const h = now.getHours();
    const m = now.getMinutes();
    return (h >= 6) ? ((h - 6) * 60 + m) : ((h + 18) * 60 + m);
  },

  getSlotInfo(slotKey) {
    const isEn = window.I18N && window.I18N.lang === 'en';
    switch (slotKey) {
      case 'fajr':
        return {
          key: 'fajr',
          targetMins: 180,
          lockMins: 210,
          targetLabel: isEn ? '9:00 AM' : '9:00 ص',
          lockLabel: isEn ? '9:30 AM' : '9:30 ص',
          name: isEn ? 'Fajr' : 'الفجر',
          icon: '🌅',
        };
      case 'dhuhr':
        return {
          key: 'dhuhr',
          targetMins: 690,
          lockMins: 720,
          targetLabel: isEn ? '5:30 PM' : '5:30 م',
          lockLabel: isEn ? '6:00 PM' : '6:00 م',
          name: isEn ? 'Dhuhr' : 'الظهر',
          icon: '☀️',
        };
      case 'asr':
        return {
          key: 'asr',
          targetMins: 690,
          lockMins: 720,
          targetLabel: isEn ? '5:30 PM' : '5:30 م',
          lockLabel: isEn ? '6:00 PM' : '6:00 م',
          name: isEn ? 'Asr' : 'العصر',
          icon: '🌤️',
        };
      case 'RABT':
        // Rabt day starts at 6:00 AM (0m): deadline 11:30 AM (330m), grace ends 12:00 PM (360m).
        return {
          key: 'RABT',
          targetMins: 330,
          lockMins: 360,
          targetLabel: isEn ? '11:30 AM' : '11:30 ص',
          lockLabel: isEn ? '12:00 PM' : '12:00 م',
          name: isEn ? 'Rabt Task' : 'مهمة الربط',
          icon: '🔗',
        };
      case 'RAMADAN_MURAJAAH':
        // Ramadan Mode Muraja'ah: ends strictly at 4:00 PM (600m since 6:00 AM), no grace period.
        return {
          key: 'RAMADAN_MURAJAAH',
          targetMins: 600,
          lockMins: 600,
          targetLabel: isEn ? '4:00 PM' : '4:00 م',
          lockLabel: isEn ? '4:00 PM' : '4:00 م',
          name: isEn ? "Ramadan Muraja'ah" : 'مراجعة رمضان',
          icon: '🌙',
        };
      default:
        return null;
    }
  },

  getLockState(slotKey) {
    const info = this.getSlotInfo(slotKey);
    if (!info) return { isLocked: false, isGrace: false, minsRemaining: null };
    const cur = this.getMinutesSince6am();
    const isLocked = cur >= info.lockMins;
    const isGrace = !isLocked && cur >= info.targetMins;
    const minsRemaining = isLocked ? 0 : (isGrace ? (info.lockMins - cur) : (info.targetMins - cur));
    return {
      key: info.key,
      isLocked,
      isGrace,
      minsRemaining,
      targetLabel: info.targetLabel,
      lockLabel: info.lockLabel,
      name: info.name,
      icon: info.icon,
    };
  },

  formatCountdown(mins) {
    if (mins <= 0) return '0 د';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const isEn = window.I18N && window.I18N.lang === 'en';
    if (h > 0) {
      return isEn ? `${h}h ${m}m` : `${h} س و ${m} د`;
    }
    return isEn ? `${m}m` : `${m} دقيقة`;
  },

  checkPageLock(taskType, page, task) {
    if (taskType === 'RABT') {
      return this.getLockState('RABT');
    }
    if (taskType === 'MURAJAAH' && task) {
      if (sharedState && sharedState.ramadanMode) {
        return this.getLockState('RAMADAN_MURAJAAH');
      }
      const sessions = buildPrayerSessions(task, task.completed_pages || []);
      const activeSession = sessions.find((s) => !s.isEmpty && page >= s.start && page <= s.end);
      if (activeSession) {
        return this.getLockState(activeSession.key);
      }
    }
    return { isLocked: false, isGrace: false, minsRemaining: null };
  },

  renderApmLiveWidget() {
    const container = document.getElementById('apm-live-widget');
    if (!container) return;

    const isEn = window.I18N && window.I18N.lang === 'en';
    const now = new Date();
    const timeStr = now.toLocaleTimeString(isEn ? 'en-US' : 'ar-SA', { hour: '2-digit', minute: '2-digit' });

    const slots = (sharedState && sharedState.ramadanMode)
      ? [
          { key: 'RAMADAN_MURAJAAH', title: isEn ? "Ramadan Muraja'ah (Ends 4:00 PM)" : 'مراجعة رمضان (تنتهي 4:00 م)', icon: '🌙', state: this.getLockState('RAMADAN_MURAJAAH') },
        ]
      : [
          { key: 'fajr', title: isEn ? 'Fajr' : 'الفجر', icon: '🌅', state: this.getLockState('fajr') },
          { key: 'RABT', title: isEn ? 'Rabt' : 'الربط', icon: '🔗', state: this.getLockState('RABT') },
          { key: 'dhuhr', title: isEn ? 'Dhuhr' : 'الظهر', icon: '☀️', state: this.getLockState('dhuhr') },
          { key: 'asr', title: isEn ? 'Asr' : 'العصر', icon: '🌤️', state: this.getLockState('asr') },
        ];

    let activeAssigned = false;
    const slotsHtml = slots.map((s) => {
      const st = s.state;
      let statusText = '';
      let stateClass = '';
      if (st.isLocked) {
        stateClass = 'is-locked';
        statusText = isEn ? '🔒 Closed' : '🔒 انتهى';
      } else if (st.isGrace) {
        stateClass = 'is-grace is-current';
        activeAssigned = true;
        statusText = isEn ? `⚠️ ${st.minsRemaining}m left` : `⚠️ سماح ${st.minsRemaining}د`;
      } else {
        const isFirstOpen = !activeAssigned;
        if (isFirstOpen) {
          activeAssigned = true;
          stateClass = 'is-upcoming is-current';
        } else {
          stateClass = 'is-upcoming';
        }
        const cd = this.formatCountdown(st.minsRemaining);
        statusText = isFirstOpen
          ? (isEn ? `⏰ ${cd}` : `⏰ متبقي ${cd}`)
          : `⏰ ${st.targetLabel}`;
      }

      return `
        <div class="apm-slot-pill ${stateClass}" data-slot="${s.key}" title="${esc(s.title + ' • ' + st.targetLabel + ' (' + st.lockLabel + ')')}">
          <div class="apm-slot-top">
            <span class="apm-slot-name">${s.icon} ${esc(s.title)}</span>
          </div>
          <span class="apm-slot-status ${st.isLocked ? 'apm-status-locked' : (st.isGrace ? 'apm-status-grace' : 'apm-status-upcoming')}">${esc(statusText)}</span>
        </div>`;
    }).join('');

    container.innerHTML = `
      <div class="apm-widget-header">
        <div class="apm-widget-title-group">
          <span class="apm-pulse-dot" aria-hidden="true"></span>
          <h2 class="apm-widget-title">
            <span>⚡</span>
            <span>${esc(isEn ? 'Anti-Procrastination Deadlines' : 'آلة محاربة التسويف')}</span>
          </h2>
        </div>
        <div class="apm-live-clock-badge">
          <span>🕒</span>
          <span>${esc(timeStr)}</span>
        </div>
      </div>
      <div class="apm-slots-strip" id="apm-slots-strip" role="group" tabindex="0" aria-label="${esc(isEn ? 'Deadline slots by prayer' : 'مواعيد المهام حسب الصلاة')}">
        ${slotsHtml}
      </div>
    `;

    // Scroll active/grace slot gently into view on mobile strip
    const activePill = container.querySelector('.apm-slot-pill.is-current');
    if (activePill && typeof activePill.scrollIntoView === 'function') {
      try {
        activePill.scrollIntoView({ block: 'nearest', inline: 'center' });
      } catch (e) {}
    }
  },

  startTicker() {
    if (this._tickerStarted) return;
    this._tickerStarted = true;
    setInterval(() => {
      if (document.getElementById('apm-live-widget')) {
        this.renderApmLiveWidget();
      }
    }, 30000);
  }
};

function renderDashboardUI() {
  const user = sharedState.user;
  if (!user) return;

  // Live Anti-Procrastination Machine Widget
  if (typeof AntiProcrastination !== 'undefined') {
    AntiProcrastination.renderApmLiveWidget();
    AntiProcrastination.startTicker();
  }

  // Render Stats Banner
  const currentVal = document.getElementById('stat-current-hifz');
  if (currentVal) currentVal.textContent = user.current_hifz_page + ' ' + (window.I18N ? I18N.t('page_unit') : 'صفحة');

  const targetVal = document.getElementById('stat-target');
  if (targetVal) {
    const days = user.murajaah_days || 6;
    const isEn = window.I18N && window.I18N.lang === 'en';
    targetVal.textContent = isEn
      ? `${days}d • ${user.daily_murajaah_target_pages}p/d`
      : `كل ${days} أيام • ${user.daily_murajaah_target_pages} ص`;
  }

  // Render Cycle progression
  const cycleData = sharedState.cycle;
  if (cycleData) {
    const cycleText = document.getElementById('cycle-day-text');
    if (cycleText) {
      cycleText.textContent = window.I18N
        ? I18N.t('cycle_day_indicator', { current: cycleData.current_day, total: cycleData.total_days })
        : `اليوم ${cycleData.current_day} من ${cycleData.total_days}`;
    }
    const cycleHint = document.getElementById('cycle-target-hint');
    if (cycleHint && cycleData.projected_end_date) {
      cycleHint.innerHTML = (window.I18N
        ? I18N.t('cycle_projected_end', { date: cycleData.projected_end_date })
        : `موعد الختم المتوقع: <strong>${cycleData.projected_end_date}</strong>`);
    }
  }

  // Render Tafreet count & Clean Recovery Streak
  const tafreetVal = document.getElementById('stat-tafreet');
  const tafreetSub = document.getElementById('stat-tafreet-sub');
  const tafreetData = sharedState.tafreet || {};
  const tafreetCount = Number(tafreetData.count ?? user.tafreet_count ?? 0);
  const cleanStreak = Number(tafreetData.clean_streak ?? user.clean_streak_days ?? 0);
  const cleanStreakTarget = Number(tafreetData.clean_streak_target) || 7;
  const cleanStreakShown = Math.min(cleanStreak, cleanStreakTarget);
  const cleanStreakPct = Math.min(100, Math.max(0, Math.round((cleanStreakShown / cleanStreakTarget) * 100)));
  const totalRedeemed = Number(tafreetData.total_redeemed ?? user.total_tafreet_redeemed ?? 0);

  if (tafreetVal) {
    tafreetVal.textContent = `${tafreetCount} / 25`;
  }
  if (tafreetSub) {
    if (tafreetCount > 0) {
      tafreetSub.textContent = `⚔️ محو التفريط: ${cleanStreakShown} / ${cleanStreakTarget} أيام`;
    } else {
      tafreetSub.textContent = `🛡️ درع الالتزام: ${cleanStreakShown} / ${cleanStreakTarget} أيام`;
    }
  }

  // Update Tafreet Recovery Box in Absence/Tafreet modal
  const recoveryBadge = document.getElementById('recovery-streak-badge');
  const recoveryFill = document.getElementById('recovery-progress-fill');
  const recoveryRem = document.getElementById('recovery-remaining-text');
  const recoveryRed = document.getElementById('recovery-redeemed-text');
  if (recoveryBadge) {
    recoveryBadge.textContent = `${cleanStreakShown} / ${cleanStreakTarget} أيام`;
  }
  if (recoveryFill) {
    recoveryFill.style.width = `${cleanStreakPct}%`;
  }
  if (recoveryRem) {
    const rem = Math.max(0, cleanStreakTarget - cleanStreakShown);
    recoveryRem.textContent = rem > 0
      ? `المتبقي لمحو يوم تفريط: ${rem} أيام متتالية`
      : 'اكتملت السلسلة! يتم محو يوم تفريط الآن.';
  }
  if (recoveryRed) {
    recoveryRed.textContent = `أيام تفريط ممحوة: ${totalRedeemed}`;
  }

  // Celebration if strike was just redeemed in this session
  if (tafreetData.just_redeemed && !sessionStorage.getItem('redeemed_toast_shown')) {
    sessionStorage.setItem('redeemed_toast_shown', '1');
    if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') {
      AudioEngine.playCelebration();
    }
    showToast(`🎉 مبارك! أتممتَ ${cleanStreakTarget} أيام متتالية دون تفريط، وتم محو يوم تفريط قديم من رصيدك بنجاح! استمر في إحسانك 🌟`);
  }

  // Render Tafreet Warning Banners
  const alertContainer = document.getElementById('tafreet-alert-container');
  if (alertContainer) {
    const warnLevel = tafreetData.warning_level || (tafreetCount >= 24 ? 'FINAL_24' : (tafreetCount >= 20 ? 'URGENT_20' : (tafreetCount >= 10 ? 'WARNING_10' : 'NONE')));
    
    // Recovery progress snippet to include inside alert banners
    const recoverySnippet = tafreetCount > 0 ? `
      <div style="margin-top:0.6rem; padding:0.5rem 0.75rem; background:rgba(255,255,255,0.7); border-radius:8px; border:1px solid rgba(0,0,0,0.06);">
        <div style="display:flex; justify-content:space-between; font-size:0.82rem; font-weight:600; margin-bottom:0.25rem;">
          <span>⚔️ محو التفريط بالالتزام (سلسلة ${cleanStreakTarget} أيام):</span>
          <span style="color:#047857; font-weight:700;">${cleanStreakShown} / ${cleanStreakTarget} أيام متتالية</span>
        </div>
        <div style="background:rgba(0,0,0,0.08); border-radius:4px; height:6px; overflow:hidden;">
          <div style="background:#10b981; width:${cleanStreakPct}%; height:100%;"></div>
        </div>
        <div style="font-size:0.75rem; color:#6b7280; margin-top:0.25rem;">
          أنجز ${cleanStreakTarget} أيام متتالية دون تفريط لمحو يوم تفريط مسجل وتخفيض رصيدك!
        </div>
      </div>
    ` : '';

    if (warnLevel === 'FINAL_24') {
      alertContainer.className = 'alert alert-danger';
      alertContainer.style.display = 'block';
      alertContainer.style.background = '#fff1f2';
      alertContainer.style.border = '1px solid #fecdd3';
      alertContainer.style.color = '#be123c';
      alertContainer.style.padding = '0.85rem 1rem';
      alertContainer.style.borderRadius = '10px';
      alertContainer.innerHTML = (window.I18N
        ? I18N.t('tafreet_warn_24')
        : '⛔ <strong>تحذير أخير وحاسم:</strong> لديك <strong>٢٤</strong> يوم تفريط! تبقّى يوم واحد فقط قبل حذف الحساب نهائياً.') + recoverySnippet;
    } else if (warnLevel === 'URGENT_20') {
      alertContainer.className = 'alert alert-danger';
      alertContainer.style.display = 'block';
      alertContainer.style.background = '#fff1f2';
      alertContainer.style.border = '1px solid #fecdd3';
      alertContainer.style.color = '#be123c';
      alertContainer.style.padding = '0.85rem 1rem';
      alertContainer.style.borderRadius = '10px';
      alertContainer.innerHTML = (window.I18N
        ? I18N.t('tafreet_warn_20', { count: tafreetCount })
        : `🚨 <strong>تحذير عاجل:</strong> بلغت <strong>${tafreetCount}</strong> أيام تفريط! التزم بإتمام وردك اليومي لتفادي إلغاء وحذف حسابك.`) + recoverySnippet;
    } else if (warnLevel === 'WARNING_10') {
      alertContainer.className = 'alert alert-warning';
      alertContainer.style.display = 'block';
      alertContainer.style.background = '#fffbeb';
      alertContainer.style.border = '1px solid #fde68a';
      alertContainer.style.color = '#b45309';
      alertContainer.style.padding = '0.85rem 1rem';
      alertContainer.style.borderRadius = '10px';
      alertContainer.innerHTML = (window.I18N
        ? I18N.t('tafreet_warn_10', { count: tafreetCount })
        : `⚠️ <strong>تنبيه تفريط:</strong> تم تسجيل <strong>${tafreetCount}</strong> أيام تفريط من أصل ٢٥ يوماً قبل الحذف النهائي للحساب.`) + recoverySnippet;
    } else {
      alertContainer.className = 'hidden';
      alertContainer.style.display = 'none';
      alertContainer.innerHTML = '';
    }
  }

  // Render Absence Active Banner
  const absenceBanner = document.getElementById('absence-active-banner');
  const absenceData = sharedState.absence || {};
  if (absenceBanner) {
    if (absenceData.is_absence_today) {
      absenceBanner.className = 'alert alert-info';
      absenceBanner.style.display = 'block';
      absenceBanner.style.background = '#f0fdfa';
      absenceBanner.style.border = '1px solid #ccfbf1';
      absenceBanner.style.color = '#0f766e';
      absenceBanner.style.padding = '0.85rem 1rem';
      absenceBanner.style.borderRadius = '10px';
      absenceBanner.innerHTML = window.I18N
        ? I18N.t('absence_badge_active')
        : '🌴 أنت في يوم غياب مخطط: الحفظ الجديد وتكرار الأمس متوقفان، والربط والمراجعة مستمران.';
    } else {
      absenceBanner.className = 'hidden';
      absenceBanner.style.display = 'none';
      absenceBanner.innerHTML = '';
    }
  }

  // Render Ramadan Mode Banner & Toggle State
  const ramadanOn = Boolean(sharedState.ramadanMode);
  const ramadanBanner = document.getElementById('ramadan-active-banner');
  if (ramadanBanner) {
    if (ramadanOn) {
      ramadanBanner.className = 'ramadan-banner';
      ramadanBanner.style.display = 'block';
      ramadanBanner.innerHTML = window.I18N
        ? I18N.t('ramadan_banner_active')
        : '🌙 <strong>وضع رمضان مفعّل:</strong> المراجعة والعناية الخاصة ومعاني الكلمات وتلاوة الصلاة والبطاقات ونظام التفريط (+ الغياب المخطط) نشطة. الحفظ الجديد وتكرار الأمس والربط مقفلة.';
    } else {
      ramadanBanner.className = 'hidden';
      ramadanBanner.style.display = 'none';
      ramadanBanner.innerHTML = '';
    }
  }

  const ramadanBtn = document.getElementById('btn-toggle-ramadan');
  if (ramadanBtn) {
    ramadanBtn.classList.toggle('is-active', ramadanOn);
    ramadanBtn.textContent = window.I18N
      ? I18N.t(ramadanOn ? 'ramadan_btn_off' : 'ramadan_btn_on')
      : (ramadanOn ? '🌙 وضع رمضان: مفعّل (إيقاف)' : '🌙 تفعيل وضع رمضان');
  }
  const menuRamadanLbl = document.getElementById('menu-ramadan-label');
  if (menuRamadanLbl) {
    menuRamadanLbl.textContent = window.I18N
      ? I18N.t(ramadanOn ? 'ramadan_btn_off' : 'ramadan_btn_on')
      : (ramadanOn ? '🌙 وضع رمضان: مفعّل (إيقاف)' : '🌙 تفعيل وضع رمضان');
  }
  const heroPrimaryCta = document.getElementById('hero-primary-cta');
  if (heroPrimaryCta) {
    if (ramadanOn) {
      heroPrimaryCta.setAttribute('href', 'murajaah.html');
      heroPrimaryCta.textContent = window.I18N
        ? I18N.t('ramadan_cta_murajaah')
        : 'ابدأ بالمراجعة اليومية ←';
    } else {
      heroPrimaryCta.setAttribute('href', 'hifz.html');
      heroPrimaryCta.textContent = window.I18N
        ? I18N.t('btn_start_hifz')
        : 'ابدأ بالحفظ الجديد ←';
    }
  }

  const activeMistakesCount = sharedState.history.filter((m) => m.status === 'ACTIVE').length;
  const dashAnalytics = sharedState.analytics || {};
  const practiceSummary = dashAnalytics.practice_summary || {};
  const dueCount = Number.isFinite(Number(practiceSummary.remaining_reps))
    ? Number(practiceSummary.remaining_reps)
    : ((dashAnalytics.due_summary && dashAnalytics.due_summary.due_now) || 0);
  const reviewStreak = dashAnalytics.streak || 0;
  const mistakesVal = document.getElementById('stat-active-mistakes');
  if (mistakesVal) {
    const isEn = window.I18N && window.I18N.lang === 'en';
    if (activeMistakesCount === 0) {
      mistakesVal.textContent = isEn ? '0 Active ✓' : '0 نشطة ✓';
    } else {
      mistakesVal.textContent = isEn
        ? `${dueCount} due (${activeMistakesCount})`
        : `${dueCount} تكرار (${activeMistakesCount})`;
    }
  }

  // Update Unified Hero Command Progress Ring
  const heroRing = document.getElementById('dash-hero-ring');
  const heroPct = document.getElementById('dash-hero-pct');
  const heroFrac = document.getElementById('dash-hero-frac');
  const saDaily = sharedState.specialAttentionDaily || null;
  const attentionCount = sharedState.specialAttentionCount || 0;
  const saCompletedToday = saDaily ? (Number(saDaily.completed_today) || 0) : 0;
  const saActiveDaily = Boolean((saDaily && saDaily.is_active) || attentionCount > 0 || saCompletedToday > 0);
  const saDoneToday = saDaily ? Boolean(saDaily.is_completed) : attentionCount === 0;

  if (heroRing && heroPct) {
    // Only the 5 daily eligible categories count toward the hero ring;
    // PAGE_TAMKIN (تثبيت الصفحة) and MISTAKES remain visible cards but are excluded here.
    const eligibleTaskTypes = ['HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH'];
    const activeTasksList = (sharedState.tasks || []).filter((t) =>
      eligibleTaskTypes.includes(t.task_type)
    );
    if (saActiveDaily) {
      activeTasksList.push({
        task_type: 'SPECIAL_ATTENTION',
        is_completed: saDoneToday,
      });
    }
    const totalTasks = activeTasksList.length;
    const doneCount = activeTasksList.filter((t) => Boolean(t.is_completed)).length;
    const overallPct = totalTasks > 0 ? Math.round((doneCount / totalTasks) * 100) : 100;
    const circumference = 219.91;
    const offset = circumference - (circumference * Math.min(100, Math.max(0, overallPct)) / 100);
    heroRing.style.strokeDashoffset = String(offset.toFixed(2));
    heroPct.textContent = `${overallPct}%`;
    if (heroFrac && totalTasks > 0) {
      const isEnHero = window.I18N && window.I18N.lang === 'en';
      heroFrac.textContent = isEnHero
        ? `${doneCount}/${totalTasks} tasks`
        : `${doneCount} / ${totalTasks} مهام`;
    }
  }

  const dateEl = document.getElementById('tasks-date');
  if (dateEl) dateEl.textContent = sharedState.date;

  // Render the dynamic task cards (Hifz, Tikrar, Rabt, Murajaah, Mistakes)
  const grid = document.getElementById('tasks-grid');
  if (!grid) return;

  const isEn = window.I18N && window.I18N.lang === 'en';
  const order = ['HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH', 'MISTAKES'];
  const cardsHtml = order.map((type) => {
    const meta = TASK_DESTINATIONS[type];
    const task = sharedState.tasks.find((t) => t.task_type === type);
    const isDisabled = !task && type !== 'MISTAKES';
    const category = type === 'MISTAKES' ? 'care' : 'daily';

    const cardTitle = window.I18N ? I18N.t(meta.keyTitle) : meta.title;
    const cardSub = window.I18N ? I18N.t(meta.keySub) : meta.sub;
    const arrowText = window.I18N ? I18N.t('task_open_arrow') : 'فتح صفحة التلاوة المستقلة ←';

    let rangeHtml = '';
    let statusPill = '';
    let progressHtml = '';
    let carriedFlag = '';

    const isRamadanLocked = Boolean(sharedState.ramadanMode) && (type === 'HIFZ_JADID' || type === 'TIKRAR_AMS' || type === 'RABT');
    if (isRamadanLocked) {
      rangeHtml = window.I18N ? I18N.t('ramadan_locked_badge') : '🔒 مقفل (وضع رمضان)';
      statusPill = `<span class="task-status">${isEn ? 'Locked' : 'مقفل'}</span>`;
      carriedFlag = `<span class="task-flag" style="background:var(--task-amber-bg); color:var(--task-amber); border-color:var(--task-amber-border);">🔒</span>`;
      progressHtml = '';
    } else if (type === 'MISTAKES') {
      const count = activeMistakesCount;
      rangeHtml = count > 0
        ? (dueCount > 0
            ? (isEn ? `${dueCount} due reps` : `${dueCount} تكرار متبقٍ`)
            : (isEn ? `${count} active` : `${count} نشطة`))
        : (isEn ? 'All clear ✓' : 'لا توجد أخطاء ✓');

      if (reviewStreak > 0) {
        carriedFlag = `<span class="task-flag">🔥 ${reviewStreak}${isEn ? 'd' : 'ي'}</span>`;
      }

      statusPill = count > 0
        ? `<span class="task-status" style="color:var(--danger); background:var(--danger-soft)">${isEn ? 'Practice' : 'للتدريب'}</span>`
        : `<span class="task-status done">${isEn ? 'Done' : 'مكتمل'}</span>`;

      const totalReps = Math.max(1, count * 15);
      const donePct = count > 0
        ? Math.max(0, Math.min(100, Math.round((1 - dueCount / totalReps) * 100)))
        : 100;
      progressHtml = `
        <div class="progress-wrap">
          <div class="progress-header"><span>${isEn ? 'Decks' : 'البطاقات'}</span><span>${count} ${isEn ? 'active' : 'نشطة'}</span></div>
          <div class="progress-bar"><div class="progress-fill fill-blue" style="width:${donePct}%"></div></div>
        </div>`;
    } else if (task) {
      if (task.start_page === task.end_page) {
        rangeHtml = window.I18N ? I18N.t('single_page_format', { page: task.start_page }) : ('صفحة ' + task.start_page);
      } else {
        rangeHtml = isEn ? `p. ${task.start_page}–${task.end_page}` : `ص ${task.start_page}–${task.end_page}`;
      }

      const total = task.total_pages || 1;
      const count = task.completed_count || (task.is_completed ? total : 0);
      const percent = task.progress_percent || (task.is_completed ? 100 : 0);

      if (type === 'TIKRAR_AMS') {
        const isDone = Boolean(task.is_completed);
        const pct = isDone ? 100 : (task.progress_percent || 0);
        statusPill = isDone
          ? `<span class="task-status done">✓ ${isEn ? 'Done' : 'مكتمل'}</span>`
          : `<span class="task-status">${isEn ? `${pct}%` : `${pct}%`}</span>`;

        progressHtml = `
          <div class="progress-wrap">
            <div class="progress-header">
              <span>${isEn ? 'Drills' : 'التثبيت'}</span>
              <span>${isDone ? '100%' : `${pct}%`}</span>
            </div>
            <div class="progress-bar"><div class="progress-fill fill-amber" style="width:${pct}%"></div></div>
          </div>`;
      } else {
        const attnPages = Array.isArray(task.attention_pages) ? task.attention_pages : [];
        const attnBadge = attnPages.length > 0
          ? `<span class="task-flag" style="background:#fff7ed; color:#c2410c; border-color:#fdba74;">📌 ${attnPages.length}</span>`
          : '';
        statusPill = (task.is_completed
          ? `<span class="task-status done">✓ ${isEn ? 'Done' : 'مكتمل'}</span>`
          : `<span class="task-status">${count}/${total}</span>`) + attnBadge;

        const fillClass = type === 'HIFZ_JADID' ? 'fill-green' : (type === 'RABT' ? 'fill-blue' : 'fill-purple');
        progressHtml = `
          <div class="progress-wrap">
            <div class="progress-header">
              <span>${isEn ? 'Progress' : 'الإنجاز'}</span>
              <span><strong>${count}</strong>/${total} (${percent}%)</span>
            </div>
            <div class="progress-bar"><div class="progress-fill ${fillClass}" style="width:${percent}%"></div></div>
          </div>`;
      }

      if (sharedState.absence && sharedState.absence.is_absence_today && (type === 'HIFZ_JADID' || type === 'TIKRAR_AMS')) {
        carriedFlag = `<span class="task-flag" style="background:var(--task-blue-bg); color:var(--task-blue); border-color:var(--task-blue-border);">${isEn ? 'Paused' : 'غياب'}</span>`;
      } else if (type === 'RABT') {
        const rabtLock = AntiProcrastination.getLockState('RABT');
        if (task && task.is_completed) {
          carriedFlag = `<span class="task-flag" style="background:var(--task-green-bg); color:var(--task-green); border-color:var(--task-green-border);">✓</span>`;
        } else if (rabtLock.isLocked) {
          carriedFlag = `<span class="task-flag" style="background:var(--task-red-bg); color:var(--task-red); border-color:var(--task-red-border);">🔒 ${esc(rabtLock.lockLabel)}</span>`;
        } else if (rabtLock.isGrace) {
          carriedFlag = `<span class="task-flag" style="background:var(--task-amber-bg); color:var(--task-amber); border-color:var(--task-amber-border);">⚠️ ${rabtLock.minsRemaining}${isEn ? 'm' : 'د'}</span>`;
        } else {
          const cd = AntiProcrastination.formatCountdown(rabtLock.minsRemaining);
          carriedFlag = `<span class="task-flag" style="background:var(--accent-soft); color:var(--accent); border-color:var(--accent-soft-border);">⏰ ${cd}</span>`;
        }
      } else if (type === 'MURAJAAH') {
        if (task && task.is_completed) {
          carriedFlag = `<span class="task-flag" style="background:var(--task-green-bg); color:var(--task-green); border-color:var(--task-green-border);">✓</span>`;
        } else {
          let activeSlotBadge = '';
          for (const slotKey of ['fajr', 'dhuhr', 'asr']) {
            const lock = AntiProcrastination.getLockState(slotKey);
            if (!lock.isLocked) {
              const cd = AntiProcrastination.formatCountdown(lock.minsRemaining);
              activeSlotBadge = lock.isGrace
                ? `<span class="task-flag" style="background:var(--task-amber-bg); color:var(--task-amber); border-color:var(--task-amber-border);">⚠️ ${lock.name}: ${lock.minsRemaining}${isEn ? 'm' : 'د'}</span>`
                : `<span class="task-flag" style="background:var(--task-purple-bg); color:var(--task-purple); border-color:var(--task-purple-border);">⏰ ${lock.name}</span>`;
              break;
            }
          }
          if (!activeSlotBadge) {
            carriedFlag = `<span class="task-flag" style="background:var(--task-red-bg); color:var(--task-red); border-color:var(--task-red-border);">🔒 ${isEn ? 'Closed' : 'مقفلة'}</span>`;
          } else {
            carriedFlag = activeSlotBadge;
          }
        }
      } else if (type === 'HIFZ_JADID' || type === 'TIKRAR_AMS') {
        if (task && task.is_completed) {
          carriedFlag = `<span class="task-flag" style="background:var(--task-green-bg); color:var(--task-green); border-color:var(--task-green-border);">✓</span>`;
        } else {
          carriedFlag = `<span class="task-flag" style="background:var(--task-green-bg); color:var(--task-green); border-color:var(--task-green-border);">🟢 ${isEn ? '6 AM' : 'حتى ٦ص'}</span>`;
        }
      }
    } else {
      rangeHtml = isEn ? 'Inactive' : 'غير مفعّل';
      statusPill = `<span class="task-status">${isEn ? 'Off' : 'متوقف'}</span>`;
    }

    return `
      <a href="${meta.url}" data-category="${category}" class="task-card is-bento ${meta.cls} ${task && task.is_completed && !task.is_continuous && !isRamadanLocked ? 'is-completed' : ''} ${isDisabled && !isRamadanLocked ? 'is-disabled' : ''} ${isRamadanLocked ? 'is-ramadan-locked' : ''}">
        <div class="task-top">
          <div class="task-title-wrap">
            <span class="task-dot"></span>
            <h2>${cardTitle}</h2>
          </div>
          ${carriedFlag}
        </div>
        <p class="task-sub">${cardSub}</p>
        <div class="task-range">
          <span>${rangeHtml}</span>
          ${statusPill}
        </div>
        ${progressHtml}
        <span class="task-arrow">${arrowText}</span>
      </a>
    `;
  }).join('');

  // Append Compulsory Daily Special Attention Card (1+ page/day, or 2+ in Ramadan Mode)
  const saRequired = Math.max(1, Number((saDaily && saDaily.required_today) || (sharedState.ramadanMode ? 2 : 1)));
  const attentionTitle = isEn ? 'Special Care' : 'العناية الخاصة';
  const attentionSub = saDoneToday && saCompletedToday > 0
    ? (attentionCount > 0
      ? (isEn ? `Daily duty done (${saCompletedToday}/${saRequired}) — ${attentionCount} more optional` : `أتممت واجب اليوم (${saCompletedToday}/${saRequired}) — متبقي ${attentionCount} للمتابعة الاختيارية`)
      : (isEn ? 'All Special Care pages mastered today ✓' : 'أتممت واجب اليوم واكتملت قائمة العناية ✓'))
    : (attentionCount > 0
      ? (isEn ? `Compulsory daily task: master at least ${saRequired} page${saRequired > 1 ? 's' : ''} today` : `مهمة يومية إلزامية: أتقن ${saRequired === 2 ? 'صفحتين على الأقل' : 'صفحة واحدة على الأقل'} اليوم`)
      : (isEn ? 'Pages deferred for focused re-memorization via New Memorization flow' : `صفحات متعثرة لإتقانها بالحفظ الجديد (${saRequired}+ يومياً عند وجودها)`));

  const attentionStatus = saDoneToday
    ? (saCompletedToday > 0 ? (isEn ? `✓ ${saCompletedToday} today` : `✓ ${saCompletedToday} اليوم`) : (isEn ? 'All clear ✓' : 'لا توجد ✓'))
    : (isEn ? `${saCompletedToday}/${saRequired} today (${attentionCount} due)` : `${saCompletedToday}/${saRequired} اليوم (${attentionCount} معلقة)`);
  const attentionArrow = isEn ? 'Open Special Care →' : 'فتح العناية الخاصة ←';
  const attentionFlag = saDoneToday
    ? '<span class="task-flag" style="background:var(--task-green-bg); color:var(--task-green); border-color:var(--task-green-border);">✓</span>'
    : `<span class="task-flag" style="background:var(--task-amber-bg); color:var(--task-amber); border-color:var(--task-amber-border);">⚠️ ${attentionCount}</span>`;
  const attentionPct = saDoneToday ? 100 : (saRequired > 0 ? Math.min(99, Math.round((saCompletedToday / saRequired) * 100)) : 0);

  const attentionCardHtml = `
    <a href="attention.html" data-category="daily" class="task-card is-bento task-amber ${saDoneToday ? 'is-completed' : ''} ${!saDoneToday && attentionCount > 0 ? 'is-attention-urgent' : ''}">
      <div class="task-top">
        <div class="task-title-wrap">
          <span class="task-dot dot-amber"></span>
          <h2>${esc(attentionTitle)}</h2>
        </div>
        ${attentionFlag}
      </div>
      <p class="task-sub">${esc(attentionSub)}</p>
      <div class="task-range">
        <span>${esc(attentionStatus)}</span>
        <span class="task-status ${saDoneToday ? 'done' : ''}">${saDoneToday ? (isEn ? 'Done' : 'مكتمل') : (isEn ? `${saRequired} page${saRequired > 1 ? 's' : ''} min` : `مطلوب ${saRequired}`)}</span>
      </div>
      <div class="progress-wrap">
        <div class="progress-header"><span>${isEn ? `Daily Target (${saRequired}+)` : `واجب اليوم (${saRequired}+)`}</span><span>${saActiveDaily ? `${Math.min(saRequired, saCompletedToday)}/${saRequired} (${attentionCount} ${isEn ? 'queue' : 'في القائمة'})` : (isEn ? 'Empty' : 'فارغة')}</span></div>
        <div class="progress-bar"><div class="progress-fill fill-amber" style="width:${attentionPct}%"></div></div>
      </div>
      <span class="task-arrow">${esc(attentionArrow)}</span>
    </a>
  `;

  const gh = sharedState.gharibDaily || null;
  const ghActive = Boolean(gh && gh.active);
  const ghDone = ghActive ? Boolean(gh.is_completed) : false;
  const ghCompleted = gh ? Number(gh.completed_count || 0) : 0;
  const ghTotal = gh ? Number(gh.total_words || 0) : 0;
  const ghDay = gh ? Number(gh.cycle_day || 1) : 1;
  const ghMastered = gh ? Number(gh.total_mastered || 0) : 0;
  const ghPct = ghActive && ghTotal > 0 ? Math.min(100, Math.round((ghCompleted / ghTotal) * 100)) : 0;
  const gharibCardHtml = `
    <a href="gharib.html" data-category="daily" class="task-card is-bento task-teal ${ghDone ? 'is-completed' : ''}">
      <div class="task-top">
        <div class="task-title-wrap">
          <span class="task-dot dot-green"></span>
          <h2>${esc(isEn ? 'Gharib Ibn Qutaybah' : 'غريب القرآن لابن قتيبة')}</h2>
        </div>
        ${ghDone
          ? '<span class="task-flag" style="background:var(--task-green-bg); color:var(--task-green); border-color:var(--task-green-border);">✓</span>'
          : (ghActive
            ? `<span class="task-flag" style="background:#ccfbf1; color:#0f766e; border-color:#99f6e4;">📖 ${ghCompleted}/${ghTotal}</span>`
            : '')}
      </div>
      <p class="task-sub">${esc(ghActive
        ? (isEn
          ? `Day ${ghDay}/30 · Review & recite ${ghTotal} mastered word${ghTotal === 1 ? '' : 's'}`
          : `يوم ${ghDay}/٣٠ · راجع وردد ${ghTotal} كلمة متقنة`)
        : (isEn
          ? 'Sequential study from Al-Fatiha to An-Nas (25x entry, 500x mastery)'
          : 'دراسة متسلسلة من الفاتحة إلى الناس (٢٥ عند الدخول، ٥٠٠ للإتقان)'))}</p>
      <div class="task-range">
        <span>${esc(ghActive ? (isEn ? `${ghMastered} mastered total` : `${ghMastered} متقنة`) : (isEn ? 'Sequential book' : 'بالترتيب'))}</span>
        <span class="task-status ${ghDone ? 'done' : ''}">${ghActive ? (ghDone ? (isEn ? 'Done' : 'مكتمل') : `${ghCompleted}/${ghTotal}`) : (isEn ? 'Start' : 'ابدأ')}</span>
      </div>
      <div class="progress-wrap">
        <div class="progress-header"><span>${isEn ? `30-Day Circle (Day ${ghDay}/30)` : `دورة ٣٠ يوماً (يوم ${ghDay}/٣٠)`}</span><span>${ghPct}%</span></div>
        <div class="progress-bar"><div class="progress-fill fill-green" style="width:${ghPct}%"></div></div>
      </div>
      <span class="task-arrow">${esc(isEn ? 'Open Gharib al-Quran →' : 'فتح غريب القرآن ←')}</span>
    </a>
  `;

  grid.innerHTML = cardsHtml + attentionCardHtml + gharibCardHtml;

  // Update Segmented Filter Counts & Apply Active Filter
  const allCards = Array.from(grid.querySelectorAll('.task-card[data-category]'));
  const dailyCardsCount = allCards.filter((c) => c.dataset.category === 'daily').length;
  const careCardsCount = allCards.filter((c) => c.dataset.category === 'care').length;
  const cntAll = document.getElementById('filter-count-all');
  const cntDaily = document.getElementById('filter-count-daily');
  const cntCare = document.getElementById('filter-count-care');
  if (cntAll) cntAll.textContent = String(allCards.length);
  if (cntDaily) cntDaily.textContent = String(dailyCardsCount);
  if (cntCare) cntCare.textContent = String(careCardsCount);

  const applyFilter = (filterKey) => {
    const validFilter = ['all', 'daily', 'care'].includes(filterKey) ? filterKey : 'all';
    try { sessionStorage.setItem('rh_dash_filter', validFilter); } catch (e) {}
    const bar = document.getElementById('dash-filter-bar');
    if (bar) {
      bar.querySelectorAll('.dash-filter-tab').forEach((btn) => {
        const active = btn.dataset.filter === validFilter;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    }
    const visibleCards = [];
    allCards.forEach((card) => {
      const show = validFilter === 'all' || card.dataset.category === validFilter;
      card.classList.toggle('is-filtered-out', !show);
      card.classList.remove('is-span-full');
      if (show) visibleCards.push(card);
    });
    if (visibleCards.length % 2 === 1) {
      visibleCards[visibleCards.length - 1].classList.add('is-span-full');
    }
  };

  const filterBar = document.getElementById('dash-filter-bar');
  if (filterBar && !filterBar.dataset.bound) {
    filterBar.dataset.bound = '1';
    filterBar.querySelectorAll('.dash-filter-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyFilter(btn.dataset.filter);
      });
    });
  }

  let savedFilter = 'all';
  try { savedFilter = sessionStorage.getItem('rh_dash_filter') || 'all'; } catch (e) {}
  applyFilter(savedFilter);
}

/* ---------------- 7. Dedicated Task Recitation Controller ---------------- */

async function initDedicatedTaskPage(taskType) {
  if (window.I18N && !window['_taskLangBound_' + taskType]) {
    I18N.onChange(() => {
      renderTaskPage(taskType);
    });
    window['_taskLangBound_' + taskType] = true;
  }

  try {
    await loadSharedData();
    if (window.PageNotes) PageNotes.init(sharedState);
    renderTaskPage(taskType);
    initMistakeModal();
  } catch (err) {
    if (err.status !== 401) {
      showToast(err.message, true);
    }
  }
}

function renderPrayerPlan(taskType, task, activePage) {
  if (taskType !== 'MURAJAAH') return '';
  if (sharedState && sharedState.ramadanMode) return '';

  const sessions = buildPrayerSessions(task, task.completed_pages || []);
  if (!sessions.length) return '';

  const totalPages = Math.max(1, parseInt(task.end_page, 10) - parseInt(task.start_page, 10) + 1);
  const nonEmpty = sessions.filter((s) => !s.isEmpty).length;
  const title = window.I18N ? I18N.t('prayer_plan_title') : 'خطة المراجعة قبل الصلوات وبعدها';
  const hint = window.I18N
    ? (totalPages === 1
        ? I18N.t('prayer_plan_hint_one')
        : I18N.t('prayer_plan_hint', { total: totalPages }))
    : (totalPages === 1
        ? 'وُزّعت مراجعة اليوم (صفحة واحدة) على الصلوات الخمس: مقسمة بين قبل الصلاة وبعدها لتيسير الختم وتخفيف الجهد.'
        : `وُزّعت مراجعة اليوم (${totalPages} صفحة) على الصلوات الخمس: مقسمة بين قبل الصلاة وبعدها لتيسير الختم وتخفيف الجهد.`);
  const aria = window.I18N ? I18N.t('prayer_plan_aria') : 'تقسيم المراجعة على الصلوات الخمس قبل كل صلاة وبعدها';
  const badge = window.I18N
    ? (nonEmpty === 1 ? I18N.t('prayer_plan_sessions_one') : I18N.t('prayer_plan_sessions', { count: nonEmpty }))
    : (nonEmpty === 1 ? 'جلسة واحدة' : `${nonEmpty} جلسات`);

  const cards = sessions.map((session) => {
    const isActive = !session.isEmpty && activePage >= session.start && activePage <= session.end;
    const range = prayerSessionRangeLabel(session);
    const name = prayerSessionName(session);
    const lockState = AntiProcrastination.getLockState(session.key);

    let lockClass = '';
    let timeBadge = '';
    if (!session.isEmpty) {
      if (lockState.isLocked) {
        lockClass = 'is-locked';
        timeBadge = `<span class="prayer-time-badge locked" style="font-size:0.7rem; font-weight:700; color:#b91c1c; background:#fee2e2; padding:0.1rem 0.4rem; border-radius:999px;">🔒 فات وقتها</span>`;
      } else if (lockState.isGrace) {
        lockClass = 'is-grace';
        timeBadge = `<span class="prayer-time-badge grace" style="font-size:0.7rem; font-weight:700; color:#b45309; background:#fef3c7; padding:0.1rem 0.4rem; border-radius:999px;">⚠️ سماح: ${lockState.minsRemaining}د</span>`;
      } else {
        timeBadge = `<span class="prayer-time-badge open" style="font-size:0.7rem; font-weight:600; color:var(--muted); background:rgba(0,0,0,0.04); padding:0.1rem 0.4rem; border-radius:999px;">⏰ ${lockState.targetLabel}</span>`;
      }
    }

    const status = session.isEmpty
      ? (window.I18N ? I18N.t('prayer_session_empty') : 'لا توجد صفحات')
      : lockState.isLocked
        ? '🔒 مقفلة'
        : session.done
          ? (window.I18N ? I18N.t('prayer_session_done') : 'مكتملة')
          : lockState.isGrace
            ? '⚠️ فترة سماح'
            : isActive
              ? (window.I18N ? I18N.t('prayer_session_active') : 'الجلسة الحالية')
              : (window.I18N ? I18N.t('stage_page_pending') : 'بانتظار التلاوة');
    const pageTarget = session.firstUncompleted || session.start;
    const classes = [
      'prayer-card',
      isActive ? 'is-active' : '',
      session.done ? 'is-done' : '',
      session.isEmpty ? 'is-empty' : '',
      lockClass,
    ].filter(Boolean).join(' ');
    const countLabel = session.isEmpty ? '—' : session.completed + ' / ' + session.total;

    let rangeHtml = '';
    if (session.isEmpty) {
      rangeHtml = `<span class="prayer-range">—</span>`;
    } else if (session.total === 1) {
      rangeHtml = `<span class="prayer-range"><span class="prayer-range-row">${esc(range)}</span></span>`;
    } else {
      const bText = (window.I18N && window.I18N.lang === 'en')
        ? `Before: p.${session.beforeStart === session.beforeEnd ? session.beforeStart : session.beforeStart + '–' + session.beforeEnd}`
        : `قبل: ص ${session.beforeStart === session.beforeEnd ? session.beforeStart : session.beforeStart + '–' + session.beforeEnd}`;
      const aText = (window.I18N && window.I18N.lang === 'en')
        ? `After: p.${session.afterStart === session.afterEnd ? session.afterStart : session.afterStart + '–' + session.afterEnd}`
        : `بعد: ص ${session.afterStart === session.afterEnd ? session.afterStart : session.afterStart + '–' + session.afterEnd}`;
      rangeHtml = `
        <span class="prayer-range">
          <span class="prayer-range-row">${esc(bText)}</span>
          <span class="prayer-range-row">${esc(aText)}</span>
        </span>`;
    }

    return `
      <button type="button" class="${classes}"
        data-page="${pageTarget}"
        data-session-done="${session.done ? '1' : '0'}"
        data-locked="${lockState.isLocked ? '1' : '0'}"
        ${session.isEmpty ? 'disabled' : ''}
        ${isActive ? 'aria-current="step"' : ''}
        aria-label="${esc(name + ' · ' + range + ' · ' + countLabel + ' · ' + status)}">
        <span class="prayer-card-top" style="display:flex; justify-content:space-between; align-items:center;">
          <span style="display:flex; align-items:center; gap:0.35rem;">
            <span class="prayer-icon" aria-hidden="true">${session.icon}</span>
            <span class="prayer-name">${esc(name)}</span>
            ${isActive ? `<span class="prayer-now">${esc(window.I18N ? I18N.t('prayer_now') : 'الآن')}</span>` : ''}
          </span>
          ${timeBadge}
        </span>
        ${rangeHtml}
        <span class="prayer-meter" aria-hidden="true"><span style="width:${session.percent}%"></span></span>
        <span class="prayer-foot">
          <span class="prayer-count">${esc(countLabel)}</span>
          <span class="prayer-status">${esc(status)}</span>
        </span>
      </button>`;
  }).join('');

  return `
    <section class="prayer-plan" aria-label="${esc(aria)}">
      <div class="prayer-plan-head">
        <div>
          <h2>${esc(title)}</h2>
          <p class="hint">${esc(hint)}</p>
        </div>
        <span class="prayer-plan-badge">${esc(badge)}</span>
      </div>
      <div class="prayer-grid">${cards}</div>
    </section>`;
}

/* ---------------- 7c. Murajaah & Rabt compact studio layout ---------------- */

function getTaskDeadlineChipHtml(taskType, isAllDone) {
  if (typeof AntiProcrastination === 'undefined') return '';
  const isEn = window.I18N && window.I18N.lang === 'en';
  if (isAllDone) {
    return `<span class="compact-deadline-chip is-done">✓ ${isEn ? 'Completed' : 'مكتمل اليوم'}</span>`;
  }
  if (taskType === 'RABT') {
    const lock = AntiProcrastination.getLockState('RABT');
    if (lock.isLocked) {
      return `<span class="compact-deadline-chip is-locked">🔒 ${isEn ? `Locked (${lock.lockLabel})` : `مقفلة (${lock.lockLabel})`}</span>`;
    }
    if (lock.isGrace) {
      return `<span class="compact-deadline-chip is-grace">⚠️ ${isEn ? `Grace: ${lock.minsRemaining}m` : `سماح: ${lock.minsRemaining}د`}</span>`;
    }
    const cd = AntiProcrastination.formatCountdown(lock.minsRemaining);
    return `<span class="compact-deadline-chip">⏰ ${isEn ? `${lock.targetLabel} (${cd})` : `${lock.targetLabel} • متبقي ${cd}`}</span>`;
  }
  if (taskType === 'MURAJAAH') {
    if (sharedState && sharedState.ramadanMode) {
      const lock = AntiProcrastination.getLockState('RAMADAN_MURAJAAH');
      if (lock.isLocked) {
        return `<span class="compact-deadline-chip is-locked">🔒 ${isEn ? 'Closed (4:00 PM)' : 'مقفلة (4:00 م)'}</span>`;
      }
      const cd = AntiProcrastination.formatCountdown(lock.minsRemaining);
      return `<span class="compact-deadline-chip">🌙 ${isEn ? `Ends 4:00 PM (${cd})` : `تنتهي 4:00 م • متبقي ${cd}`}</span>`;
    }
    for (const slotKey of ['fajr', 'dhuhr', 'asr']) {
      const lock = AntiProcrastination.getLockState(slotKey);
      if (!lock.isLocked) {
        const cd = AntiProcrastination.formatCountdown(lock.minsRemaining);
        if (lock.isGrace) {
          return `<span class="compact-deadline-chip is-grace">⚠️ ${esc(lock.name)}: ${lock.minsRemaining}${isEn ? 'm' : 'د'}</span>`;
        }
        return `<span class="compact-deadline-chip">⏰ ${esc(lock.name)} • ${isEn ? cd : `متبقي ${cd}`}</span>`;
      }
    }
    return `<span class="compact-deadline-chip is-locked">🔒 ${isEn ? 'Slots Closed' : 'انتهى الوقت'}</span>`;
  }
  return '';
}

function renderMurajaahHeader({ taskType = 'MURAJAAH', taskTitle, completedCount, totalPages, percent, isAllDone, fillClass }) {
  const isMurajaah = taskType === 'MURAJAAH';
  const isRamadanMurajaah = isMurajaah && Boolean(sharedState && sharedState.ramadanMode);
  const isEn = window.I18N && window.I18N.lang === 'en';
  const headMeta = isMurajaah
    ? (isRamadanMurajaah
      ? (isEn ? `${totalPages} pages · Ramadan schedule (6 breaks, ends 4:00 PM)` : `${totalPages} صفحة · نظام رمضان (٦ استراحات، ينتهي 4:00 م)`)
      : (window.I18N ? I18N.t('murajaah_head_meta', { pages: totalPages }) : `${totalPages} صفحة · خطة الصلوات الخمس`))
    : (isEn ? `${totalPages} linked pages · Due 11:30 AM` : `${totalPages} صفحة · نافذة الربط المستمرة`);
  const planBtn = window.I18N ? I18N.t('murajaah_plan_button') : 'الخطة';
  const allPagesBtn = window.I18N ? I18N.t('murajaah_all_pages_button') : 'كل الصفحات';
  const doneLabel = window.I18N ? I18N.t('murajaah_head_done') : '✓ مكتمل';
  const status = isAllDone ? doneLabel : `${completedCount} / ${totalPages}`;
  const deadlineBadge = getTaskDeadlineChipHtml(taskType, isAllDone);

  return `
    <div class="murajaah-head">
      <div class="murajaah-head-main">
        <div class="murajaah-head-title">
          <h1>${esc(taskTitle)}</h1>
          <span class="murajaah-head-status ${isAllDone ? 'is-done' : ''}">${esc(status)}</span>
          ${deadlineBadge}
        </div>
        <div class="murajaah-head-inline-row">
          <div class="murajaah-head-meta">
            <span>${esc(headMeta)}</span>
            <strong>${percent}%</strong>
          </div>
          <div class="murajaah-head-actions">
            ${(isMurajaah && !isRamadanMurajaah) ? `<button type="button" id="btn-open-plan" class="btn btn-ghost murajaah-head-btn" title="${esc(planBtn)}">${esc(planBtn)}</button>` : ''}
            <button type="button" id="btn-open-all-pages" class="btn btn-ghost murajaah-head-btn" title="${esc(allPagesBtn)}">${esc(allPagesBtn)}</button>
          </div>
        </div>
      </div>
      <div class="progress-bar">
        <div class="progress-fill ${fillClass}" style="width: ${percent}%;"></div>
      </div>
    </div>`;
}

function renderCompactRabtPages(completedCount, totalPages) {
  const isEn = window.I18N && window.I18N.lang === 'en';
  const title = isEn ? 'Rabt Pages Strip' : 'شريط صفحات الربط';
  return `
    <div class="session-pages" id="session-pages">
      <div class="session-pages-head">
        <span class="session-pages-title">🔗 ${esc(title)}</span>
        <span class="session-pages-count">${completedCount} / ${totalPages}</span>
      </div>
      <div class="session-subgroups" id="task-page-chips"></div>
    </div>`;
}

function renderSessionRail(activePage, sessions) {
  if (!sessions || !sessions.length) return '';
  const aria = window.I18N ? I18N.t('prayer_plan_aria') : 'تقسيم المراجعة على الصلوات الخمس قبل كل صلاة وبعدها';
  const pills = sessions.map((session) => {
    const isActive = !session.isEmpty && activePage >= session.start && activePage <= session.end;
    const name = prayerSessionName(session);
    const range = prayerSessionRangeLabel(session);
    const count = session.isEmpty ? '—' : `${session.completed}/${session.total}`;
    const lockState = typeof AntiProcrastination !== 'undefined'
      ? AntiProcrastination.getLockState(session.key)
      : { isLocked: false };
    const isLocked = lockState.isLocked;

    const status = session.isEmpty
      ? (window.I18N ? I18N.t('prayer_session_empty') : 'لا توجد صفحات')
      : isLocked
        ? '🔒 مقفلة'
        : session.done
          ? (window.I18N ? I18N.t('prayer_session_done') : 'مكتملة')
          : isActive
            ? (window.I18N ? I18N.t('prayer_session_active') : 'الجلسة الحالية')
            : (window.I18N ? I18N.t('stage_page_pending') : 'بانتظار التلاوة');
    const pageTarget = session.firstUncompleted || session.start;
    const classes = [
      'session-pill',
      isActive ? 'is-active' : '',
      session.done ? 'is-done' : '',
      session.isEmpty ? 'is-empty' : '',
      isLocked ? 'is-locked' : '',
    ].filter(Boolean).join(' ');

    return `
      <button type="button" class="${classes}"
        data-page="${pageTarget}"
        data-session-done="${session.done ? '1' : '0'}"
        data-locked="${isLocked ? '1' : '0'}"
        ${session.isEmpty ? 'disabled' : ''}
        ${isActive ? 'aria-current="step"' : ''}
        aria-label="${esc(name + ' · ' + range + ' · ' + count + ' · ' + status)}">
        <span class="session-pill-icon" aria-hidden="true">${isLocked ? '🔒' : session.icon}</span>
        <span class="session-pill-name">${esc(name)}</span>
        <span class="session-pill-count">${esc(count)}</span>
      </button>`;
  }).join('');

  return `<div class="session-rail" id="session-rail" aria-label="${esc(aria)}">${pills}</div>`;
}

let ramadanBreakTickerId = null;

function getRamadanBreakState(task) {
  if (!sharedState || !sharedState.ramadanMode || !task || task.task_type !== 'MURAJAAH') {
    return {
      active: false,
      inBreak: false,
      disabled: false,
      remainingSec: 0,
      breaksUsed: 0,
      totalBreaks: 6,
      nextBreakAt: null,
      breakUntilMs: 0,
    };
  }
  const rb = task.ramadan_break || null;
  const disabled = Boolean(rb && (rb.breaks_disabled || rb.breaks_disabled === 1));
  const breakUntilMs = !disabled && rb && rb.break_until ? Date.parse(rb.break_until) : 0;
  const remainingSec = breakUntilMs > Date.now()
    ? Math.max(0, Math.ceil((breakUntilMs - Date.now()) / 1000))
    : 0;
  return {
    active: true,
    inBreak: !disabled && remainingSec > 0,
    disabled,
    remainingSec,
    breaksUsed: rb ? Number(rb.breaks_used || 0) : 0,
    totalBreaks: rb ? Number(rb.total_breaks || 6) : 6,
    nextBreakAt: rb && !disabled && rb.next_break_at_completed != null ? Number(rb.next_break_at_completed) : null,
    breakUntilMs,
  };
}

function formatBreakTimer(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function renderRamadanBreakBanner(task, breakState) {
  if (!breakState || !breakState.active) return '';
  const isEn = window.I18N && window.I18N.lang === 'en';
  const doneCount = Number(task.completed_count || 0);
  if (breakState.disabled) {
    return `
      <div class="ramadan-break-banner is-info is-stopped" id="ramadan-break-banner" role="status">
        <span aria-hidden="true">🌙</span>
        <span>${esc(isEn
          ? 'Breaks are stopped for today. Breaks will resume automatically with tomorrow\'s Muraja\'ah.'
          : 'تم إيقاف الاستراحات لهذا اليوم. ستستأنف الاستراحات تلقائياً مع مراجعة الغد.')}</span>
      </div>`;
  }
  if (breakState.inBreak) {
    const timerStr = formatBreakTimer(breakState.remainingSec);
    return `
      <div class="ramadan-break-banner is-active" id="ramadan-break-banner" role="status">
        <div class="ramadan-break-icon" aria-hidden="true">☕🌙</div>
        <div class="ramadan-break-copy">
          <strong>${esc(isEn ? `Break Time (${breakState.breaksUsed}/${breakState.totalBreaks})` : `استراحة المراجعة (${breakState.breaksUsed}/${breakState.totalBreaks})`)}</strong>
          <span>${esc(isEn
            ? 'Remaining pages are paused until this 45-minute break ends. The timer continues even if you close or refresh the app.'
            : 'الصفحات المتبقية مقفلة مؤقتاً حتى انتهاء الاستراحة (٤٥ دقيقة). المؤقت مستمر حتى لو أغلقت التطبيق أو حدّثته.')}</span>
          <div class="ramadan-break-actions">
            <button type="button" class="btn btn-ghost ramadan-break-btn" data-ramadan-break-action="skip">${esc(isEn ? 'End this break' : 'إنهاء الاستراحة الحالية')}</button>
            <button type="button" class="btn btn-ghost ramadan-break-btn" data-ramadan-break-action="today">${esc(isEn ? 'Stop breaks for today' : 'إيقاف استراحات اليوم')}</button>
          </div>
        </div>
        <div class="ramadan-break-timer" id="ramadan-break-timer">${esc(timerStr)}</div>
      </div>`;
  }
  const pagesToNext = breakState.nextBreakAt !== null ? Math.max(0, breakState.nextBreakAt - doneCount) : 0;
  const infoText = breakState.nextBreakAt !== null && pagesToNext > 0
    ? (isEn
      ? `Breaks: ${breakState.breaksUsed}/${breakState.totalBreaks} · Next 45m break after ${pagesToNext} page${pagesToNext === 1 ? '' : 's'}`
      : `الاستراحات: ${breakState.breaksUsed}/${breakState.totalBreaks} · الاستراحة القادمة (٤٥ د) بعد ${pagesToNext} صفحة`)
    : (isEn
      ? `Breaks: ${breakState.breaksUsed}/${breakState.totalBreaks} · Ends strictly at 4:00 PM`
      : `الاستراحات: ${breakState.breaksUsed}/${breakState.totalBreaks} · تنتهي المراجعة 4:00 م تماماً`);
  const canStopToday = breakState.nextBreakAt !== null;
  return `
    <div class="ramadan-break-banner is-info" id="ramadan-break-banner">
      <span aria-hidden="true">🌙</span>
      <span>${esc(infoText)}</span>
      ${canStopToday ? `<button type="button" class="btn btn-ghost ramadan-break-btn" data-ramadan-break-action="today">${esc(isEn ? 'Stop breaks for today' : 'إيقاف استراحات اليوم')}</button>` : ''}
    </div>`;
}

async function handleRamadanBreakAction(action, btn) {
  const isEn = window.I18N && window.I18N.lang === 'en';
  const mode = action === 'skip' ? 'skip' : 'today';
  document.querySelectorAll('[data-ramadan-break-action]').forEach((b) => { b.disabled = true; });
  try {
    await API.call('tasks/stop_ramadan_break.php', {
      method: 'POST',
      body: { mode },
      redirectOn401: true,
    });
    showToast(isEn
      ? (mode === 'today'
        ? 'Breaks stopped for today. They resume automatically tomorrow.'
        : 'Break ended. You can continue now.')
      : (mode === 'today'
        ? 'تم إيقاف الاستراحات لهذا اليوم وستستأنف غداً تلقائياً.'
        : 'تم إنهاء الاستراحة ويمكنك متابعة المراجعة الآن.'));
    await loadSharedData();
    renderTaskPage('MURAJAAH');
  } catch (err) {
    document.querySelectorAll('[data-ramadan-break-action]').forEach((b) => { b.disabled = false; });
    showToast(err.message || (isEn ? 'Could not stop the break.' : 'تعذر إيقاف الاستراحة.'), true);
  }
}

function bindRamadanBreakControls() {
  document.querySelectorAll('[data-ramadan-break-action]').forEach((btn) => {
    if (btn.dataset.ramadanBound === '1') return;
    btn.dataset.ramadanBound = '1';
    btn.addEventListener('click', () => {
      handleRamadanBreakAction(btn.dataset.ramadanBreakAction, btn);
    });
  });
}

function startRamadanBreakTicker(task) {
  if (ramadanBreakTickerId) {
    clearInterval(ramadanBreakTickerId);
    ramadanBreakTickerId = null;
  }
  const st = getRamadanBreakState(task);
  if (!st.inBreak) return;

  ramadanBreakTickerId = setInterval(() => {
    const cur = getRamadanBreakState(task);
    const timerEl = document.getElementById('ramadan-break-timer');
    const stageTimerEl = document.getElementById('ramadan-stage-break-timer');
    if (!cur.inBreak) {
      clearInterval(ramadanBreakTickerId);
      ramadanBreakTickerId = null;
      renderTaskPage('MURAJAAH');
      return;
    }
    const formatted = formatBreakTimer(cur.remainingSec);
    if (timerEl) timerEl.textContent = formatted;
    if (stageTimerEl) stageTimerEl.textContent = formatted;
  }, 1000);
}

function renderMurajaahSessionPages(session) {
  if (!session || session.isEmpty) {
    return `
      <div class="session-pages" id="session-pages">
        <div class="session-subgroups" id="task-page-chips"></div>
      </div>`;
  }

  const prayerName = prayerSessionName(session);
  const title = window.I18N
    ? I18N.t('murajaah_session_pages', { prayer: prayerName })
    : `صفحات جلسة ${prayerName}`;

  return `
    <div class="session-pages" id="session-pages">
      <div class="session-pages-head">
        <span class="session-pages-title">${esc(title)}</span>
        <span class="session-pages-count">${session.completed} / ${session.total}</span>
      </div>
      <div class="session-subgroups" id="task-page-chips"></div>
    </div>`;
}

function renderMurajaahPlanSheet(prayerPlanHtml) {
  if (!prayerPlanHtml) return '';
  const closeLabel = window.I18N ? I18N.t('nav_close') : 'إغلاق';
  const title = window.I18N ? I18N.t('prayer_plan_title') : 'خطة المراجعة قبل الصلوات وبعدها';
  return `
    <div class="modal-overlay sheet-overlay hidden" id="murajaah-plan-sheet">
      <div class="modal sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="sheet-head sheet-head-close">
          <button type="button" class="sheet-close" data-sheet-close="murajaah-plan-sheet" aria-label="${esc(closeLabel)}" title="${esc(closeLabel)}">✕</button>
        </div>
        <div class="sheet-body">${prayerPlanHtml}</div>
      </div>
    </div>`;
}

function renderMurajaahPagesSheet(chipsHint) {
  const title = window.I18N ? I18N.t('murajaah_all_pages_button') : 'كل الصفحات';
  const closeLabel = window.I18N ? I18N.t('nav_close') : 'إغلاق';
  return `
    <div class="modal-overlay sheet-overlay hidden" id="murajaah-all-pages-sheet">
      <div class="modal sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="sheet-head">
          <div>
            <h3>${esc(title)}</h3>
            <p class="hint">${esc(chipsHint)}</p>
          </div>
          <button type="button" class="sheet-close" data-sheet-close="murajaah-all-pages-sheet" aria-label="${esc(closeLabel)}" title="${esc(closeLabel)}">✕</button>
        </div>
        <div class="page-chips" id="all-pages-grid"></div>
      </div>
    </div>`;
}

function openMurajaahSheet(id) {
  const sheet = document.getElementById(id);
  if (!sheet) return;
  sheet.classList.remove('hidden');
  document.body.classList.add('sheet-open');
}

function closeMurajaahSheet(id) {
  const sheet = document.getElementById(id);
  if (!sheet) return;
  sheet.classList.add('hidden');
  if (!document.querySelector('.sheet-overlay:not(.hidden)')) {
    document.body.classList.remove('sheet-open');
  }
}

function scrollToStage() {
  requestAnimationFrame(() => {
    const stage = document.getElementById('recitation-stage');
    if (stage) stage.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function selectTaskPage(taskType, page, isDone, shouldScroll = true) {
  const taskForLock = sharedState.tasks.find((t) => t.task_type === taskType);
  const attentionSet = new Set(((taskForLock && taskForLock.attention_pages) || []).map(Number));
  const isAttentionPage = attentionSet.has(Number(page));

  // Attention pages may be opened even inside a closed time slot: the stage
  // only shows an explanation + a link to attention.html (no recording).
  if (typeof AntiProcrastination !== 'undefined' && !isAttentionPage) {
    const lock = AntiProcrastination.checkPageLock(taskType, page, taskForLock);
    if (lock.isLocked) {
      showToast(window.I18N && window.I18N.lang === 'en'
        ? `🔒 This slot (${lock.name}) has closed for today and is locked.`
        : `🔒 هذا الورد (${lock.name}) فات وقته ومقفل لليوم ولا يمكن دخوله.`, true);
      return;
    }
  }
  const breakState = getRamadanBreakState(taskForLock);
  if (breakState.inBreak && !isDone) {
    const tStr = formatBreakTimer(breakState.remainingSec);
    showToast(window.I18N && window.I18N.lang === 'en'
      ? `☕ Break in progress (${tStr} left). Remaining pages unlock when the break ends.`
      : `☕ أنت في فترة استراحة (متبقي ${tStr}). ستُفتح الصفحات المتبقية بعد انتهاء الاستراحة.`, true);
    return;
  }
  if (typeof PageAuditor !== 'undefined' && PageAuditor.cleanupRecording) {
    PageAuditor.cleanupRecording(true);
  }
  sessionStorage.setItem('selected_page_' + taskType, page);
  if (isDone) {
    sessionStorage.setItem('view_completed_' + taskType, '1');
  } else {
    sessionStorage.removeItem('view_completed_' + taskType);
  }
  renderTaskPage(taskType);
  if (shouldScroll) scrollToStage();
}

function scrollChipStripToActive(wrap) {
  if (!wrap || !wrap.clientWidth) return;
  const active = wrap.querySelector('.page-chip.active');
  if (!active) return;
  const targetWrap = active.closest('.page-chips-strip') || wrap;
  setTimeout(() => {
    if (!targetWrap.isConnected || !active.isConnected) return;
    const wrapRect = targetWrap.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const target = (activeRect.left - wrapRect.left) + targetWrap.scrollLeft - (targetWrap.clientWidth - activeRect.width) / 2;
    if (!Number.isFinite(target)) return;
    const isRtl = getComputedStyle(targetWrap).direction === 'rtl';
    targetWrap.scrollLeft = isRtl ? Math.min(0, target) : Math.max(0, target);
  }, 100);
}

function scrollSessionRailToActive(rail) {
  if (!rail || !rail.clientWidth) return;
  const active = rail.querySelector('.session-pill.is-active');
  if (!active) return;
  setTimeout(() => {
    if (!rail.isConnected || !active.isConnected) return;
    const railRect = rail.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const target = (activeRect.left - railRect.left) + rail.scrollLeft - (rail.clientWidth - activeRect.width) / 2;
    if (!Number.isFinite(target)) return;
    const isRtl = getComputedStyle(rail).direction === 'rtl';
    rail.scrollLeft = isRtl ? Math.min(0, target) : Math.max(0, target);
  }, 100);
}

function rolloverNoticeHtml(task) {
  // Cancelled: Rollover notices replaced by shift progression
  return '';
}

function renderTaskPage(taskType) {
  const container = document.getElementById('task-content');
  if (!container) return;

  if (sharedState.ramadanMode && (taskType === 'HIFZ_JADID' || taskType === 'TIKRAR_AMS' || taskType === 'RABT')) {
    const isEn = window.I18N && window.I18N.lang === 'en';
    const headText = window.I18N ? I18N.t('ramadan_locked_head') : 'هذا النشاط مقفل أثناء وضع رمضان';
    const descText = window.I18N ? I18N.t('ramadan_locked_desc') : 'في وضع رمضان تقتصر المهام اليومية على المراجعة والعناية الخاصة ومعاني الكلمات وتلاوة الصلاة والبطاقات الذكية.';
    container.innerHTML = `
      <div class="task-page-head ramadan-locked-card">
        <div class="ramadan-locked-icon" aria-hidden="true">🌙🔒</div>
        <h2>${esc(headText)}</h2>
        <p class="hint">${esc(descText)}</p>
        <div style="display:flex; gap:0.75rem; margin-top:1.15rem; flex-wrap:wrap; justify-content:center;">
          <a href="dashboard.html" class="btn btn-primary">${esc(window.I18N ? I18N.t('back_to_home') : 'العودة للرئيسية')}</a>
          <a href="murajaah.html" class="btn btn-ghost">${esc(isEn ? 'Open Muraja\'ah' : 'فتح المراجعة')}</a>
          <a href="attention.html" class="btn btn-ghost">${esc(isEn ? 'Open Special Care' : 'فتح العناية الخاصة')}</a>
        </div>
      </div>`;
    return;
  }

  const task = sharedState.tasks.find((t) => t.task_type === taskType);

  if (!task) {
    const isTikrar = taskType === 'TIKRAR_AMS';
    const headText = isTikrar
      ? (window.I18N ? I18N.t('tikrar_inactive_head') : 'لا يوجد تكرار لحفظ الأمس اليوم')
      : (window.I18N ? I18N.t('task_inactive_head') : 'هذه المهمة غير نشطة اليوم');
    const descText = isTikrar
      ? (window.I18N ? I18N.t('tikrar_inactive_desc') : 'لم يتم إنجاز صفحة حفظ جديد بالأمس، أو تم إتمام تكرارها مسبقاً وتثبيتها في الربط.')
      : (window.I18N ? I18N.t('task_inactive_desc') : 'حسب مسار خطتك الحالي، هذه المهمة لا تتطلب إنجازاً اليوم.');

    container.innerHTML = `
      <div class="task-page-head">
        <h2>${headText}</h2>
        <p class="hint">${descText}</p>
        <div style="display:flex; gap:0.75rem; margin-top:1rem; flex-wrap:wrap; justify-content:center;">
          <a href="dashboard.html" class="btn btn-primary">${window.I18N ? I18N.t('back_to_home') : 'العودة للرئيسية'}</a>
          <a href="hifz.html" class="btn btn-ghost">${window.I18N ? I18N.t('card_hifz_title') : 'الحفظ الجديد'}</a>
          <a href="rabt.html" class="btn btn-ghost">${window.I18N ? I18N.t('card_rabt_title') : 'الربط'}</a>
        </div>
      </div>`;
    return;
  }

  if (taskType === 'TIKRAR_AMS') {
    if (window.TikrarPage && typeof window.TikrarPage.render === 'function') {
      window.TikrarPage.render(task);
      return;
    }
    renderTikrarStage(task);
    return;
  }

  if (taskType === 'HIFZ_JADID' && window.HifzPage && typeof window.HifzPage.render === 'function') {
    window.HifzPage.render(task);
    return;
  }

  const start = task.start_page;
  const end = task.end_page;
  const completedList = task.completed_pages || [];
  const attentionPages = Array.isArray(task.attention_pages) ? task.attention_pages.map(Number) : [];
  const attentionSet = new Set(attentionPages);
  const latePrayerPages = Array.isArray(task.late_prayer_pages) ? task.late_prayer_pages.map(Number) : [];
  const latePrayerSet = new Set(latePrayerPages);
  const rangeTotal = Math.max(0, end - start + 1);
  // Required pages = range minus pages locked in Special Attention or moved to Running Late Prayer.
  const excludedCount = (() => {
    const s = new Set([...attentionSet, ...latePrayerSet]);
    let cnt = 0;
    s.forEach((p) => { if (p >= start && p <= end) cnt++; });
    return cnt;
  })();
  const totalPages = Number.isFinite(Number(task.total_pages))
    ? Math.max(0, Number(task.total_pages))
    : Math.max(0, rangeTotal - excludedCount);
  const completedCount = completedList.filter((p) => !attentionSet.has(Number(p)) && !latePrayerSet.has(Number(p))).length;
  const percent = totalPages > 0
    ? Math.min(100, Math.round((completedCount / totalPages) * 100))
    : 100;

  // Determine active selected page
  let activePage = start;
  const storedSelection = parseInt(sessionStorage.getItem('selected_page_' + taskType), 10);
  const isValidStored = !isNaN(storedSelection) && storedSelection >= start && storedSelection <= end;
  const allowCompletedView = sessionStorage.getItem('view_completed_' + taskType) === '1';

  if (isValidStored && (attentionSet.has(storedSelection) || latePrayerSet.has(storedSelection) || !completedList.includes(storedSelection) || allowCompletedView || totalPages <= 0)) {
    activePage = storedSelection;
  } else {
    let firstUncompleted = null;
    let firstAttention = null;
    for (let p = start; p <= end; p++) {
      if (attentionSet.has(p) || latePrayerSet.has(p)) {
        if (firstAttention === null) firstAttention = p;
        continue;
      }
      if (!completedList.includes(p)) {
        firstUncompleted = p;
        break;
      }
    }
    activePage = firstUncompleted !== null
      ? firstUncompleted
      : (firstAttention !== null ? firstAttention : (isValidStored ? storedSelection : start));
  }

  // Anti-Procrastination safeguard: Never default to or open a page from an expired/locked slot
  if (typeof AntiProcrastination !== 'undefined') {
    const isLockedP = (p) => AntiProcrastination.checkPageLock(taskType, p, task).isLocked;

    // Check if ALL normal pages in this task are locked. Attention/late-prayer pages are skipped.
    let allLocked = true;
    let hasNormalPage = false;
    for (let p = start; p <= end; p++) {
      if (attentionSet.has(p) || latePrayerSet.has(p)) continue;
      hasNormalPage = true;
      if (!isLockedP(p)) {
        allLocked = false;
        break;
      }
    }

    if (hasNormalPage && allLocked && (taskType === 'MURAJAAH' || taskType === 'RABT')) {
      const isEn = window.I18N && window.I18N.lang === 'en';
      container.innerHTML = `
        <div class="task-page-head" style="text-align:center; padding: 2.8rem 1.5rem; background:white; border-radius:18px; margin:1.5rem 0; border:1px solid #fee2e2; box-shadow:0 6px 18px rgba(0,0,0,0.04);">
          <div style="font-size:3.5rem; margin-bottom:1rem;">🔒</div>
          <h2 style="color:#9f1239; margin-bottom:0.75rem; font-weight:800; font-size:1.4rem;">
            ${isEn ? 'All Sessions For This Task Have Closed Today' : 'أُغلقت جميع جلسات هذه المهمة لليوم'}
          </h2>
          <p class="hint" style="max-width:540px; margin:0 auto 1.5rem; font-size:1.02rem; line-height:1.8; color:#475569;">
            ${isEn 
              ? 'According to the Anti-Procrastination Machine, all scheduled time slots for today have ended and are sealed to eliminate procrastination. The new day starts tomorrow at 6:00 AM insha\'Allah.' 
              : 'وفق آلة محاربة التسويف، انتهت أوقات جميع الجلسات المحددة لهذا اليوم وأُغلقت تماماً لحسم التسويف. سيبدأ اليوم الجديد غداً الساعة 6:00 صباحاً بإذن الله.'}
          </p>
          <div style="display:flex; justify-content:center; gap:0.75rem;">
            <a href="dashboard.html" class="btn btn-primary" style="padding:0.65rem 1.8rem; font-weight:700;">
              ${isEn ? 'Back to Dashboard' : 'العودة لدفتر اليوم'}
            </a>
          </div>
        </div>`;
      return;
    }

    // If activePage belongs to a locked slot, pick the first page in an available (unlocked) slot.
    // Attention pages are exempt: they may be viewed so the user can jump to attention.html.
    if (isLockedP(activePage) && !attentionSet.has(activePage)) {
      let candidate = null;
      for (let p = start; p <= end; p++) {
        if (attentionSet.has(p)) continue;
        if (!isLockedP(p) && !completedList.includes(p)) {
          candidate = p;
          break;
        }
      }
      if (candidate === null) {
        for (let p = start; p <= end; p++) {
          if (attentionSet.has(p)) continue;
          if (!isLockedP(p)) {
            candidate = p;
            break;
          }
        }
      }
      if (candidate !== null) {
        activePage = candidate;
        sessionStorage.setItem('selected_page_' + taskType, activePage);
      } else {
        // Only attention pages remain reachable.
        const firstAttention = attentionPages.find((p) => p >= start && p <= end);
        if (firstAttention) {
          activePage = firstAttention;
          sessionStorage.setItem('selected_page_' + taskType, activePage);
        }
      }
    }
  }

  // Header and Progress Bar
  const isAllDone = !!task.is_completed || totalPages <= 0 || completedCount >= totalPages;
  const taskTitle = (window.I18N && window.I18N.lang === 'en' && task.title_en) ? task.title_en : (task.title_ar || '');
  const fillClass = taskType === 'HIFZ_JADID' ? 'fill-green' : (taskType === 'RABT' ? 'fill-blue' : 'fill-purple');

  const rangeHint = window.I18N ? I18N.t('required_range_hint', { start, end }) : `النطاق المطلوب: من صفحة <strong>${start}</strong> إلى <strong>${end}</strong>`;
  const doneBadge = isAllDone
    ? (window.I18N ? I18N.t('all_pages_completed') : '✓ أنجزت جميع صفحات اليوم')
    : (window.I18N ? I18N.t('pages_completed_badge', { count: completedCount, total: totalPages }) : `${completedCount} من ${totalPages} صفحة منجزة`);
  const progressLbl = window.I18N ? I18N.t('daily_recitation_progress') : 'تقدم التلاوة اليومي';
  const chipsTitle = window.I18N ? I18N.t('chips_title_text') : 'اختر صفحة للتلاوة أو تسجيل خطأ:';
  const chipsHint = window.I18N ? I18N.t('chips_hint_text') : 'كل صفحة تُتلى وتُحدد تُسجل كصفحة منجزة بشكل فردي';
  const prayerPlanHtml = renderPrayerPlan(taskType, task, activePage);

  const isMurajaah = taskType === 'MURAJAAH';
  const isRamadanMurajaah = isMurajaah && Boolean(sharedState && sharedState.ramadanMode);
  const isRabt = taskType === 'RABT';
  const isCompactTask = isMurajaah || isRabt;
  const usesPrayerPlan = isMurajaah && !isRamadanMurajaah;
  const ramadanBreakState = isRamadanMurajaah ? getRamadanBreakState(task) : null;
  const ramadanBreakHtml = isRamadanMurajaah ? renderRamadanBreakBanner(task, ramadanBreakState) : '';
  const prayerSessions = usesPrayerPlan ? buildPrayerSessions(task, completedList) : [];
  const activeSession = usesPrayerPlan
    ? (prayerSessions.find((s) => !s.isEmpty && activePage >= s.start && activePage <= s.end)
        || prayerSessions.find((s) => !s.isEmpty)
        || null)
    : null;

  const genericHeaderHtml = `
    <div class="task-page-head">
      <div class="task-page-title-row">
        <div>
          <h2>${taskTitle}</h2>
          <p class="hint">${rangeHint}</p>
        </div>
        <div class="task-page-badge ${isAllDone ? 'green' : 'blue'}">
          ${doneBadge}
        </div>
      </div>
      <div class="progress-wrap">
        <div class="progress-header">
          <span>${progressLbl}</span>
          <span>${percent}%</span>
        </div>
        <div class="progress-bar">
          <div class="progress-fill ${fillClass}" style="width: ${percent}%;"></div>
        </div>
      </div>
    </div>`;

  const headerHtml = isCompactTask
    ? renderMurajaahHeader({ taskType, taskTitle, completedCount, totalPages, percent, isAllDone, fillClass })
    : genericHeaderHtml;

  const rolloverNotice = rolloverNoticeHtml(task);

  const pageHtml = isMurajaah
    ? (isRamadanMurajaah
      ? `
        ${rolloverNotice}
        ${headerHtml}
        ${ramadanBreakHtml}
        <div class="session-pages" id="session-pages">
          <div class="session-pages-head">
            <span class="session-pages-title">🌙 ${esc(window.I18N && window.I18N.lang === 'en' ? 'Ramadan Muraja\'ah Pages' : 'صفحات مراجعة رمضان')}</span>
            <span class="session-pages-count">${completedCount} / ${totalPages}</span>
          </div>
          <div class="session-subgroups" id="task-page-chips"></div>
        </div>
        <div class="recitation-stage is-compact" id="recitation-stage"></div>
        ${renderMurajaahPagesSheet(chipsHint)}
      `
      : `
        ${rolloverNotice}
        ${headerHtml}
        ${renderSessionRail(activePage, prayerSessions)}
        ${renderMurajaahSessionPages(activeSession)}
        <div class="murajaah-plan-main">${prayerPlanHtml}</div>
        <div class="recitation-stage is-compact" id="recitation-stage"></div>
        ${renderMurajaahPlanSheet(prayerPlanHtml)}
        ${renderMurajaahPagesSheet(chipsHint)}
      `)
    : (isRabt
      ? `
        ${rolloverNotice}
        ${headerHtml}
        ${renderCompactRabtPages(completedCount, totalPages)}
        <div class="recitation-stage is-compact" id="recitation-stage"></div>
        ${renderMurajaahPagesSheet(chipsHint)}
      `
      : `
        ${rolloverNotice}
        ${headerHtml}
        ${prayerPlanHtml}
        <div class="recitation-stage" id="recitation-stage"></div>
        <div class="chips-card">
          <div class="chips-title">
            <span>${chipsTitle}</span>
            <small class="hint">${chipsHint}</small>
          </div>
          <div class="page-chips" id="task-page-chips"></div>
        </div>
      `);

  document.body.classList.remove('sheet-open');
  container.innerHTML = pageHtml;

  container.querySelectorAll('.prayer-card:not(:disabled)').forEach((card) => {
    card.addEventListener('click', () => {
      const page = parseInt(card.dataset.page, 10);
      if (!Number.isFinite(page)) return;
      if (card.dataset.locked === '1') {
        showToast(window.I18N && window.I18N.lang === 'en'
          ? '🔒 This session has closed for today and is locked.'
          : '🔒 هذا الورد فات موعده ومقفل لليوم ولا يمكن دخوله.', true);
        return;
      }
      selectTaskPage(taskType, page, card.dataset.sessionDone === '1', true);
    });
  });

  container.querySelectorAll('.session-pill:not(:disabled)').forEach((pill) => {
    pill.addEventListener('click', () => {
      const page = parseInt(pill.dataset.page, 10);
      if (!Number.isFinite(page)) return;
      if (pill.dataset.locked === '1') {
        showToast(window.I18N && window.I18N.lang === 'en'
          ? '🔒 This session has closed for today and is locked.'
          : '🔒 هذا الورد فات موعده ومقفل لليوم ولا يمكن دخوله.', true);
        return;
      }
      selectTaskPage(taskType, page, pill.dataset.sessionDone === '1', true);
    });
  });

  const openPlanBtn = document.getElementById('btn-open-plan');
  if (openPlanBtn) {
    openPlanBtn.addEventListener('click', () => openMurajaahSheet('murajaah-plan-sheet'));
  }
  const openPagesBtn = document.getElementById('btn-open-all-pages');
  if (openPagesBtn) {
    openPagesBtn.addEventListener('click', () => openMurajaahSheet('murajaah-all-pages-sheet'));
  }
  container.querySelectorAll('[data-sheet-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeMurajaahSheet(btn.dataset.sheetClose));
  });
  container.querySelectorAll('.sheet-overlay').forEach((overlay) => {
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeMurajaahSheet(overlay.id);
    });
  });

  if (usesPrayerPlan) {
    scrollSessionRailToActive(document.getElementById('session-rail'));
  }

  renderChipsList(taskType, task, activePage, activeSession);
  renderActivePageStage(taskType, task, activePage);
  if (isRamadanMurajaah) {
    bindRamadanBreakControls();
  }
  if (window.PageNotes) {
    PageNotes.prefetchRange(start, end);
    PageNotes.decorateChips();
  }
}

function getStrongPageMeta(page) {
  const map = (sharedState && sharedState.strongPages) ? sharedState.strongPages : {};
  const entry = map[String(page)] || map[Number(page)] || null;
  if (!entry) return { consecutive_passes: 0, is_starred: false };
  return {
    consecutive_passes: Number(entry.consecutive_passes) || 0,
    is_starred: Boolean(entry.is_starred),
  };
}

function renderChipsList(taskType, task, activePage, activeSession) {
  const completedList = task.completed_pages || [];
  const attentionSet = new Set(((task && task.attention_pages) || []).map(Number));
  const latePrayerSet = new Set(((task && task.late_prayer_pages) || []).map(Number));
  const isRamadanMurajaah = taskType === 'MURAJAAH' && Boolean(sharedState && sharedState.ramadanMode);
  const ramadanBreakState = isRamadanMurajaah ? getRamadanBreakState(task) : null;

  const buildChip = (p) => {
    const isAttention = attentionSet.has(p);
    const isLatePrayer = !isAttention && latePrayerSet.has(p);
    const isDone = !isAttention && !isLatePrayer && completedList.includes(p);
    const isActive = p === activePage;
    const mistakeCount = sharedState.badges[p] || 0;
    const strongMeta = (!isAttention && !isLatePrayer) ? getStrongPageMeta(p) : { consecutive_passes: 0, is_starred: false };
    const lock = (typeof AntiProcrastination !== 'undefined' && !isAttention && !isLatePrayer)
      ? AntiProcrastination.checkPageLock(taskType, p, task)
      : { isLocked: false };
    const isBreakLocked = !isAttention && !isLatePrayer && !isDone && Boolean(ramadanBreakState && ramadanBreakState.inBreak);
    const chipLocked = lock.isLocked || isBreakLocked;

    const lockClass = chipLocked ? 'is-locked' : '';
    const attentionClass = (isAttention || isLatePrayer) ? 'is-attention' : '';
    const starredClass = strongMeta.is_starred ? 'is-starred' : '';
    const isEnChip = window.I18N && window.I18N.lang === 'en';
    const lockTitle = isAttention
      ? ` title="📌 صفحة في العناية الخاصة — لا تُسمّع هنا حتى تُتقن"`
      : (isLatePrayer
        ? ` title="${isEnChip ? '🕌 Moved to Running Late Prayer — complete before Muraja\'ah cycle ends' : '🕌 نُقلت لصلاة المتأخرين — تُكمل قبل نهاية دورة المراجعة'}"`
        : (isBreakLocked
        ? ` title="${esc(isEnChip ? '☕ Locked during 45-minute break' : '☕ مقفلة أثناء الاستراحة (٤٥ دقيقة)')}"`
        : (lock.isLocked
          ? ` title="🔒 فات موعد هذا الورد (${lock.name}) لليوم"`
          : (strongMeta.is_starred
            ? ` title="${isEnChip ? '⭐ Strong Hifz — recording optional' : '⭐ صفحة متقنة — التسجيل اختياري'}"`
            : (strongMeta.consecutive_passes > 0
              ? ` title="${isEnChip ? `First-try pass streak: ${strongMeta.consecutive_passes}/3` : `سلسلة النجاح من أول تسجيل: ${strongMeta.consecutive_passes}/3`}"`
              : '')))));
    const lockBadge = isAttention
      ? '<span class="attention-chip-badge" aria-hidden="true">📌</span>'
      : (isLatePrayer
        ? '<span class="attention-chip-badge" aria-hidden="true">🕌</span>'
        : (isBreakLocked
        ? '<span style="font-size:0.65rem; margin-left:2px;">☕</span>'
        : (lock.isLocked
          ? '<span style="font-size:0.65rem; margin-left:2px;">🔒</span>'
          : (strongMeta.is_starred ? '<span class="strong-chip-star" aria-hidden="true">⭐</span>' : ''))));

    return `
      <button type="button" class="page-chip ${isActive ? 'active' : ''} ${isDone ? 'is-done' : ''} ${lockClass} ${attentionClass} ${starredClass}" data-page="${p}" data-locked="${lock.isLocked ? '1' : '0'}" data-break-locked="${isBreakLocked ? '1' : '0'}" data-attention="${isAttention ? '1' : '0'}"${lockTitle}>
        ${lockBadge}${p}
        ${mistakeCount > 0 ? `<span class="mistake-badge">${mistakeCount}</span>` : ''}
      </button>`;
  };

  const bindChips = (wrap) => {
    if (!wrap) return;
    wrap.querySelectorAll('.page-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pageNum = parseInt(btn.dataset.page, 10);
        if (!Number.isFinite(pageNum)) return;
        if (btn.dataset.attention === '1') {
          selectTaskPage(taskType, pageNum, false, taskType === 'MURAJAAH' || taskType === 'RABT');
          return;
        }
        if (btn.dataset.breakLocked === '1') {
          const st = getRamadanBreakState(task);
          const tStr = formatBreakTimer(st.remainingSec);
          showToast(window.I18N && window.I18N.lang === 'en'
            ? `☕ Break in progress (${tStr} left). Remaining pages unlock when the break ends.`
            : `☕ أنت في فترة استراحة (متبقي ${tStr}). ستُفتح الصفحات المتبقية بعد انتهاء الاستراحة.`, true);
          return;
        }
        if (btn.dataset.locked === '1') {
          const lock = (typeof AntiProcrastination !== 'undefined')
            ? AntiProcrastination.checkPageLock(taskType, pageNum, task)
            : { name: '' };
          showToast(window.I18N && window.I18N.lang === 'en'
            ? `🔒 This slot (${lock.name}) has closed for today.`
            : `🔒 هذا الورد (${lock.name}) فات موعده ومقفل لليوم ولا يمكن دخوله.`, true);
          return;
        }
        selectTaskPage(taskType, pageNum, btn.classList.contains('is-done'),
          taskType === 'MURAJAAH' || taskType === 'RABT');
      });
    });
  };

  const chipsWrap = document.getElementById('task-page-chips');
  if (chipsWrap) {
    let html = '';
    if (taskType === 'MURAJAAH') {
      if (isRamadanMurajaah) {
        let chips = '';
        for (let p = task.start_page; p <= task.end_page; p++) {
          chips += buildChip(p);
        }
        html = `<div class="page-chips page-chips-strip">${chips}</div>`;
      } else if (activeSession && !activeSession.isEmpty) {
        if (activeSession.total > 1 && activeSession.afterCount > 0) {
          const beforeLabel = window.I18N ? I18N.t('session_part_before') : 'قبل الصلاة';
          const afterLabel = window.I18N ? I18N.t('session_part_after') : 'بعد الصلاة';

          let chips = `<span class="session-inline-sep">⛅ ${esc(beforeLabel)} (${activeSession.beforeCompleted}/${activeSession.beforeCount})</span>`;
          for (let p = activeSession.beforeStart; p <= activeSession.beforeEnd; p++) {
            chips += buildChip(p);
          }
          chips += `<span class="session-inline-sep">✨ ${esc(afterLabel)} (${activeSession.afterCompleted}/${activeSession.afterCount})</span>`;
          for (let p = activeSession.afterStart; p <= activeSession.afterEnd; p++) {
            chips += buildChip(p);
          }

          html = `<div class="page-chips page-chips-strip">${chips}</div>`;
        } else {
          const flexLabel = window.I18N ? I18N.t('session_part_flexible') : 'قبل أو بعد الصلاة';
          let chips = `<span class="session-inline-sep">🕌 ${esc(flexLabel)} (${activeSession.completed}/${activeSession.total})</span>`;
          for (let p = activeSession.start; p <= activeSession.end; p++) {
            chips += buildChip(p);
          }
          html = `<div class="page-chips page-chips-strip">${chips}</div>`;
        }
      }
    } else if (taskType === 'RABT') {
      let chips = '';
      for (let p = task.start_page; p <= task.end_page; p++) {
        chips += buildChip(p);
      }
      html = `<div class="page-chips page-chips-strip">${chips}</div>`;
    } else {
      for (let p = task.start_page; p <= task.end_page; p++) {
        html += buildChip(p);
      }
    }

    chipsWrap.innerHTML = html;
    bindChips(chipsWrap);
    if (taskType === 'MURAJAAH' || taskType === 'RABT') {
      scrollChipStripToActive(chipsWrap);
    }
  }

  if (taskType === 'MURAJAAH' || taskType === 'RABT') {
    const allWrap = document.getElementById('all-pages-grid');
    if (allWrap) {
      let html = '';
      for (let p = task.start_page; p <= task.end_page; p++) {
        html += buildChip(p);
      }
      allWrap.innerHTML = html;
      bindChips(allWrap);
    }
  }
  if (isRamadanMurajaah) {
    startRamadanBreakTicker(task);
  }
}

function renderTikrarStage(task) {
  const container = document.getElementById('task-content');
  if (!container) return;

  const activePage = task.start_page;
  const reps = Math.max(0, Math.min(10, parseInt(task.repetition_count, 10) || 0));
  const targetReps = parseInt(task.target_repetitions, 10) || 10;
  const isAllDone = task.is_completed || reps >= targetReps;
  const percent = Math.min(100, Math.round((reps / targetReps) * 100));
  const mistakeCount = sharedState.badges[activePage] || 0;

  const taskTitle = (window.I18N && window.I18N.lang === 'en' && task.title_en) ? task.title_en : (task.title_ar || 'تكرار حفظ الأمس');
  const pageTitle = window.I18N ? I18N.t('stage_page_label', { page: activePage }) : `📖 صفحة ${activePage}`;
  const stageMeta = window.I18N ? I18N.t('stage_meta_tikrar') : 'تثبيت صفحة الأمس عبر مراحل متدرجة قبل الربط';

  const doneBadge = isAllDone
    ? (window.I18N ? I18N.t('tikrar_done_badge') : '✓ أتممت تثبيت صفحة الأمس وانضمت للربط')
    : (window.I18N ? I18N.t('repetition_count_pill', { count: reps, target: targetReps }) : `${reps} / ${targetReps} تكرارات`);

  const progressLbl = window.I18N ? I18N.t('daily_recitation_progress') : 'تقدم التلاوة والتكرار';
  const rangeHint = window.I18N ? I18N.t('task_tikrar_sub') : 'تثبيت صفحة الأمس عبر مراحل متدرجة قبل انتقالها للربط';

  const repTitle = window.I18N ? I18N.t('repetition_count_label', { count: reps, target: targetReps }) : `عدد التكرارات المنجزة: ${reps} من ${targetReps}`;
  const btnAddText = window.I18N ? I18N.t('btn_add_repetition') : 'تلاوة مرة واحدة (+1)';
  const btnAllText = window.I18N ? I18N.t('btn_complete_all_repetitions') : 'إتمام تثبيت الصفحة بالكامل';
  const btnUndoText = window.I18N ? I18N.t('btn_undo_repetition') : 'تراجع عن تكرار (-1)';
  const btnRabtText = window.I18N ? I18N.t('btn_go_to_rabt') : 'الانتقال إلى ورد الربط ←';

  const mushafBtnText = window.I18N ? I18N.t('btn_view_mushaf') : '📖 تصفح المصحف';
  const mistakeBtnText = window.I18N ? I18N.t('btn_open_mistake') : '🔴 سجل خطأ';
  const kbdHintText = window.I18N ? I18N.t('kbd_hints') : '<span>مفاتيح سريعة:</span> <kbd>Enter</kbd> أو <kbd>Space</kbd> للتلاوة (+1) | <kbd>U</kbd> للتراجع | <kbd>M</kbd> لتسجيل خطأ';

  let beadsHtml = '';
  for (let i = 1; i <= targetReps; i++) {
    const isDone = i <= reps;
    beadsHtml += `<div class="repetition-bead ${isDone ? 'done' : ''}" data-rep="${i}">${isDone ? '✓' : i}</div>`;
  }

  const verseSummary = formatPageVerseSummary(activePage, window.I18N && window.I18N.lang === 'en');

  const html = `
    ${rolloverNoticeHtml(task)}
    <div class="murajaah-head compact-task-head tikrar-head">
      <div class="murajaah-head-main">
        <div class="murajaah-head-title">
          <h2>${taskTitle}</h2>
          <span class="murajaah-head-status ${isAllDone ? 'is-done' : ''}">${doneBadge}</span>
        </div>
        <div class="murajaah-head-meta">
          <span>${esc(rangeHint)}</span>
          <strong>${percent}%</strong>
        </div>
      </div>
      <div class="progress-bar">
        <div class="progress-fill fill-amber" style="width: ${percent}%;"></div>
      </div>
    </div>

    <div class="recitation-stage is-compact" id="recitation-stage">
      <div class="stage-top">
        <div class="stage-page-title">
          <span>${pageTitle}</span>
          <span class="task-status ${isAllDone ? 'done' : ''}">
            ${isAllDone ? (window.I18N ? I18N.t('stage_page_recited') : '✓ تمت تلاوتها وانضمت للربط') : `${reps} / ${targetReps}`}
          </span>
        </div>
        ${verseSummary ? `<div class="stage-page-verses">${verseSummary}</div>` : ''}
        <div class="stage-meta">
          ${stageMeta}
        </div>
      </div>

      ${mistakeCount > 0 ? `
        <div class="stage-warning">
          <span>${window.I18N ? I18N.t('stage_warning_mistakes', { count: mistakeCount }) : `⚠ لديك <strong>${mistakeCount}</strong> أخطاء سابقة مسجلة على هذه الصفحة. ركز عليها أثناء التكرار!`}</span>
        </div>
      ` : ''}

      <div class="repetition-tracker">
        <div class="repetition-head">
          <span class="repetition-title">${repTitle}</span>
          <span class="repetition-counter-badge">${reps} / ${targetReps}</span>
        </div>
        <div class="repetition-beads" id="repetition-beads">
          ${beadsHtml}
        </div>
      </div>

      <div class="stage-actions is-sticky" style="margin-top: 1.25rem;">
        ${!isAllDone ? `
          <button type="button" id="btn-add-rep" class="btn btn-repetition-primary">
            ${btnAddText}
          </button>
          <button type="button" id="btn-complete-all-rep" class="btn btn-ghost" style="font-size:0.85rem;">
            ${btnAllText}
          </button>
        ` : `
          <a href="rabt.html" class="btn btn-success">
            ${btnRabtText}
          </a>
        `}

        ${reps > 0 ? `
          <button type="button" id="btn-undo-rep" class="btn btn-warning-outline" title="${btnUndoText}">
            ${btnUndoText}
          </button>
        ` : ''}

        <button type="button" id="btn-focus" class="btn btn-ghost btn-focus-toggle" title="${window.I18N ? I18N.t('focus_mode_title') : 'إخفاء العناصر الجانبية والتركيز على التلاوة'}">
          <span class="focus-enter-label">🎯 ${window.I18N ? I18N.t('focus_mode') : 'وضع التركيز'}</span>
          <span class="focus-exit-label">✅ ${window.I18N ? I18N.t('focus_exit') : 'إنهاء وضع التركيز'}</span>
        </button>

        <button type="button" id="btn-view-mushaf" class="btn-mushaf-view" title="${mushafBtnText}">
          ${mushafBtnText}
        </button>

        <button type="button" id="btn-open-mistake" class="btn btn-danger">
          ${mistakeBtnText}
        </button>
      </div>

      <div class="kbd-hint">
        ${kbdHintText}
      </div>

      <!-- Per-page recall board (notes / anchors / cues) -->
      <div class="page-notes-root" id="page-notes-root"></div>
    </div>
  `;

  container.innerHTML = html;

  // Event handlers
  const addBtn = document.getElementById('btn-add-rep');
  if (addBtn) {
    addBtn.addEventListener('click', async () => {
      addBtn.disabled = true;
      try {
        const res = await API.call('tasks/update_progress.php', {
          method: 'POST',
          body: { task_type: 'TIKRAR_AMS', completed_page: activePage },
          redirectOn401: true,
        });

        if (res.task && (res.task.is_completed || res.task.repetition_count >= targetReps)) {
          if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') {
            AudioEngine.playCelebration();
          }
          showToast(window.I18N ? I18N.t('tikrar_celebration_toast') : 'ما شاء الله! أتممت تثبيت صفحة الأمس بنجاح، وانضمت الآن إلى نطاق الربط مباركاً 🎉');
        } else {
          if (window.AudioEngine && typeof AudioEngine.playSuccess === 'function') {
            AudioEngine.playSuccess();
          }
          const currentRep = res.task ? res.task.repetition_count : (reps + 1);
          showToast(window.I18N ? I18N.t('tikrar_page_recited_toast', { count: currentRep, page: activePage }) : `أحسنت! سُجل التكرار رقم ${currentRep} لصفحة ${activePage} 👏`);
        }

        if (typeof PageAuditor !== 'undefined' && PageAuditor.clearAttempts) {
          PageAuditor.clearAttempts(taskType, activePage);
        }
        await loadSharedData();
        renderTaskPage('TIKRAR_AMS');
      } catch (err) {
        showToast(err.message, true);
        addBtn.disabled = false;
      }
    });
  }

  const allBtn = document.getElementById('btn-complete-all-rep');
  if (allBtn) {
    allBtn.addEventListener('click', async () => {
      allBtn.disabled = true;
      try {
        await API.call('tasks/update_progress.php', {
          method: 'POST',
          body: { task_type: 'TIKRAR_AMS', completed_page: activePage, repetition_count: 10 },
          redirectOn401: true,
        });

        if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') {
          AudioEngine.playCelebration();
        }
        showToast(window.I18N ? I18N.t('tikrar_celebration_toast') : 'ما شاء الله! أتممت تثبيت صفحة الأمس بنجاح، وانضمت الآن إلى نطاق الربط مباركاً 🎉');

        if (typeof PageAuditor !== 'undefined' && PageAuditor.clearAttempts) {
          PageAuditor.clearAttempts(taskType, activePage);
        }
        await loadSharedData();
        renderTaskPage('TIKRAR_AMS');
      } catch (err) {
        showToast(err.message, true);
        allBtn.disabled = false;
      }
    });
  }

  const undoBtn = document.getElementById('btn-undo-rep');
  if (undoBtn) {
    undoBtn.addEventListener('click', async () => {
      undoBtn.disabled = true;
      try {
        await API.call('tasks/undo_progress.php', {
          method: 'POST',
          body: { task_type: 'TIKRAR_AMS', page: activePage, completed_page: activePage },
          redirectOn401: true,
        });

        if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') {
          AudioEngine.playUndo();
        }
        showToast(window.I18N ? I18N.t('tikrar_page_undone_toast', { page: activePage }) : `تم التراجع عن التكرار لصفحة ${activePage}`);

        if (typeof PageAuditor !== 'undefined' && PageAuditor.clearAttempts) {
          PageAuditor.clearAttempts(taskType, activePage);
        }
        await loadSharedData();
        renderTaskPage('TIKRAR_AMS');
      } catch (err) {
        showToast(err.message, true);
        undoBtn.disabled = false;
      }
    });
  }

  const mushafBtn = document.getElementById('btn-view-mushaf');
  if (mushafBtn) {
    mushafBtn.addEventListener('click', () => {
      openMushafModal(activePage);
    });
  }

  const sendAttnBtn = document.getElementById('btn-send-attention');
  if (sendAttnBtn) {
    sendAttnBtn.addEventListener('click', async () => {
      sendAttnBtn.disabled = true;
      await PageAuditor.performEscalation(taskType, activePage, { instant: true });
    });
  }

  const putPrayerBtn = document.getElementById('btn-put-to-prayer');
  if (putPrayerBtn) {
    putPrayerBtn.addEventListener('click', async () => {
      const isEnPut = window.I18N && window.I18N.lang === 'en';
      putPrayerBtn.disabled = true;
      try {
        await API.call('prayer/put_to_prayer.php', {
          method: 'POST',
          body: {
            task_id: task.id,
            page: activePage,
            client_time: typeof AntiProcrastination !== 'undefined' ? AntiProcrastination.getLocalIsoString() : new Date().toISOString(),
          },
          redirectOn401: true,
        });
        showToast(isEnPut ? `🕌 Page ${activePage} moved to Running Late Prayer.` : `🕌 تم نقل صفحة ${activePage} إلى صلاة المتأخرين.`);
        await loadSharedData();
        renderTaskPage(taskType);
      } catch (err) {
        showToast(err.message || (isEnPut ? 'Unable to move page to prayer.' : 'تعذر نقل الصفحة إلى الصلاة.'), true);
        putPrayerBtn.disabled = false;
      }
    });
  }

  const mistakeBtn = document.getElementById('btn-open-mistake');
  if (mistakeBtn) {
    mistakeBtn.addEventListener('click', () => {
      openMistakeModal(activePage);
    });
  }

  if (window.PageNotes) PageNotes.mount(activePage, 'TIKRAR_AMS');

  // On phones the recall board starts collapsed so the repetition controls are
  // visible without a long scroll.
  if (window.matchMedia && window.matchMedia('(max-width: 820px)').matches) {
    let hasPreference = true;
    try {
      hasPreference = localStorage.getItem('rh_page_notes_collapsed') !== null;
    } catch (e) {
      hasPreference = true;
    }
    if (!hasPreference) {
      const pnCard = document.getElementById('pn-card');
      const pnToggle = document.getElementById('pn-toggle');
      if (pnCard && !pnCard.classList.contains('is-collapsed')) {
        pnCard.classList.add('is-collapsed');
        if (pnToggle) pnToggle.setAttribute('aria-expanded', 'false');
      }
    }
  }
}

/* ---------------- 7d. Page Auditor & Reciter for Rabt & Muraja'ah ---------------- */
const StudioRecorderUI = {
  formatTimer(seconds) {
    const sec = Math.max(0, Math.floor(Number(seconds) || 0));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  },

  startWaveform(waveId, stream, isPausedFn, isActiveFn) {
    const waveEl = document.getElementById(waveId);
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || !stream) {
      if (waveEl) waveEl.classList.add('is-css-fallback');
      return { stop() {} };
    }

    let audioCtx = null;
    let analyser = null;
    let rafId = null;

    try {
      audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        audioCtx.resume().catch(() => {});
      }
      const source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      const bins = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!isActiveFn() || !analyser) return;
        const container = document.getElementById(waveId);
        if (container && !isPausedFn()) {
          container.classList.remove('is-css-fallback');
          analyser.getByteFrequencyData(bins);
          const bars = container.querySelectorAll('span');
          const mid = Math.floor(bars.length / 2);
          bars.forEach((bar, idx) => {
            const dist = Math.abs(idx - mid);
            const raw = bins[Math.min(bins.length - 1, dist + 1)] || 0;
            const norm = raw / 255;
            bar.style.height = Math.round(7 + Math.pow(norm, 0.85) * 30) + 'px';
          });
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    } catch (e) {
      if (waveEl) waveEl.classList.add('is-css-fallback');
    }

    return {
      stop() {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        analyser = null;
        if (audioCtx) {
          try {
            if (typeof audioCtx.close === 'function') audioCtx.close();
          } catch (e) {}
          audioCtx = null;
        }
      },
    };
  },

  renderIdleConsole({ topPillsHtml = '', title = '', hint = '', startBtnHtml = '', revealBtnHtml = '' }) {
    return `
      <div class="consolidation-recorder-box studio-ready-card">
        <div class="recorder-state recorder-state-idle" style="align-items: center; text-align: center; width:100%;">
          ${topPillsHtml ? `<div class="studio-card-top-pills">${topPillsHtml}</div>` : ''}
          <div class="studio-idle-mic-orb" aria-hidden="true">🎙️</div>
          ${title ? `<h2 class="studio-ready-title">${esc(title)}</h2>` : ''}
          ${hint ? `<p class="hint studio-ready-hint">${esc(hint)}</p>` : ''}
          <div class="consolidation-actions studio-ready-actions">
            ${startBtnHtml}
            ${revealBtnHtml}
          </div>
        </div>
      </div>`;
  },

  renderActiveConsole({
    paused = false,
    elapsedSeconds = 0,
    maxSeconds = 0,
    limitText = '',
    statusText = '',
    pagePillText = '',
    pauseLabel = '',
    stopLabel = '',
    pauseNote = '',
    stopBtnId = 'btn-stop-record',
  }) {
    const waveBarsHtml = '<span></span>'.repeat(15);
    const isWarnLimit = maxSeconds > 0 && (maxSeconds - elapsedSeconds) <= 15;
    return `
      <div class="consolidation-recorder-box studio-recording-card ${paused ? 'is-paused' : ''}">
        <div class="recorder-state recorder-state-active" style="align-items: center; text-align: center;">
          <div class="studio-card-top-pills">
            <div class="recording-pulse-badge ${paused ? 'is-paused' : ''}" id="stage-recording-badge">
              <span class="recording-dot"></span>
              <span id="stage-recording-status-text">${esc(statusText)}</span>
            </div>
            ${pagePillText ? `<span class="studio-page-pill">${esc(pagePillText)}</span>` : ''}
          </div>

          <div class="studio-timer-console">
            <div class="recording-hero-timer ${paused ? 'is-paused' : ''}${isWarnLimit ? ' is-warning-limit' : ''}" id="stage-recording-timer">${this.formatTimer(elapsedSeconds)}</div>
            ${maxSeconds > 0 ? `<div class="recording-limit-meta${isWarnLimit ? ' is-warning-limit' : ''}" id="stage-recording-limit">${esc(limitText || `⏱️ ${this.formatTimer(maxSeconds)}`)}</div>` : ''}
            <div class="recording-wave-bars is-live-15 ${paused ? 'is-paused' : ''}" id="stage-recording-wave" aria-hidden="true">
              ${waveBarsHtml}
            </div>
          </div>

          <div class="recording-dual-controls">
            <button type="button" class="btn btn-pause-record ${paused ? 'is-resume' : ''}" id="btn-pause-record">
              ${paused ? '▶️' : '⏸️'} <span>${esc(pauseLabel)}</span>
            </button>
            <button type="button" class="btn btn-danger btn-stop-record" id="${esc(stopBtnId)}">
              ⏹️ ${esc(stopLabel)}
            </button>
          </div>
          ${pauseNote ? `<p class="studio-pause-note">🛡️ ${esc(pauseNote)}</p>` : ''}
        </div>
      </div>`;
  },

  updateActiveConsoleDom({ paused, liveLabel, pausedLabel, pauseLabel, resumeLabel }) {
    const card = document.querySelector('.studio-recording-card');
    const badge = document.getElementById('stage-recording-badge');
    const statusText = document.getElementById('stage-recording-status-text');
    const timer = document.getElementById('stage-recording-timer');
    const wave = document.getElementById('stage-recording-wave');
    const pauseBtn = document.getElementById('btn-pause-record');

    if (card) card.classList.toggle('is-paused', paused);
    if (badge) badge.classList.toggle('is-paused', paused);
    if (timer) timer.classList.toggle('is-paused', paused);
    if (statusText) statusText.textContent = paused ? pausedLabel : liveLabel;
    if (wave) {
      wave.classList.toggle('is-paused', paused);
      if (paused) {
        wave.querySelectorAll('span').forEach((s) => { s.style.height = '8px'; });
      }
    }
    if (pauseBtn) {
      pauseBtn.innerHTML = paused ? `▶️ <span>${esc(resumeLabel)}</span>` : `⏸️ <span>${esc(pauseLabel)}</span>`;
      pauseBtn.classList.toggle('is-resume', paused);
    }
  },

  renderPlaybackCard({
    title = '',
    url = null,
    audioId = 'recorded-audio',
    playbackRate = 1,
    speedAttr = 'data-stage-speed',
    extraBadgeHtml = '',
    subActionsHtml = '',
    noticeText = '',
  }) {
    const curRate = Number(playbackRate) || 1;
    const speedControlsHtml = url ? `
      <div class="stage-speed-group" role="group" aria-label="سرعة التشغيل">
        ${[1, 1.25, 1.5].map((r) => `
          <button type="button" class="stage-speed-btn ${curRate === r ? 'active' : ''}" ${speedAttr}="${r}">${r}×</button>
        `).join('')}
      </div>` : '';

    return `
      <div class="consolidation-recorder-box">
        <div class="recorder-state recorder-state-playback">
          <div class="playback-card" style="margin: 0.35rem 0; padding: 0.75rem; border-radius: 14px; background: rgba(15, 118, 110, 0.05); border: 1px solid rgba(15, 118, 110, 0.16);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.45rem; flex-wrap:wrap; gap:0.4rem;">
              <div style="font-size: 0.88rem; font-weight: 700; color: var(--primary, #0f766e); display: flex; align-items: center; gap: 0.35rem;">
                <span>🎙️</span>
                <span>${esc(title)}</span>
              </div>
              <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap;">
                ${speedControlsHtml}
                ${extraBadgeHtml}
              </div>
            </div>
            ${url ? `
              <audio controls class="recorded-audio-player" id="${esc(audioId)}" src="${url}" style="width: 100%; height: 40px;"></audio>
            ` : ''}
            ${subActionsHtml ? `
              <div class="playback-sub-actions" style="margin-top: 0.45rem; display: flex; gap: 0.5rem; flex-wrap: wrap;">
                ${subActionsHtml}
              </div>
            ` : ''}
          </div>
          ${noticeText ? `
            <p class="consolidation-review-notice" style="font-size:0.82rem; margin:0.35rem 0 0;">
              ${esc(noticeText)}
            </p>
          ` : ''}
        </div>
      </div>`;
  },
};
window.StudioRecorderUI = StudioRecorderUI;

const PageAuditor = {
  MAX_RECORDING_SECONDS: 135,
  currentTaskType: null,
  currentPage: null,
  stage: 'idle', // 'idle' | 'recording' | 'audit'
  recording: false,
  recordingPaused: false,
  recordingPending: false,
  autoStoppedAtLimit: false,
  mediaRecorder: null,
  mediaStream: null,
  recordingChunks: [],
  recordingTimerId: null,
  recordingLimitTimerId: null,
  _stopWatchdogId: null,
  _stopFinalized: false,
  _finalizeHandler: null,
  _visibilityBound: false,
  recordingStartTime: 0,
  pausedAccumulatedMs: 0,
  pauseStartedAt: 0,
  recordedAudioUrl: null,
  recordingSession: 0,
  playbackRate: 1,
  audioCtx: null,
  analyserNode: null,
  waveRafId: null,
  quranData: null,
  quranLoading: null,

  hasTimeLimit(taskType) {
    const normalized = String(taskType || this.currentTaskType || '').trim().toUpperCase();
    return normalized === 'RABT' || normalized === 'MURAJAAH';
  },

  clearLimitTimer() {
    if (this.recordingLimitTimerId) {
      clearTimeout(this.recordingLimitTimerId);
      this.recordingLimitTimerId = null;
    }
  },

  scheduleLimitTimer(taskType) {
    this.clearLimitTimer();
    const resolvedTaskType = taskType || this.currentTaskType;
    if (!this.recording || this.recordingPaused || !this.hasTimeLimit(resolvedTaskType)) return;
    const maxMs = this.MAX_RECORDING_SECONDS * 1000;
    const remainingMs = Math.max(0, maxMs - this.getElapsedRecordingMs());
    const session = this.recordingSession;
    this.recordingLimitTimerId = setTimeout(() => {
      this.recordingLimitTimerId = null;
      if (session === this.recordingSession && this.recording && !this.recordingPaused) {
        this.stopRecording(resolvedTaskType, true);
      }
    }, remainingMs);
  },

  ensureVisibilityGuard() {
    if (this._visibilityBound) return;
    this._visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.recording && !this.recordingPaused && this.hasTimeLimit(this.currentTaskType)) {
        if (this.getElapsedRecordingSeconds() >= this.MAX_RECORDING_SECONDS) {
          this.stopRecording(this.currentTaskType, true);
        } else {
          this.scheduleLimitTimer(this.currentTaskType);
        }
      }
    });
  },

  getAttempts(taskType, page) {
    try {
      const today = (typeof rh_today === 'function') ? rh_today() : new Date().toISOString().slice(0, 10);
      const key = `rh_rec_att_${taskType}_${page}_${today}`;
      const val = sessionStorage.getItem(key) || localStorage.getItem(key) || '0';
      return parseInt(val, 10) || 0;
    } catch (e) {
      return 0;
    }
  },

  setAttempts(taskType, page, count) {
    try {
      const today = (typeof rh_today === 'function') ? rh_today() : new Date().toISOString().slice(0, 10);
      const key = `rh_rec_att_${taskType}_${page}_${today}`;
      sessionStorage.setItem(key, String(count));
      localStorage.setItem(key, String(count));
    } catch (e) {}
  },

  clearAttempts(taskType, page) {
    try {
      const today = (typeof rh_today === 'function') ? rh_today() : new Date().toISOString().slice(0, 10);
      const key = `rh_rec_att_${taskType}_${page}_${today}`;
      sessionStorage.removeItem(key);
      localStorage.removeItem(key);
    } catch (e) {}
  },

  shouldEscalate(taskType, page) {
    if (taskType !== 'RABT' && taskType !== 'MURAJAAH') return false;
    return this.getAttempts(taskType, page) >= 2;
  },

  async performEscalation(taskType, page, opts = {}) {
    try {
      const isEn = window.I18N && window.I18N.lang === 'en';
      const isInstant = Boolean(opts && opts.instant);
      showToast(isInstant
        ? (isEn ? `Sending page ${page} to Special Care Center...` : `جاري نقل صفحة ${page} إلى مركز العناية الخاصة...`)
        : (isEn ? `2 recordings used. Transferring page ${page} to Special Care Center...` : `استنفدتَ محاولتي تسجيل. جاري نقل صفحة ${page} إلى مركز العناية الخاصة...`), false);

      const res = await API.call('tasks/escalate_page.php', {
        method: 'POST',
        body: { task_type: taskType, page_number: page }
      });

      this.clearAttempts(taskType, page);
      this.cleanupRecording(true);
      if (window.AudioEngine && typeof AudioEngine.playSuccess === 'function') {
        AudioEngine.playSuccess();
      }
      showToast(res.message_ar || (isEn ? `Page ${page} transferred to Special Care Center 📋` : `تم تحويل صفحة ${page} إلى مركز العناية الخاصة بنجاح 📋`), false);
      await loadSharedData();

      // Find next active non-attention uncompleted page in the task to navigate to
      const task = (sharedState.tasks || []).find((t) => t.task_type === taskType);
      let nextCandidate = null;
      if (task) {
        const completed = task.completed_pages || [];
        const attentionSet = new Set((Array.isArray(task.attention_pages) ? task.attention_pages : []).map(Number));
        attentionSet.add(Number(page));
        nextCandidate = findNextNonAttentionPage(task, page, attentionSet, completed);
        if (nextCandidate === null) {
          nextCandidate = page;
        }
      }
      if (nextCandidate !== null) {
        sessionStorage.setItem('selected_page_' + taskType, nextCandidate);
      }
      renderTaskPage(taskType);
    } catch (err) {
      showToast(err.message || 'تعذر النقل لمركز العناية الخاصة', true);
    }
  },

  async loadQuran() {
    if (this.quranData) return this.quranData;
    if (window.__quranUthmaniCache) {
      this.quranData = window.__quranUthmaniCache;
      return this.quranData;
    }
    if (window.PageNotes && typeof window.PageNotes.loadQuran === 'function') {
      try {
        const data = await window.PageNotes.loadQuran();
        if (data) {
          this.quranData = data;
          window.__quranUthmaniCache = data;
          return data;
        }
      } catch (e) {}
    }
    if (this.quranLoading) return this.quranLoading;
    this.quranLoading = fetch('data/quran-uthmani.json', { credentials: 'same-origin' })
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then((data) => {
        this.quranData = data;
        window.__quranUthmaniCache = data;
        this.quranLoading = null;
        return data;
      })
      .catch((err) => {
        this.quranLoading = null;
        console.error('Failed to load Quran Uthmani text', err);
        return null;
      });
    return this.quranLoading;
  },

  buildVerses(page) {
    const sections = (typeof getPageVerseSections === 'function') ? getPageVerseSections(page) : [];
    const verses = [];
    if (!sections || !sections.length) return verses;
    sections.forEach((sec) => {
      const sId = Number(sec.surahId);
      const sName = (window.I18N && window.I18N.lang === 'en') ? sec.surahNameEn : sec.surahNameAr;
      for (let ayah = Number(sec.fromAyah); ayah <= Number(sec.toAyah); ayah++) {
        let text = '';
        if (this.quranData && this.quranData[String(sId)] && this.quranData[String(sId)][ayah - 1]) {
          text = this.quranData[String(sId)][ayah - 1];
        }
        verses.push({
          page,
          surah: sId,
          ayah,
          surahName: sName,
          text,
          key: `${sId}:${ayah}`,
        });
      }
    });
    return verses;
  },

  isRecordingSupported() {
    return typeof window !== 'undefined'
      && !!window.navigator
      && !!navigator.mediaDevices
      && typeof navigator.mediaDevices.getUserMedia === 'function'
      && typeof MediaRecorder !== 'undefined';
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

  cleanupRecording(revokeAudio = true) {
    this.recordingSession += 1;
    this.stopWaveformVisualizer();
    this.clearLimitTimer();
    if (this._stopWatchdogId) {
      clearTimeout(this._stopWatchdogId);
      this._stopWatchdogId = null;
    }
    this._stopFinalized = false;
    this._finalizeHandler = null;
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
    if (revokeAudio && this.recordedAudioUrl) {
      URL.revokeObjectURL(this.recordedAudioUrl);
      this.recordedAudioUrl = null;
    }
    this.recording = false;
    this.recordingPaused = false;
    this.recordingPending = false;
    this.autoStoppedAtLimit = false;
    this.pausedAccumulatedMs = 0;
    this.pauseStartedAt = 0;
    this.recordingChunks = [];
  },

  startWaveformVisualizer(stream) {
    this.stopWaveformVisualizer();
    this._waveCtrl = StudioRecorderUI.startWaveform(
      'stage-recording-wave',
      stream,
      () => this.recordingPaused,
      () => this.recording
    );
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

  getElapsedRecordingMs() {
    if (!this.recordingStartTime) return 0;
    const endRef = this.recordingPaused ? (this.pauseStartedAt || Date.now()) : Date.now();
    return Math.max(0, endRef - this.recordingStartTime - this.pausedAccumulatedMs);
  },

  getElapsedRecordingSeconds() {
    return Math.max(0, Math.floor(this.getElapsedRecordingMs() / 1000));
  },

  updateRecordingDom() {
    const isEn = window.I18N && window.I18N.lang === 'en';
    StudioRecorderUI.updateActiveConsoleDom({
      paused: this.recordingPaused,
      liveLabel: isEn ? 'Live Recording' : 'جارٍ التسجيل المباشر',
      pausedLabel: isEn ? 'Recording paused' : 'التسجيل متوقف مؤقتاً',
      pauseLabel: isEn ? 'Pause' : 'إيقاف مؤقت',
      resumeLabel: isEn ? 'Resume' : 'متابعة التسجيل',
    });
  },

  togglePauseRecording() {
    if (!this.recording || !this.mediaRecorder) return;
    const isEn = window.I18N && window.I18N.lang === 'en';
    if (!this.supportsPause()) {
      showToast(isEn ? 'Browser does not support pausing audio; stop and re-record if needed.' : 'المتصفح لا يدعم الإيقاف المؤقت لهذا المسجل.', true);
      return;
    }

    try {
      if (this.recordingPaused) {
        if (this.mediaRecorder.state === 'paused') {
          this.mediaRecorder.resume();
        }
        if (this.pauseStartedAt > 0) {
          this.pausedAccumulatedMs += Math.max(0, Date.now() - this.pauseStartedAt);
        }
        this.pauseStartedAt = 0;
        this.recordingPaused = false;
        this.scheduleLimitTimer(this.currentTaskType);
        showToast(isEn ? 'Recording resumed ▶️' : 'تمت متابعة التسجيل في نفس المحاولة ▶️', false);
      } else {
        if (this.mediaRecorder.state === 'recording') {
          this.mediaRecorder.pause();
        }
        this.pauseStartedAt = Date.now();
        this.recordingPaused = true;
        this.clearLimitTimer();
        showToast(isEn ? 'Recording paused ⏸️' : 'تم إيقاف التسجيل مؤقتاً ⏸️', false);
      }
      this.updateRecordingDom();
    } catch (err) {
      showToast(isEn ? 'Could not pause/resume recording.' : 'تعذر الإيقاف المؤقت للتسجيل.', true);
    }
  },

  setPlaybackRate(rate) {
    const num = Number(rate) || 1;
    this.playbackRate = num;
    const player = document.getElementById('stage-recorded-audio');
    if (player) {
      player.playbackRate = num;
    }
    document.querySelectorAll('[data-stage-speed]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.stageSpeed) === num);
    });
  },

  syncPage(taskType, page, isPageDone) {
    this.loadQuran();
    if (this.currentTaskType !== taskType || this.currentPage !== page) {
      this.cleanupRecording(true);
      this.currentTaskType = taskType;
      this.currentPage = page;
      this.stage = isPageDone ? 'audit' : 'idle';
    }
  },

  scrollAuditReveal() {
    requestAnimationFrame(() => {
      setTimeout(() => {
        const pageEl = document.getElementById('stage-page-text');
        if (pageEl && typeof pageEl.scrollIntoView === 'function') {
          try { pageEl.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) {}
        }
      }, 45);
    });
  },

  async startRecording(taskType, page) {
    if (this.recording || this.recordingPending) return;
    this.ensureVisibilityGuard();
    this.currentTaskType = taskType;
    this.currentPage = page;
    if (this.shouldEscalate(taskType, page)) {
      await this.performEscalation(taskType, page);
      return;
    }
    if (!this.isRecordingSupported()) {
      showToast(window.I18N ? I18N.t('page_mic_unsupported') : 'التسجيل الصوتي غير مدعوم في هذا المتصفح. يمكنك كشف الصفحة مباشرة.', true);
      return;
    }
    this.cleanupRecording(true);
    const session = this.recordingSession;
    this.recordingPending = true;
    this.stage = 'recording';
    renderTaskPage(taskType);

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      if (session === this.recordingSession) {
        this.recordingPending = false;
        this.stage = 'idle';
        showToast(window.I18N ? I18N.t('page_mic_permission_denied') : 'تعذر الوصول إلى الميكروفون. يرجى السماح بالإذن أو كشف الصفحة مباشرة.', true);
        renderTaskPage(taskType);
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
        this.stage = 'idle';
        showToast(window.I18N ? I18N.t('page_recorder_init_failed') : 'تعذر تهيئة المسجل الصوتي.', true);
        renderTaskPage(taskType);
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
      showToast(window.I18N ? I18N.t('page_recording_error') : 'حدث خطأ أثناء التسجيل.', true);
      this.cleanupRecording(true);
      this.stage = 'idle';
      renderTaskPage(taskType);
    };

    const finalizeStop = () => {
      if (this._stopFinalized || session !== this.recordingSession) return;
      this._stopFinalized = true;
      if (this._stopWatchdogId) {
        clearTimeout(this._stopWatchdogId);
        this._stopWatchdogId = null;
      }
      this.clearLimitTimer();
      if (this.recordingTimerId) {
        clearInterval(this.recordingTimerId);
        this.recordingTimerId = null;
      }
      this.stopWaveformVisualizer();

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
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
      }
      this.mediaRecorder = null;
      this._finalizeHandler = null;
      this.recording = false;
      this.recordingPaused = false;
      this.pausedAccumulatedMs = 0;
      this.pauseStartedAt = 0;
      this.stage = 'audit';

      const currentAtt = this.getAttempts(taskType, page) || 0;
      this.setAttempts(taskType, page, currentAtt + 1);

      if (this.autoStoppedAtLimit) {
        const isEnStop = window.I18N && window.I18N.lang === 'en';
        showToast(
          isEnStop
            ? '⏱️ 02:15 limit reached — recording stopped automatically to audit with the Mushaf (1 attempt used).'
            : '⏱️ انتهى وقت المحاولة (٠٢:١٥) — تم إيقاف التسجيل تلقائياً للمراجعة والمطابقة (احتُسبت محاولة واحدة).',
          false
        );
      }

      renderTaskPage(taskType);
      this.scrollAuditReveal();

      setTimeout(() => {
        const player = document.getElementById('stage-recorded-audio');
        if (this.recordedAudioUrl && player) {
          player.src = this.recordedAudioUrl;
          player.playbackRate = this.playbackRate || 1;
          try {
            const p = player.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch (e) {}
        }
      }, 50);
    };

    this._stopFinalized = false;
    this._finalizeHandler = finalizeStop;
    recorder.onstop = finalizeStop;

    this.autoStoppedAtLimit = false;
    this.recordingStartTime = Date.now();
    this.pausedAccumulatedMs = 0;
    this.pauseStartedAt = 0;
    this.recordingPaused = false;
    this.recording = true;
    this.startWaveformVisualizer(stream);
    try {
      recorder.start(250);
    } catch (e) {
      stream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
      this.mediaRecorder = null;
      this._finalizeHandler = null;
      this.recording = false;
      this.recordingPaused = false;
      this.stage = 'idle';
      showToast(window.I18N ? I18N.t('page_recording_failed') : 'تعذر بدء التسجيل.', true);
      renderTaskPage(taskType);
      return;
    }

    const maxSec = this.hasTimeLimit(taskType) ? this.MAX_RECORDING_SECONDS : 0;
    if (maxSec > 0) {
      this.scheduleLimitTimer(taskType);
    }
    this.recordingTimerId = setInterval(() => {
      const elapsed = this.getElapsedRecordingSeconds();
      const timerEl = document.getElementById('stage-recording-timer');
      if (timerEl) {
        const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
        const ss = String(elapsed % 60).padStart(2, '0');
        timerEl.textContent = `${mm}:${ss}`;
        if (maxSec > 0) {
          timerEl.classList.toggle('is-warning-limit', (maxSec - elapsed) <= 15);
        }
      }
      if (maxSec > 0) {
        const remaining = Math.max(0, maxSec - elapsed);
        const limitEl = document.getElementById('stage-recording-limit');
        if (limitEl) {
          const isEnTick = window.I18N && window.I18N.lang === 'en';
          const remStr = StudioRecorderUI.formatTimer(remaining);
          const maxStr = StudioRecorderUI.formatTimer(maxSec);
          limitEl.textContent = isEnTick
            ? `⏱️ Limit: ${maxStr} · Remaining: ${remStr}`
            : `⏱️ الحد الأقصى: ${maxStr} · المتبقي: ${remStr}`;
          limitEl.classList.toggle('is-warning-limit', remaining <= 15);
        }
        if (elapsed >= maxSec && this.recording && !this.recordingPaused) {
          this.stopRecording(taskType, true);
        }
      }
    }, 250);
  },

  stopRecording(taskType, isAutoLimit = false) {
    if (!this.recording) return;
    const resolvedTaskType = taskType || this.currentTaskType;
    this.autoStoppedAtLimit = Boolean(isAutoLimit);
    this.stopWaveformVisualizer();
    this.clearLimitTimer();
    if (this.recordingTimerId) {
      clearInterval(this.recordingTimerId);
      this.recordingTimerId = null;
    }
    const session = this.recordingSession;
    if (this._stopWatchdogId) {
      clearTimeout(this._stopWatchdogId);
      this._stopWatchdogId = null;
    }
    const recorder = this.mediaRecorder;
    if (recorder && recorder.state !== 'inactive') {
      this._stopWatchdogId = setTimeout(() => {
        this._stopWatchdogId = null;
        if (!this._stopFinalized && session === this.recordingSession && typeof this._finalizeHandler === 'function') {
          this._finalizeHandler();
        }
      }, 600);
      try {
        recorder.stop();
      } catch (err) {
        if (typeof this._finalizeHandler === 'function') {
          try { this._finalizeHandler(); } catch (e) {}
        }
      }
    } else if (typeof this._finalizeHandler === 'function') {
      try { this._finalizeHandler(); } catch (e) {}
    } else {
      this.recording = false;
      this.recordingPaused = false;
      this.stage = 'audit';
      const page = this.currentPage;
      if (resolvedTaskType && page != null) {
        const currentAtt = this.getAttempts(resolvedTaskType, page) || 0;
        this.setAttempts(resolvedTaskType, page, currentAtt + 1);
      }
      renderTaskPage(resolvedTaskType);
      this.scrollAuditReveal();
    }
  },

  async rerecord(taskType) {
    const page = this.currentPage;
    if (this.shouldEscalate(taskType, page)) {
      await this.performEscalation(taskType, page);
      return;
    }
    this.cleanupRecording(true);
    await this.startRecording(taskType, page);
  },

  revealDirectly(taskType) {
    this.cleanupRecording(true);
    this.stage = 'audit';
    renderTaskPage(taskType);
    this.scrollAuditReveal();
  },

  renderAuditorHtml(taskType, page, isPageDone, isLocked = false) {
    const t = (k, fb) => (window.I18N && typeof I18N.t === 'function' ? (I18N.t(k) !== k ? I18N.t(k) : fb) : fb);

    if (isLocked) {
      return `
        <div class="consolidation-recorder-box" style="border: 1px dashed #cbd5e1; background: #f8fafc;">
          <div class="recorder-state recorder-state-idle" style="align-items: center; text-align: center; padding: 1.1rem 1rem;">
            <div style="font-size:1.8rem; margin-bottom:0.35rem;">🔒</div>
            <p style="color:#475569; font-weight:700; margin:0 0 0.25rem; font-size:0.95rem;">
              ${isPageDone ? 'تم إنجاز هذه الصفحة وأُغلقت جلستها لليوم.' : 'أُغلقت نافذة تلاوة هذه الصفحة لليوم وفق آلة محاربة التسويف.'}
            </p>
            <span class="hint" style="font-size:0.85rem;">لا يمكن تسجيل الصوت أو التعديل بعد انتهاء وقت الجلسة.</span>
          </div>
        </div>`;
    }

    if (this.stage === 'recording') {
      const isEn = window.I18N && window.I18N.lang === 'en';
      const elapsed = this.getElapsedRecordingSeconds();
      const pauseLabel = this.recordingPaused
        ? (isEn ? 'Resume' : 'متابعة التسجيل')
        : (isEn ? 'Pause' : 'إيقاف مؤقت');
      const sections = (typeof getPageVerseSections === 'function') ? getPageVerseSections(page) : [];
      const surahTitle = sections.length
        ? (isEn ? sections[0].surahNameEn : sections[0].surahNameAr)
        : '';
      const pageMetaPill = surahTitle
        ? `${surahTitle} · ${isEn ? `p.${page}` : `ص ${page}`}`
        : (isEn ? `Page ${page}` : `ص ${page}`);

      const maxSec = this.hasTimeLimit(taskType) ? this.MAX_RECORDING_SECONDS : 0;
      const remaining = maxSec > 0 ? Math.max(0, maxSec - elapsed) : 0;
      const limitText = maxSec > 0
        ? (isEn
            ? `⏱️ Limit: ${StudioRecorderUI.formatTimer(maxSec)} · Remaining: ${StudioRecorderUI.formatTimer(remaining)}`
            : `⏱️ الحد الأقصى: ${StudioRecorderUI.formatTimer(maxSec)} · المتبقي: ${StudioRecorderUI.formatTimer(remaining)}`)
        : '';

      return StudioRecorderUI.renderActiveConsole({
        paused: this.recordingPaused,
        elapsedSeconds: elapsed,
        maxSeconds: maxSec,
        limitText,
        statusText: this.recordingPaused ? (isEn ? 'Recording paused' : 'التسجيل متوقف مؤقتاً') : (isEn ? 'Live Recording' : 'جارٍ التسجيل المباشر'),
        pagePillText: pageMetaPill,
        pauseLabel,
        stopLabel: t('page_stop_recording', 'إيقاف ومطابقة المصحف'),
        pauseNote: isEn ? 'Pausing protects your attempt if interrupted.' : 'الإيقاف المؤقت لا يستهلك محاولة جديدة عند الانشغال',
        stopBtnId: 'btn-stop-record',
      });
    }

    if (this.stage === 'idle') {
      const isEn = window.I18N && window.I18N.lang === 'en';
      const att = this.getAttempts(taskType, page);
      let attBadge = '';
      if (att === 0) {
        attBadge = `<span class="studio-att-pill">🎙️ ${esc(isEn ? 'Attempt 1 / 2' : 'المحاولة ١ من ٢')}</span>`;
      } else if (att === 1) {
        attBadge = `<span class="studio-att-pill is-danger">🔴 ${esc(isEn ? 'Final Attempt 2 / 2' : 'المحاولة ٢ من ٢ (الأخيرة)')}</span>`;
      } else {
        attBadge = `<span class="studio-att-pill is-danger">⚠️ ${esc(isEn ? '2 attempts used → Care' : 'استنفدت محاولتين (نقل للعناية)')}</span>`;
      }

      const sections = (typeof getPageVerseSections === 'function') ? getPageVerseSections(page) : [];
      const surahLabel = sections.length
        ? (isEn ? sections[0].surahNameEn : `سورة ${sections[0].surahNameAr}`)
        : '';
      const pagePillText = surahLabel
        ? `${esc(surahLabel)} · ${esc(isEn ? `p.${page}` : `ص ${page}`)}`
        : esc(isEn ? `Page ${page}` : `ص ${page}`);

      const recordBtnHtml = att >= 2
        ? `<button type="button" class="btn btn-warning btn-record-main" id="btn-start-record" style="background:#b45309; border-color:#b45309; color:#fff; font-weight:800; width:100%;">
             📋 نقل لمركز العناية الخاصة والمتابعة (المحاولة 3) ‹
           </button>`
        : `<button type="button" class="btn btn-primary btn-record-main" id="btn-start-record"${this.recordingPending ? ' disabled' : ''}>
             🎙️ ${esc(t('page_start_recording', 'ابدأ تسجيل التلاوة الآن'))} (${att + 1}/2)
           </button>`;

      const revealBtnHtml = `
        <button type="button" class="btn btn-ghost studio-reveal-btn" id="btn-reveal-direct">
          📖 ${esc(t('page_reveal_without_record', 'كشف نص الصفحة مباشرة بدون تسجيل'))}
        </button>`;

      const strongMeta = getStrongPageMeta(page);
      const strongBadgeHtml = strongMeta.is_starred
        ? `<span class="studio-strong-pill">⭐ ${esc(isEn ? 'Strong Hifz (Recording Optional)' : 'صفحة متقنة (التسجيل اختياري)')}</span>`
        : (strongMeta.consecutive_passes > 0
          ? `<span class="studio-streak-pill">⭐ ${strongMeta.consecutive_passes}/3</span>`
          : '');

      return StudioRecorderUI.renderIdleConsole({
        topPillsHtml: `${strongBadgeHtml}${attBadge}<span class="studio-page-pill">${pagePillText}</span>`,
        title: strongMeta.is_starred
          ? (isEn ? 'Strong Page — Recording Optional ⭐' : 'صفحة متقنة — التسجيل اختياري ⭐')
          : (isEn ? 'Recite Page from Memory' : 'تسميع الصفحة غيباً'),
        hint: strongMeta.is_starred
          ? (isEn
              ? 'You passed this page on the 1st recording for 3 consecutive cycles. You can tap Done directly or record if you wish.'
              : 'أتممت هذه الصفحة من أول تسجيل في ٣ دورات متتالية. يمكنك الضغط على إتمام مباشرة أو التسجيل للمراجعة.')
          : (this.hasTimeLimit(taskType)
            ? (isEn
                ? 'Recite from memory (max 02:15 per attempt), then compare with the Mushaf.'
                : 'سمّع من حفظك (الحد الأقصى ٠٢:١٥ للمحاولة) ثم طابق تلاوتك مع المصحف.')
            : t('rabt_recorder_idle_hint', 'سمّع من حفظك ثم أوقف التسجيل لمطابقة تلاوتك مع المصحف الذكي.')),
        startBtnHtml: recordBtnHtml,
        revealBtnHtml,
      });
    }

    // stage === 'audit'
    const att = this.getAttempts(taskType, page);
    const attBadgeAudit = `
      <div style="display:inline-flex; align-items:center; gap:0.35rem; padding:0.2rem 0.7rem; border-radius:999px; font-size:0.8rem; font-weight:700; ${att >= 2 ? 'background:#fee2e2; color:#b91c1c;' : (att === 1 ? 'background:#fef3c7; color:#b45309;' : 'background:#ecfdf5; color:#047857;')}">
        <span>المحاولات المستخدمة: ${att} من 2</span>
      </div>`;

    const rerecordBtnHtml = att >= 2
      ? `<div class="escalation-alert-box" style="margin:0.75rem 0 0.5rem; padding:0.75rem 0.9rem; border-radius:12px; background:#fff1f2; border:1.5px solid #fecdd3; color:#9f1239; font-size:0.88rem; line-height:1.6; text-align:center; width:100%;">
           <strong>⚠️ استنفدتَ محاولتي تسجيل لهذه الصفحة.</strong><br>
           إذا كانت التلاوة ما زالت بها أخطاء، فانقر الزر لنقل الصفحة تلقائياً إلى <strong>مركز العناية الخاصة</strong> والانتقال للصفحة التالية مباشرة لتجنب تضييع الوقت.
         </div>
         <button type="button" class="btn btn-warning" id="btn-rerecord" style="font-weight:800; background:#b45309; border-color:#b45309; color:#fff; padding:0.65rem 1.4rem; border-radius:10px;">
           📋 نقل إلى مركز العناية الخاصة والمتابعة (المحاولة 3) ‹
         </button>`
      : `<button type="button" class="btn btn-ghost btn-sm" id="btn-rerecord" style="font-weight:700;">
           🔄 ${esc(t('page_rerecord', 'إعادة تسجيل التلاوة'))} (${att + 1}/2)
         </button>`;

    const verses = this.buildVerses(page);
    let versesContent = '';
    if (!verses.length) {
      this.loadQuran().then((data) => {
        if (data && document.getElementById('stage-page-text')) {
          const fresh = this.buildVerses(page);
          const el = document.getElementById('stage-page-text');
          if (el && fresh.length) {
            el.innerHTML = fresh.map((v) => `
              <div class="consolidation-ayah" data-surah="${v.surah}" data-ayah="${v.ayah}">
                <div class="consolidation-ayah-ref">${esc(v.surahName)} • ${esc(t('page_ayah_word', 'آية'))} ${v.ayah}</div>
                <p>${esc(v.text || '…')}</p>
              </div>
            `).join('');
          }
        }
      });
      versesContent = `<p class="hint" style="text-align:center; padding:1.5rem 0;">${esc(t('loading_verses', 'جاري تحميل آيات الصفحة…'))}</p>`;
    } else {
      versesContent = verses.map((v) => `
        <div class="consolidation-ayah" data-surah="${v.surah}" data-ayah="${v.ayah}">
          <div class="consolidation-ayah-ref">${esc(v.surahName)} • ${esc(t('page_ayah_word', 'آية'))} ${v.ayah}</div>
          <p>${esc(v.text || '…')}</p>
        </div>
      `).join('');
    }

    const isEnAudit = window.I18N && window.I18N.lang === 'en';
    const autoStopBannerHtml = (this.autoStoppedAtLimit && this.hasTimeLimit(taskType))
      ? `<div class="studio-autostop-banner" role="status">
           <span class="studio-autostop-icon">⏱️</span>
           <div class="studio-autostop-copy">
             <strong>${isEnAudit ? 'Time limit reached (02:15)' : 'انتهى الحد الزمني للمحاولة (٠٢:١٥)'}</strong>
             <span>${isEnAudit
               ? 'Recording stopped automatically so you can listen & audit with the Mushaf without wasting time. Counted as 1 attempt.'
               : 'تم إيقاف التسجيل تلقائياً لعرض المصحف وتلافي إضاعة الوقت في الصفحة، واحتُسبت محاولة واحدة.'}</span>
           </div>
         </div>`
      : '';

    const playbackBoxHtml = StudioRecorderUI.renderPlaybackCard({
      title: t('page_my_recording_label', 'تسجيل تلاوتك:'),
      url: this.recordedAudioUrl,
      audioId: 'stage-recorded-audio',
      playbackRate: this.playbackRate || 1,
      speedAttr: 'data-stage-speed',
      extraBadgeHtml: attBadgeAudit,
      subActionsHtml: rerecordBtnHtml,
      noticeText: isEnAudit
        ? 'Listen to your recording and follow along in the verses below:'
        : 'استمع لتلاوتك وتابع في الآيات أدناه للمراجعة والتدقيق:',
    });

    return `
      ${autoStopBannerHtml}
      ${playbackBoxHtml}

      <!-- Full Mushaf Page Text for Auditing -->
      <div id="stage-page-text" class="consolidation-page-text" dir="rtl" style="margin-top:0.55rem;">
        ${versesContent}
      </div>`;
  },

  bindEvents(taskType, page) {
    const startBtn = document.getElementById('btn-start-record');
    if (startBtn) {
      startBtn.addEventListener('click', () => this.startRecording(taskType, page));
    }

    const pauseBtn = document.getElementById('btn-pause-record');
    if (pauseBtn) {
      pauseBtn.addEventListener('click', () => this.togglePauseRecording());
    }

    const stopBtn = document.getElementById('btn-stop-record');
    if (stopBtn) {
      stopBtn.addEventListener('click', () => this.stopRecording(taskType));
    }

    const revealBtn = document.getElementById('btn-reveal-direct');
    if (revealBtn) {
      revealBtn.addEventListener('click', () => this.revealDirectly(taskType));
    }

    const rerecordBtn = document.getElementById('btn-rerecord');
    if (rerecordBtn) {
      rerecordBtn.addEventListener('click', () => this.rerecord(taskType));
    }

    document.querySelectorAll('[data-stage-speed]').forEach((btn) => {
      btn.addEventListener('click', () => this.setPlaybackRate(btn.dataset.stageSpeed));
    });

    const player = document.getElementById('stage-recorded-audio');
    if (player && this.playbackRate && this.playbackRate !== 1) {
      player.playbackRate = this.playbackRate;
    }
  }
};

function findNextNonAttentionPage(task, activePage, attentionSet, completedList) {
  const start = Number(task.start_page);
  const end = Number(task.end_page);
  for (let p = activePage + 1; p <= end; p++) {
    if (!attentionSet.has(p) && !completedList.includes(p)) return p;
  }
  for (let p = start; p < activePage; p++) {
    if (!attentionSet.has(p) && !completedList.includes(p)) return p;
  }
  for (let p = start; p <= end; p++) {
    if (!attentionSet.has(p)) return p;
  }
  return null;
}

function renderAttentionLockedStage(taskType, task, activePage, attentionSet, completedList) {
  const stage = document.getElementById('recitation-stage');
  if (!stage) return;
  const isEn = window.I18N && window.I18N.lang === 'en';
  const taskTitle = (window.I18N && window.I18N.lang === 'en' && task.title_en)
    ? task.title_en
    : (task.title_ar || (taskType === 'RABT' ? 'الربط' : 'المراجعة'));
  const pageTitle = window.I18N ? I18N.t('stage_page_label', { page: activePage }) : `📖 صفحة ${activePage}`;
  const nextPage = findNextNonAttentionPage(task, activePage, attentionSet, completedList);

  const renderPreview = (list) => {
    if (!list || !list.length) {
      return `<p class="hint" style="text-align:center; padding:1rem 0;">${isEn ? 'Loading page verses…' : 'جاري تحميل آيات الصفحة…'}</p>`;
    }
    return list.map((v) => `
      <div class="consolidation-ayah">
        <div class="consolidation-ayah-ref">${esc(v.surahName)} • ${esc(isEn ? 'Ayah' : 'آية')} ${v.ayah}</div>
        <p>${esc(v.text || '…')}</p>
      </div>`).join('');
  };

  const verses = PageAuditor.buildVerses(activePage);
  stage.innerHTML = `
    <div class="attention-locked-stage">
      <div class="attention-locked-card">
        <div class="attention-locked-icon" aria-hidden="true">📌</div>
        <div class="attention-locked-copy">
          <span class="attention-locked-eyebrow">${isEn ? 'Special Attention Page' : 'صفحة في العناية الخاصة'}</span>
          <h2>${esc(pageTitle)} ${isEn ? 'is in Special Attention' : 'محجوزة الآن لبرنامج الإتقان'}</h2>
          <p>
            ${isEn
              ? 'This page has temporarily left Rabt/Muraja\'ah until it is mastered. Recording and auditing are disabled here. You can open it in Special Attention now, or continue the rest of your daily task.'
              : 'هذه الصفحة خرجت مؤقتاً من الربط/المراجعة حتى تُتقن. لا يمكنك تسجيل التلاوة أو المطابقة هنا الآن. يمكنك فتحها في صفحة العناية والبدء فوراً، أو متابعة بقية وردك اليومي.'}
          </p>
        </div>
      </div>

      <div class="attention-locked-note">
        <span aria-hidden="true">✅</span>
        ${isEn
          ? 'This page does not count against today\'s Tafreet while it is in Special Attention.'
          : 'هذه الصفحة لا تُحتسب عليك في تفريط اليوم ما دامت في العناية، حتى تُتقن وتعود.'}
      </div>

      <div class="attention-locked-actions">
        <a href="attention.html?page=${activePage}" class="btn btn-primary attention-locked-cta">
          📌 ${isEn ? 'Open it in Special Attention' : 'الانتقال إلى الصفحة في العناية'}
        </a>
        ${nextPage !== null ? `
          <button type="button" id="btn-attention-continue" class="btn btn-ghost">
            ↩ ${isEn ? `Continue ${esc(taskTitle)}` : `متابعة ${esc(taskTitle)}`}
          </button>` : ''}
      </div>

      <div class="attention-locked-preview">
        <div class="attention-locked-preview-head">
          <span>📖 ${isEn ? `Page ${activePage}` : `صفحة ${activePage}`}</span>
          <span class="hint">${isEn ? 'Visible for review only — no recording here' : 'للاطلاع فقط — لا تسجيل هنا'}</span>
        </div>
        <div class="consolidation-page-text attention-preview-text" dir="rtl" id="attention-preview-text">
          ${renderPreview(verses)}
        </div>
      </div>
    </div>`;

  if (!verses.length) {
    PageAuditor.loadQuran().then(() => {
      const el = document.getElementById('attention-preview-text');
      if (!el) return;
      const fresh = PageAuditor.buildVerses(activePage);
      if (fresh.length) el.innerHTML = renderPreview(fresh);
    }).catch(() => {});
  }

  const continueBtn = document.getElementById('btn-attention-continue');
  if (continueBtn && nextPage !== null) {
    continueBtn.addEventListener('click', () => {
      selectTaskPage(taskType, nextPage, completedList.includes(nextPage), true);
    });
  }
}

function renderActivePageStage(taskType, task, activePage) {
  const stage = document.getElementById('recitation-stage');
  if (!stage) return;

  const completedList = task.completed_pages || [];
  const attentionSet = new Set(((task && task.attention_pages) || []).map(Number));
  const latePrayerSet = new Set(((task && task.late_prayer_pages) || []).map(Number));
  if (attentionSet.has(Number(activePage))) {
    renderAttentionLockedStage(taskType, task, activePage, attentionSet, completedList);
    return;
  }
  if (latePrayerSet.has(Number(activePage))) {
    const isEnLate = window.I18N && window.I18N.lang === 'en';
    stage.innerHTML = `
      <div class="attention-locked-stage" style="text-align:center; padding:1.6rem 1.1rem;">
        <div style="font-size:2.4rem; margin-bottom:0.5rem;">🕌</div>
        <h3 style="margin:0 0 0.4rem;">${esc(isEnLate ? `Page ${activePage} moved to Running Late Prayer` : `صفحة ${activePage} منقولة إلى صلاة المتأخرين`)}</h3>
        <p class="hint" style="max-width:480px; margin:0 auto 1rem;">
          ${esc(isEnLate
            ? 'You moved this page to Prayer before its deadline. Audit 2 pages off-head and pray 2 rak\'ahs with it before your current Muraja\'ah cycle ends to avoid Tafreet.'
            : 'نقلت هذه الصفحة إلى الصلاة قبل انتهاء وقتها. سمّع صفحتين غيباً وصلِّ بهما ركعتين قبل انتهاء دورة المراجعة الحالية لتفادي يوم التفريط.')}
        </p>
        <a href="prayer.html?tab=late" class="btn btn-primary">
          🕌 ${esc(isEnLate ? 'Open Running Late Prayer' : 'فتح صلاة المتأخرين ←')}
        </a>
      </div>`;
    return;
  }
  const isPageDone = completedList.includes(activePage);
  const mistakeCount = sharedState.badges[activePage] || 0;
  const taskTitle = (window.I18N && window.I18N.lang === 'en' && task.title_en) ? task.title_en : (task.title_ar || '');

  const apmLockState = typeof AntiProcrastination !== 'undefined'
    ? AntiProcrastination.checkPageLock(taskType, activePage, task)
    : { isLocked: false, isGrace: false };

  const isRabtOrMurajaah = taskType === 'RABT' || taskType === 'MURAJAAH';
  const ramadanBreakState = getRamadanBreakState(task);
  if (ramadanBreakState.inBreak && !isPageDone) {
    const isEnBrk = window.I18N && window.I18N.lang === 'en';
    const tStr = formatBreakTimer(ramadanBreakState.remainingSec);
    stage.innerHTML = `
      <div class="ramadan-break-stage-card">
        <div class="ramadan-break-stage-icon" aria-hidden="true">☕🌙</div>
        <h3>${esc(isEnBrk ? `Break Time (${ramadanBreakState.breaksUsed}/${ramadanBreakState.totalBreaks})` : `وقت الاستراحة (${ramadanBreakState.breaksUsed}/${ramadanBreakState.totalBreaks})`)}</h3>
        <p>${esc(isEnBrk
          ? 'Rest and refresh! Remaining pages are locked until the 45-minute break finishes.'
          : 'ارتَح قليلاً ثم واصل المراجعة! الصفحات المتبقية مقفلة حتى انتهاء مدة الاستراحة (٤٥ دقيقة).')}</p>
        <div class="ramadan-break-stage-timer" id="ramadan-stage-break-timer">${esc(tStr)}</div>
        <div class="ramadan-break-stage-actions">
          <button type="button" class="btn btn-ghost ramadan-break-btn" data-ramadan-break-action="skip">${esc(isEnBrk ? 'End this break' : 'إنهاء الاستراحة الحالية')}</button>
          <button type="button" class="btn btn-ghost ramadan-break-btn" data-ramadan-break-action="today">${esc(isEnBrk ? 'Stop breaks for today' : 'إيقاف استراحات اليوم')}</button>
        </div>
        <p class="hint">${esc(isEnBrk ? 'The timer keeps running even if you refresh or close the app, unless you end the break.' : 'المؤقت يستمر حتى لو أغلقت التطبيق أو حدّثته، ما لم تنهِ الاستراحة بنفسك.')}</p>
      </div>`;
    return;
  }
  let auditorHtml = '';
  if (isRabtOrMurajaah) {
    PageAuditor.syncPage(taskType, activePage, isPageDone);
    auditorHtml = PageAuditor.renderAuditorHtml(taskType, activePage, isPageDone, apmLockState.isLocked);
  }

  const pageTitle = window.I18N ? I18N.t('stage_page_label', { page: activePage }) : `📖 صفحة ${activePage}`;
  const isEnStage = window.I18N && window.I18N.lang === 'en';
  const strongStageMeta = isRabtOrMurajaah ? getStrongPageMeta(activePage) : { consecutive_passes: 0, is_starred: false };
  const strongStagePill = strongStageMeta.is_starred
    ? `<span class="strong-star-pill" title="${esc(isEnStage ? 'Strong Hifz — recording optional' : 'صفحة متقنة — التسجيل اختياري')}">⭐ ${isEnStage ? 'Strong' : 'متقنة'}</span>`
    : (strongStageMeta.consecutive_passes > 0
      ? `<span class="strong-streak-pill" title="${esc(isEnStage ? '1st-try pass streak' : 'سلسلة النجاح من أول تسجيل')}">⭐ ${strongStageMeta.consecutive_passes}/3</span>`
      : '');
  const statusPill = (isPageDone
    ? `<span class="task-status done">${window.I18N ? I18N.t('stage_page_recited') : '✓ تمت تلاوتها'}</span>`
    : `<span class="task-status">${window.I18N ? I18N.t('stage_page_pending') : 'بانتظار التلاوة'}</span>`) + strongStagePill;
  const isMurajaah = taskType === 'MURAJAAH';
  const prayerSessions = isMurajaah && !(sharedState && sharedState.ramadanMode)
    ? buildPrayerSessions(task, completedList)
    : [];
  const activePrayer = prayerSessions.find((s) => !s.isEmpty && activePage >= s.start && activePage <= s.end) || null;
  let stageMeta = '';
  if (taskType === 'HIFZ_JADID') {
    stageMeta = window.I18N ? I18N.t('stage_meta_hifz') : 'الحفظ الجديد (صفحة اليوم)';
  } else if (isMurajaah && activePrayer) {
    const isBefore = activePrayer.beforeEnd !== null && activePage <= activePrayer.beforeEnd;
    const partName = isBefore
      ? (window.I18N ? I18N.t('session_part_before') : 'قبل الصلاة')
      : (window.I18N ? I18N.t('session_part_after') : 'بعد الصلاة');
    const pName = prayerSessionName(activePrayer);
    stageMeta = `${pName} · ${partName} · ص ${activePage}`;
  } else {
    stageMeta = window.I18N ? I18N.t('stage_meta_range', { task: taskTitle }) : ('صفحة داخل نطاق ' + taskTitle);
  }

  const completeBtnText = isPageDone
    ? (window.I18N ? I18N.t('btn_complete_page_reconfirm') : '✓ تم إتمام هذه الصفحة (إعادة التأكيد)')
    : (window.I18N ? I18N.t('btn_complete_page_init') : '✓ تمت تلاوة الصفحة (إتمام)');

  const undoBtnText = window.I18N ? I18N.t('btn_undo_page') : '↩ التراجع عن إتمام الصفحة';
  const undoBtnTitle = window.I18N ? I18N.t('btn_undo_page_title') : 'إلغاء وسم هذه الصفحة كمنجزة وإعادتها كصفحة غير متلوة';

  const mushafBtnText = window.I18N ? I18N.t('btn_view_mushaf') : '📖 تصفح المصحف';
  const mistakeBtnText = window.I18N ? I18N.t('btn_open_mistake') : '🔴 سجل خطأ';
  const prevBtnText = window.I18N ? I18N.t('btn_prev_page', { page: activePage - 1 }) : `السابقة (${activePage - 1})`;
  const nextBtnText = window.I18N ? I18N.t('btn_next_page', { page: activePage + 1 }) : `التالية (${activePage + 1})`;
  const kbdHintText = window.I18N ? I18N.t('kbd_hints') : '<span>مفاتيح سريعة:</span> <kbd>→</kbd> <kbd>←</kbd> للتنقل | <kbd>Enter</kbd> للإتمام | <kbd>U</kbd> للتراجع | <kbd>M</kbd> لتسجيل خطأ';

  const isCompactLayout = isMurajaah || taskType === 'RABT';
  const focusLabel = window.I18N ? I18N.t('focus_mode') : 'وضع التركيز';
  const focusExitLabel = window.I18N ? I18N.t('focus_exit') : 'إنهاء وضع التركيز';
  const focusTitle = window.I18N ? I18N.t('focus_mode_title') : 'إخفاء العناصر الجانبية والتركيز على التلاوة';
  const mushafLabel = window.I18N ? I18N.t('murajaah_mushaf_label') : 'تصفح المصحف';
  const mistakeLabel = window.I18N ? I18N.t('murajaah_mistake_label') : 'سجل خطأ';
  const canSendAttention = isRabtOrMurajaah && !attentionSet.has(Number(activePage));
  const canPutToPrayer = isRabtOrMurajaah && !isPageDone && !apmLockState.isLocked && !attentionSet.has(Number(activePage)) && !latePrayerSet.has(Number(activePage));
  const putPrayerText = isEnStage ? '🕌 Put to Prayer' : '🕌 للصلاة';
  const putPrayerTitle = isEnStage ? 'Move this remaining page to Running Late Prayer (before slot locks)' : 'نقل هذه الصفحة لصلاة المتأخرين قبل إغلاق الورد';
  const sendAttnText = window.I18N ? I18N.t('btn_send_attention') : '📌 نقل للعناية';
  const sendAttnShort = window.I18N ? I18N.t('btn_send_attention_short') : 'للعناية';
  const sendAttnTitle = window.I18N ? I18N.t('btn_send_attention_title') : 'نقل الصفحة مباشرة إلى العناية الخاصة دون تسجيل';

  let completeActionHtml = '';
  if (apmLockState.isLocked) {
    const isEn = window.I18N && window.I18N.lang === 'en';
    if (isPageDone) {
      completeActionHtml = `<span class="badge" style="background:#10b981; color:#fff; padding:0.6rem 1.25rem; font-weight:700; border-radius:10px; font-size:0.95rem;">🔒 ✓ منجزة (مقفلة لانتهاء وقت الورد)</span>`;
    } else {
      const lockBtnLabel = isEn ? `Locked (${apmLockState.lockLabel})` : `🔒 الجلسة مقفلة (فات موعد ${apmLockState.lockLabel})`;
      completeActionHtml = `<button type="button" class="btn btn-ghost" disabled style="opacity:0.6; cursor:not-allowed;">${esc(lockBtnLabel)}</button>`;
    }
  } else if (!isPageDone) {
    completeActionHtml = `<button type="button" id="btn-complete-page" class="btn btn-success">${completeBtnText}</button>`;
  } else {
    completeActionHtml = `<div class="stage-done-actions">
       <button type="button" id="btn-undo-page" class="btn btn-warning-outline" title="${undoBtnTitle}">${undoBtnText}</button>
       <button type="button" id="btn-complete-page" class="btn btn-ghost" title="${completeBtnText}">${completeBtnText}</button>
     </div>`;
  }

  let apmBannerHtml = '';
  if (!isPageDone && apmLockState.isLocked) {
    const isEn = window.I18N && window.I18N.lang === 'en';
    apmBannerHtml = `
      <div class="procrastination-lock-card" style="margin: 0.8rem 0; padding: 1rem 1.25rem; border-radius: 14px; background: #fff1f2; border: 1.5px solid #fecdd3; color: #9f1239; text-align: center;">
        <div style="font-size: 1.15rem; font-weight: 800; margin-bottom: 0.35rem;">
          🔒 ${isEn ? `Window Expired for This Session (${esc(apmLockState.lockLabel)})` : `فات موعد هذه الجلسة (${esc(apmLockState.lockLabel)})`}
        </div>
        <p style="margin: 0 0 0.4rem; font-size: 0.92rem; line-height: 1.6;">
          ${isEn ? 'This page is locked for today under the strict Anti-Procrastination rules. It cannot be recited today until tomorrow at 6:00 AM.' : 'أُغلقت نافذة تلاوة هذه الصفحة لليوم وفق آلة محاربة التسويف والانضباط الصارم. لا يمكن إتمامها اليوم حتى موعد الغد الساعة 6:00 ص.'}
        </p>
        <span style="font-size: 0.84rem; opacity: 0.9;">
          ${isEn ? '💡 You can proceed to subsequent open prayer sessions to continue your tasks.' : '💡 يمكنك الانتقال للجلسات المفتوحة التالية لمتابعة وردك اليومي.'}
        </span>
        <div style="margin-top:0.75rem;">
          <button type="button" class="btn btn-primary" id="btn-emergency-restore" style="padding:0.45rem 1.1rem; font-size:0.85rem; font-weight:700; background:#0f766e;">
            🛠️ ${isEn ? 'Accidentally unmarked? Restore today\'s Muraja\'ah' : 'هل ألغيت التحديد بالخطأ؟ استعادة وإصلاح ورد اليوم'}
          </button>
        </div>
      </div>`;
  } else if (!isPageDone && apmLockState.isGrace) {
    const isEn = window.I18N && window.I18N.lang === 'en';
    apmBannerHtml = `
      <div class="procrastination-grace-card" style="margin: 0.6rem 0; padding: 0.65rem 1rem; border-radius: 10px; background: #fef3c7; border: 1px solid #fde68a; color: #92400e; font-size: 0.88rem; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
        <span>⚠️ <strong>${isEn ? 'Active Grace Period:' : 'فترة سماح نشطة:'}</strong> ${isEn ? 'The deadline is approaching!' : 'أوشك موعد الجلسة على الانتهاء!'}</span>
        <span style="font-weight:700; background:#fff; padding:0.15rem 0.5rem; border-radius:6px; border:1px solid #fcd34d;">${isEn ? `${apmLockState.minsRemaining} mins left (locks at ${esc(apmLockState.lockLabel)})` : `متبقي ${apmLockState.minsRemaining} دقيقة (إغلاق ${esc(apmLockState.lockLabel)})`}</span>
      </div>`;
  }

  const fullActionsHtml = `
    <div class="stage-actions is-sticky">
      ${completeActionHtml}

      <button type="button" id="btn-focus" class="btn btn-ghost btn-focus-toggle" title="${focusTitle}">
        <span class="focus-enter-label">🎯 ${focusLabel}</span>
        <span class="focus-exit-label">✅ ${focusExitLabel}</span>
      </button>

      <button type="button" id="btn-view-mushaf" class="btn-mushaf-view" title="${mushafBtnText}">
        ${mushafBtnText}
      </button>

      ${canSendAttention ? `<button type="button" id="btn-send-attention" class="btn btn-ghost" title="${sendAttnTitle}">${sendAttnText}</button>` : ''}
      ${canPutToPrayer ? `<button type="button" id="btn-put-to-prayer" class="btn btn-ghost" title="${esc(putPrayerTitle)}">${esc(putPrayerText)}</button>` : ''}

      <button type="button" id="btn-open-mistake" class="btn btn-danger">
        ${mistakeBtnText}
      </button>

      <div class="stage-nav-group" style="margin-right:auto; display:flex; gap:0.5rem">
        ${activePage > task.start_page ? `<button type="button" id="btn-prev-page" class="btn btn-ghost">${prevBtnText}</button>` : ''}
        ${activePage < task.end_page ? `<button type="button" id="btn-next-page" class="btn btn-ghost">${nextBtnText}</button>` : ''}
      </div>
    </div>`;

  const compactActionsHtml = `
    <div class="stage-actions stage-actions-compact studio-action-dock">
      <div class="stage-nav-complete-row">
        ${activePage > task.start_page ? `<button type="button" id="btn-prev-page" class="btn btn-ghost stage-nav-btn stage-stepper-btn" aria-label="${prevBtnText}" title="${prevBtnText}">‹ ${activePage - 1}</button>` : ''}
        <div class="stage-primary-actions">
          ${completeActionHtml}
        </div>
        ${activePage < task.end_page ? `<button type="button" id="btn-next-page" class="btn btn-ghost stage-nav-btn stage-stepper-btn" aria-label="${nextBtnText}" title="${nextBtnText}">${activePage + 1} ›</button>` : ''}
      </div>
      <div class="stage-secondary-actions ${canSendAttention ? 'is-four' : 'is-three'}">
        <button type="button" id="btn-focus" class="btn btn-ghost btn-focus-toggle stage-icon-btn" title="${focusTitle}" aria-label="${focusTitle}">
          <span class="focus-enter-label">🎯<span class="stage-btn-label"> ${focusLabel}</span></span>
          <span class="focus-exit-label">✅<span class="stage-btn-label"> ${focusExitLabel}</span></span>
        </button>
        <button type="button" id="btn-view-mushaf" class="btn-mushaf-view stage-icon-btn" title="${mushafBtnText}" aria-label="${mushafBtnText}">
          <span class="stage-btn-icon" aria-hidden="true">📖</span><span class="stage-btn-label"> ${mushafLabel}</span>
        </button>
        ${canSendAttention ? `<button type="button" id="btn-send-attention" class="btn btn-ghost stage-icon-btn" title="${sendAttnTitle}" aria-label="${sendAttnTitle}">
          <span class="stage-btn-icon" aria-hidden="true">📌</span><span class="stage-btn-label"> ${sendAttnShort}</span>
        </button>` : ''}
        ${canPutToPrayer ? `<button type="button" id="btn-put-to-prayer" class="btn btn-ghost stage-icon-btn" title="${esc(putPrayerTitle)}" aria-label="${esc(putPrayerTitle)}">
          <span class="stage-btn-icon" aria-hidden="true">🕌</span><span class="stage-btn-label"> ${esc(isEnStage ? 'Prayer' : 'للصلاة')}</span>
        </button>` : ''}
        <button type="button" id="btn-open-mistake" class="btn btn-danger stage-icon-btn" title="${mistakeBtnText}" aria-label="${mistakeBtnText}">
          <span class="stage-btn-icon" aria-hidden="true">🔴</span><span class="stage-btn-label"> ${mistakeLabel}</span>
        </button>
      </div>
    </div>`;

  const actionsHtml = isCompactLayout ? compactActionsHtml : fullActionsHtml;

  const verseSummary = formatPageVerseSummary(activePage, window.I18N && window.I18N.lang === 'en');

  const stageHeaderHtml = isCompactLayout
    ? `
      <div class="stage-compact-top">
        <div class="stage-compact-left">
          <span class="stage-compact-page">${pageTitle}</span>
          ${statusPill}
        </div>
        <div class="stage-compact-meta">${stageMeta}</div>
      </div>`
    : `
      <div class="stage-top">
        <div class="stage-page-title">
          <span>${pageTitle}</span>
          ${statusPill}
        </div>
        ${verseSummary ? `<div class="stage-page-verses">${verseSummary}</div>` : ''}
        <div class="stage-meta">
          ${stageMeta}
        </div>
      </div>`;

  stage.innerHTML = `
    ${stageHeaderHtml}

    ${apmBannerHtml}

    ${mistakeCount > 0 ? `
      <div class="stage-warning">
        <span>${window.I18N ? I18N.t('stage_warning_mistakes', { count: mistakeCount }) : `⚠ لديك <strong>${mistakeCount}</strong> أخطاء سابقة مسجلة على هذه الصفحة. ركز عليها أثناء التلاوة!`}</span>
      </div>
    ` : ''}

    ${isRabtOrMurajaah ? auditorHtml : ''}

    <!-- Per-page recall board (notes / anchors / cues) -->
    <div class="page-notes-root" id="page-notes-root"></div>

    ${actionsHtml}
    <div class="kbd-hint">
      ${kbdHintText}
    </div>
  `;

  if (isRabtOrMurajaah) {
    PageAuditor.bindEvents(taskType, activePage);
  }

  // Action listeners
  const restoreBtn = document.getElementById('btn-emergency-restore');
  if (restoreBtn) {
    restoreBtn.addEventListener('click', async () => {
      restoreBtn.disabled = true;
      restoreBtn.textContent = 'جاري الاستعادة والإصلاح…';
      try {
        const res = await API.call('tasks/restore_today.php', {
          method: 'POST',
          body: { page: activePage },
        });
        showToast(res.message_ar || 'تم إصلاح واستعادة ورد اليوم بنجاح ✓', false);
        if (window.AudioEngine && typeof AudioEngine.playCelebration === 'function') {
          AudioEngine.playCelebration();
        }
        if (typeof PageAuditor !== 'undefined' && PageAuditor.clearAttempts) {
          PageAuditor.clearAttempts(taskType, activePage);
        }
        await loadSharedData();
        renderTaskPage(taskType);
      } catch (e) {
        showToast('تعذر الإصلاح: ' + e.message, true);
        restoreBtn.disabled = false;
      }
    });
  }

  const completeBtn = document.getElementById('btn-complete-page');
  if (completeBtn) {
    completeBtn.addEventListener('click', async () => {
      completeBtn.disabled = true;
      let recordingAttempts = 0;
      if (isRabtOrMurajaah && typeof PageAuditor !== 'undefined') {
        const att = PageAuditor.getAttempts(taskType, activePage);
        const hasRecordedThisPage = Boolean(PageAuditor.recordedAudioUrl && PageAuditor.currentPage === activePage);
        if (att >= 2) {
          recordingAttempts = att;
        } else if (hasRecordedThisPage && att === 1) {
          recordingAttempts = 1;
        } else if (att >= 1) {
          recordingAttempts = att;
        }
      }
      try {
        const res = await API.call('tasks/update_progress.php', {
          method: 'POST',
          body: {
            task_type: taskType,
            completed_page: activePage,
            recording_attempts: recordingAttempts,
            client_time: AntiProcrastination.getLocalIsoString(),
          },
          redirectOn401: true,
        });

        if (res.task && res.task.is_completed) {
          AudioEngine.playCelebration();
          showToast(window.I18N ? I18N.t('task_celebration_toast', { title: taskTitle }) : `🎉 مبارك! تم إنجاز جميع صفحات ${taskTitle} لليوم!`);
        } else {
          AudioEngine.playSuccess();
          showToast(window.I18N ? I18N.t('page_completed_toast', { page: activePage }) : `تم تسجيل إتمام صفحة ${activePage} بنجاح ✓`);
        }

        if (res.strong_page && res.strong_page.just_starred) {
          setTimeout(() => {
            AudioEngine.playCelebration();
            showToast(window.I18N
              ? I18N.t('strong_page_just_starred', { page: activePage })
              : `⭐ مبارك! أتممت صفحة ${activePage} من أول تسجيل ٣ دورات متتالية، وأصبحت صفحة قوية لا يشترط تسجيلها!`);
          }, 900);
        }

        if (res.recovery && res.recovery.just_redeemed) {
          const redeemedTarget = Number(res.recovery.clean_streak_target) || 7;
          setTimeout(() => {
            AudioEngine.playCelebration();
            showToast(`🛡️ إنجاز عظيم! أتممتَ ${redeemedTarget} أيام متتالية دون تفريط، وتم محو يوم تفريط مسجل من رصيدك بنجاح! 🎉`);
          }, 1500);
        }

        if (typeof PageAuditor !== 'undefined' && PageAuditor.clearAttempts) {
          PageAuditor.clearAttempts(taskType, activePage);
        }
        await loadSharedData();

        // Calculate next uncompleted page to display automatically
        const updatedTask = sharedState.tasks.find((t) => t.task_type === taskType) || task;
        const updatedCompleted = (updatedTask.completed_pages || []).slice();
        if (!updatedCompleted.includes(activePage)) {
          updatedCompleted.push(activePage);
        }

        let nextCandidate = null;
        // 1. Search forward after activePage
        for (let p = activePage + 1; p <= updatedTask.end_page; p++) {
          if (!updatedCompleted.includes(p)) {
            nextCandidate = p;
            break;
          }
        }
        // 2. Wrap around to search earlier pages in task range
        if (nextCandidate === null) {
          for (let p = updatedTask.start_page; p < activePage; p++) {
            if (!updatedCompleted.includes(p)) {
              nextCandidate = p;
              break;
            }
          }
        }
        // 3. Fallback if all pages are done
        if (nextCandidate === null) {
          nextCandidate = Math.min(updatedTask.end_page, activePage + 1);
        }

        if (isRabtOrMurajaah) {
          PageAuditor.cleanupRecording(true);
        }
        sessionStorage.setItem('selected_page_' + taskType, nextCandidate);
        sessionStorage.removeItem('view_completed_' + taskType);
        renderTaskPage(taskType);
      } catch (err) {
        showToast(err.message, true);
        completeBtn.disabled = false;
      }
    });
  }

  const undoBtn = document.getElementById('btn-undo-page');
  if (undoBtn) {
    undoBtn.addEventListener('click', async () => {
      undoBtn.disabled = true;
      undoBtn.textContent = window.I18N ? I18N.t('undo_in_progress') : 'جاري التراجع…';
      try {
        await API.call('tasks/undo_progress.php', {
          method: 'POST',
          body: {
            task_type: taskType,
            page: activePage,
            completed_page: activePage,
            client_time: AntiProcrastination.getLocalIsoString(),
          },
          redirectOn401: true,
        });

        if (window.AudioEngine && typeof AudioEngine.playUndo === 'function') {
          AudioEngine.playUndo();
        }
        showToast(window.I18N ? I18N.t('page_undone_toast', { page: activePage }) : `تم التراجع عن إتمام صفحة ${activePage} بنجاح ↩`);

        if (isRabtOrMurajaah) {
          PageAuditor.cleanupRecording(true);
        }
        sessionStorage.setItem('selected_page_' + taskType, activePage);
        sessionStorage.removeItem('view_completed_' + taskType);
        if (typeof PageAuditor !== 'undefined' && PageAuditor.clearAttempts) {
          PageAuditor.clearAttempts(taskType, activePage);
        }
        await loadSharedData();
        renderTaskPage(taskType);
      } catch (err) {
        showToast(err.message, true);
        undoBtn.disabled = false;
        undoBtn.textContent = undoBtnText;
      }
    });
  }

  const mushafBtn = document.getElementById('btn-view-mushaf');
  if (mushafBtn) {
    mushafBtn.addEventListener('click', () => {
      openMushafModal(activePage);
    });
  }

  const sendAttnBtn = document.getElementById('btn-send-attention');
  if (sendAttnBtn) {
    sendAttnBtn.addEventListener('click', async () => {
      sendAttnBtn.disabled = true;
      await PageAuditor.performEscalation(taskType, activePage, { instant: true });
    });
  }

  const putPrayerBtn = document.getElementById('btn-put-to-prayer');
  if (putPrayerBtn) {
    putPrayerBtn.addEventListener('click', async () => {
      const isEnPut = window.I18N && window.I18N.lang === 'en';
      putPrayerBtn.disabled = true;
      try {
        await API.call('prayer/put_to_prayer.php', {
          method: 'POST',
          body: {
            task_id: task.id,
            page: activePage,
            client_time: typeof AntiProcrastination !== 'undefined' ? AntiProcrastination.getLocalIsoString() : new Date().toISOString(),
          },
          redirectOn401: true,
        });
        showToast(isEnPut ? `🕌 Page ${activePage} moved to Running Late Prayer.` : `🕌 تم نقل صفحة ${activePage} إلى صلاة المتأخرين.`);
        await loadSharedData();
        renderTaskPage(taskType);
      } catch (err) {
        showToast(err.message || (isEnPut ? 'Unable to move page to prayer.' : 'تعذر نقل الصفحة إلى الصلاة.'), true);
        putPrayerBtn.disabled = false;
      }
    });
  }

  const mistakeBtn = document.getElementById('btn-open-mistake');
  if (mistakeBtn) {
    mistakeBtn.addEventListener('click', () => {
      openMistakeModal(activePage);
    });
  }

  const prevBtn = document.getElementById('btn-prev-page');
  if (prevBtn) {
    prevBtn.addEventListener('click', () => {
      const targetP = activePage - 1;
      if (typeof AntiProcrastination !== 'undefined') {
        const lock = AntiProcrastination.checkPageLock(taskType, targetP, task);
        if (lock.isLocked) {
          showToast(`🔒 هذا الورد (${lock.name}) فات وقته ومقفل لليوم ولا يمكن الانتقال إليه.`, true);
          return;
        }
      }
      if (isRabtOrMurajaah) {
        PageAuditor.cleanupRecording(true);
      }
      sessionStorage.setItem('selected_page_' + taskType, targetP);
      sessionStorage.setItem('view_completed_' + taskType, '1');
      renderTaskPage(taskType);
    });
  }

  const nextBtn = document.getElementById('btn-next-page');
  if (nextBtn) {
    nextBtn.addEventListener('click', () => {
      const targetP = activePage + 1;
      if (typeof AntiProcrastination !== 'undefined') {
        const lock = AntiProcrastination.checkPageLock(taskType, targetP, task);
        if (lock.isLocked) {
          showToast(`🔒 هذا الورد (${lock.name}) فات وقته ومقفل لليوم ولا يمكن الانتقال إليه.`, true);
          return;
        }
      }
      if (isRabtOrMurajaah) {
        PageAuditor.cleanupRecording(true);
      }
      sessionStorage.setItem('selected_page_' + taskType, targetP);
      sessionStorage.setItem('view_completed_' + taskType, '1');
      renderTaskPage(taskType);
    });
  }

  if (window.PageNotes) PageNotes.mount(activePage, taskType);

  // On phones/tablets, keep the recall board collapsed until the user opens it.
  // An explicit saved preference always wins.
  if (isCompactLayout && window.matchMedia && window.matchMedia('(max-width: 820px)').matches) {
    let hasPreference = true;
    try {
      hasPreference = localStorage.getItem('rh_page_notes_collapsed') !== null;
    } catch (e) {
      hasPreference = true;
    }
    if (!hasPreference) {
      const pnCard = document.getElementById('pn-card');
      const pnToggle = document.getElementById('pn-toggle');
      if (pnCard && !pnCard.classList.contains('is-collapsed')) {
        pnCard.classList.add('is-collapsed');
        if (pnToggle) pnToggle.setAttribute('aria-expanded', 'false');
      }
    }
  }
}

/* ---------------- 8. Mistake Logging Modal (Shared) ---------------- */

let modalActivePage = 1;
let modalSelectedTag = 'AYAH_MISTAKE';
let modalSeverity = 1;
let mistakeSuggestToken = 0;
let mistakePreviewToken = 0;

const MISTAKE_TYPE_HINTS = {
  AYAH_MISTAKE: 'mistake_type_hint_ayah',
  TRANSITION_FAILURE: 'mistake_type_hint_transition',
  MUTASHABIHAT: 'mistake_type_hint_mutashabihat',
};

/**
 * The three real categories. Nothing is hidden: a normal log can be any of
 * them, and the 🔗 icon simply opens the modal on TRANSITION_FAILURE.
 */
function setMistakeTag(type) {
  if (!Object.prototype.hasOwnProperty.call(MISTAKE_TYPE_HINTS, type)) {
    type = 'AYAH_MISTAKE';
  }
  modalSelectedTag = type;

  document.querySelectorAll('#mistake-tags .tag-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.type === type);
  });

  const hint = document.getElementById('mistake-type-hint');
  if (hint) {
    hint.textContent = window.I18N
      ? I18N.t(MISTAKE_TYPE_HINTS[type])
      : (type === 'TRANSITION_FAILURE'
          ? 'نسيت أي آية تأتي بعد هذه الآية — اربط الآيتين وكررهما معاً.'
          : type === 'MUTASHABIHAT'
            ? 'خلطت هذه الآية بآية تشبهها — اختر الآية المشتبهة وكررهما معاً.'
            : 'أي تعثر داخل الآية (لفظ أو تشكيل أو وقف) — ستُعلَّم هذه الآية للتدريب.');
  }

  applyMistakePairUI();
  if (type === 'MUTASHABIHAT') refreshMistakeSuggestions(true);
}

const SURAHS_LIST = [
  { id: 1, name: "الفاتحة", ayahs: 7 },
  { id: 2, name: "البقرة", ayahs: 286 },
  { id: 3, name: "آل عمران", ayahs: 200 },
  { id: 4, name: "النساء", ayahs: 176 },
  { id: 5, name: "المائدة", ayahs: 120 },
  { id: 6, name: "الأنعام", ayahs: 165 },
  { id: 7, name: "الأعراف", ayahs: 206 },
  { id: 8, name: "الأنفال", ayahs: 75 },
  { id: 9, name: "التوبة", ayahs: 129 },
  { id: 10, name: "يونس", ayahs: 109 },
  { id: 11, name: "هود", ayahs: 123 },
  { id: 12, name: "يوسف", ayahs: 111 },
  { id: 13, name: "الرعد", ayahs: 43 },
  { id: 14, name: "إبراهيم", ayahs: 52 },
  { id: 15, name: "الحجر", ayahs: 99 },
  { id: 16, name: "النحل", ayahs: 128 },
  { id: 17, name: "الإسراء", ayahs: 111 },
  { id: 18, name: "الكهف", ayahs: 110 },
  { id: 19, name: "مريم", ayahs: 98 },
  { id: 20, name: "طه", ayahs: 135 },
  { id: 21, name: "الأنبياء", ayahs: 112 },
  { id: 22, name: "الحج", ayahs: 78 },
  { id: 23, name: "المؤمنون", ayahs: 118 },
  { id: 24, name: "النور", ayahs: 64 },
  { id: 25, name: "الفرقان", ayahs: 77 },
  { id: 26, name: "الشعراء", ayahs: 227 },
  { id: 27, name: "النمل", ayahs: 93 },
  { id: 28, name: "القصص", ayahs: 88 },
  { id: 29, name: "العنكبوت", ayahs: 69 },
  { id: 30, name: "الروم", ayahs: 60 },
  { id: 31, name: "لقمان", ayahs: 34 },
  { id: 32, name: "السجدة", ayahs: 30 },
  { id: 33, name: "الأحزاب", ayahs: 73 },
  { id: 34, name: "سبأ", ayahs: 54 },
  { id: 35, name: "فاطر", ayahs: 45 },
  { id: 36, name: "يس", ayahs: 83 },
  { id: 37, name: "الصافات", ayahs: 182 },
  { id: 38, name: "ص", ayahs: 88 },
  { id: 39, name: "الزمر", ayahs: 75 },
  { id: 40, name: "غافر", ayahs: 85 },
  { id: 41, name: "فصلت", ayahs: 54 },
  { id: 42, name: "الشورى", ayahs: 53 },
  { id: 43, name: "الزخرف", ayahs: 89 },
  { id: 44, name: "الدخان", ayahs: 59 },
  { id: 45, name: "الجاثية", ayahs: 37 },
  { id: 46, name: "الأحقاف", ayahs: 35 },
  { id: 47, name: "محمد", ayahs: 38 },
  { id: 48, name: "الفتح", ayahs: 29 },
  { id: 49, name: "الحجرات", ayahs: 18 },
  { id: 50, name: "ق", ayahs: 45 },
  { id: 51, name: "الذاريات", ayahs: 60 },
  { id: 52, name: "الطور", ayahs: 49 },
  { id: 53, name: "النجم", ayahs: 62 },
  { id: 54, name: "القمر", ayahs: 55 },
  { id: 55, name: "الرحمن", ayahs: 78 },
  { id: 56, name: "الواقعة", ayahs: 96 },
  { id: 57, name: "الحديد", ayahs: 29 },
  { id: 58, name: "المجادلة", ayahs: 22 },
  { id: 59, name: "الحشر", ayahs: 24 },
  { id: 60, name: "الممتحنة", ayahs: 13 },
  { id: 61, name: "الصف", ayahs: 14 },
  { id: 62, name: "الجمعة", ayahs: 11 },
  { id: 63, name: "المنافقون", ayahs: 11 },
  { id: 64, name: "التغابن", ayahs: 18 },
  { id: 65, name: "الطلاق", ayahs: 12 },
  { id: 66, name: "التحريم", ayahs: 12 },
  { id: 67, name: "الملك", ayahs: 30 },
  { id: 68, name: "القلم", ayahs: 52 },
  { id: 69, name: "الحاقة", ayahs: 52 },
  { id: 70, name: "المعارج", ayahs: 44 },
  { id: 71, name: "نوح", ayahs: 28 },
  { id: 72, name: "الجن", ayahs: 28 },
  { id: 73, name: "المزمل", ayahs: 20 },
  { id: 74, name: "المدثر", ayahs: 56 },
  { id: 75, name: "القيامة", ayahs: 40 },
  { id: 76, name: "الإنسان", ayahs: 31 },
  { id: 77, name: "المرسلات", ayahs: 50 },
  { id: 78, name: "النبأ", ayahs: 40 },
  { id: 79, name: "النازعات", ayahs: 46 },
  { id: 80, name: "عبس", ayahs: 42 },
  { id: 81, name: "التكوير", ayahs: 29 },
  { id: 82, name: "الانفطار", ayahs: 19 },
  { id: 83, name: "المطففين", ayahs: 36 },
  { id: 84, name: "الانشقاق", ayahs: 25 },
  { id: 85, name: "البروج", ayahs: 22 },
  { id: 86, name: "الطارق", ayahs: 17 },
  { id: 87, name: "الأعلى", ayahs: 19 },
  { id: 88, name: "الغاشية", ayahs: 26 },
  { id: 89, name: "الفجر", ayahs: 30 },
  { id: 90, name: "البلد", ayahs: 20 },
  { id: 91, name: "الشمس", ayahs: 15 },
  { id: 92, name: "الليل", ayahs: 21 },
  { id: 93, name: "الضحى", ayahs: 11 },
  { id: 94, name: "الشرح", ayahs: 8 },
  { id: 95, name: "التين", ayahs: 8 },
  { id: 96, name: "العلق", ayahs: 19 },
  { id: 97, name: "القدر", ayahs: 5 },
  { id: 98, name: "البينة", ayahs: 8 },
  { id: 99, name: "الزلزلة", ayahs: 8 },
  { id: 100, name: "العاديات", ayahs: 11 },
  { id: 101, name: "القارعة", ayahs: 11 },
  { id: 102, name: "التكاثر", ayahs: 8 },
  { id: 103, name: "العصر", ayahs: 3 },
  { id: 104, name: "الهمزة", ayahs: 9 },
  { id: 105, name: "الفيل", ayahs: 5 },
  { id: 106, name: "قريش", ayahs: 4 },
  { id: 107, name: "الماعون", ayahs: 7 },
  { id: 108, name: "الكوثر", ayahs: 3 },
  { id: 109, name: "الكافرون", ayahs: 6 },
  { id: 110, name: "النصر", ayahs: 3 },
  { id: 111, name: "المسد", ayahs: 5 },
  { id: 112, name: "الإخلاص", ayahs: 4 },
  { id: 113, name: "الفلق", ayahs: 5 },
  { id: 114, name: "الناس", ayahs: 6 },
];

// Precomputed 604-page verse ranges for Madinah Mushaf (0 errors, 6236 ayahs)
const MADINAH_PAGE_VERSES = [[[1,1,7]],[[2,1,5]],[[2,6,16]],[[2,17,24]],[[2,25,29]],[[2,30,37]],[[2,38,48]],[[2,49,57]],[[2,58,61]],[[2,62,69]],[[2,70,76]],[[2,77,83]],[[2,84,88]],[[2,89,93]],[[2,94,101]],[[2,102,105]],[[2,106,112]],[[2,113,119]],[[2,120,126]],[[2,127,134]],[[2,135,141]],[[2,142,145]],[[2,146,153]],[[2,154,163]],[[2,164,169]],[[2,170,176]],[[2,177,181]],[[2,182,186]],[[2,187,190]],[[2,191,196]],[[2,197,202]],[[2,203,210]],[[2,211,215]],[[2,216,219]],[[2,220,224]],[[2,225,230]],[[2,231,233]],[[2,234,237]],[[2,238,245]],[[2,246,248]],[[2,249,252]],[[2,253,256]],[[2,257,259]],[[2,260,264]],[[2,265,269]],[[2,270,274]],[[2,275,281]],[[2,282,282]],[[2,283,286]],[[3,1,9]],[[3,10,15]],[[3,16,22]],[[3,23,29]],[[3,30,37]],[[3,38,45]],[[3,46,52]],[[3,53,61]],[[3,62,70]],[[3,71,77]],[[3,78,83]],[[3,84,91]],[[3,92,100]],[[3,101,108]],[[3,109,115]],[[3,116,121]],[[3,122,132]],[[3,133,140]],[[3,141,148]],[[3,149,153]],[[3,154,157]],[[3,158,165]],[[3,166,173]],[[3,174,180]],[[3,181,186]],[[3,187,194]],[[3,195,200]],[[4,1,6]],[[4,7,11]],[[4,12,14]],[[4,15,19]],[[4,20,23]],[[4,24,26]],[[4,27,33]],[[4,34,37]],[[4,38,44]],[[4,45,51]],[[4,52,59]],[[4,60,65]],[[4,66,74]],[[4,75,79]],[[4,80,86]],[[4,87,91]],[[4,92,94]],[[4,95,101]],[[4,102,105]],[[4,106,113]],[[4,114,121]],[[4,122,127]],[[4,128,134]],[[4,135,140]],[[4,141,147]],[[4,148,154]],[[4,155,162]],[[4,163,170]],[[4,171,175]],[[4,176,176],[5,1,2]],[[5,3,5]],[[5,6,9]],[[5,10,13]],[[5,14,17]],[[5,18,23]],[[5,24,31]],[[5,32,36]],[[5,37,41]],[[5,42,45]],[[5,46,50]],[[5,51,57]],[[5,58,64]],[[5,65,70]],[[5,71,76]],[[5,77,82]],[[5,83,89]],[[5,90,95]],[[5,96,103]],[[5,104,108]],[[5,109,113]],[[5,114,120]],[[6,1,8]],[[6,9,18]],[[6,19,27]],[[6,28,35]],[[6,36,44]],[[6,45,52]],[[6,53,59]],[[6,60,68]],[[6,69,73]],[[6,74,81]],[[6,82,90]],[[6,91,94]],[[6,95,101]],[[6,102,110]],[[6,111,118]],[[6,119,124]],[[6,125,131]],[[6,132,137]],[[6,138,142]],[[6,143,146]],[[6,147,151]],[[6,152,157]],[[6,158,165]],[[7,1,11]],[[7,12,22]],[[7,23,30]],[[7,31,37]],[[7,38,43]],[[7,44,51]],[[7,52,57]],[[7,58,67]],[[7,68,73]],[[7,74,81]],[[7,82,87]],[[7,88,95]],[[7,96,104]],[[7,105,120]],[[7,121,130]],[[7,131,137]],[[7,138,143]],[[7,144,149]],[[7,150,155]],[[7,156,159]],[[7,160,163]],[[7,164,170]],[[7,171,178]],[[7,179,187]],[[7,188,195]],[[7,196,206]],[[8,1,8]],[[8,9,16]],[[8,17,25]],[[8,26,33]],[[8,34,40]],[[8,41,45]],[[8,46,52]],[[8,53,61]],[[8,62,69]],[[8,70,75]],[[9,1,6]],[[9,7,13]],[[9,14,20]],[[9,21,26]],[[9,27,31]],[[9,32,36]],[[9,37,40]],[[9,41,47]],[[9,48,54]],[[9,55,61]],[[9,62,68]],[[9,69,72]],[[9,73,79]],[[9,80,86]],[[9,87,93]],[[9,94,99]],[[9,100,106]],[[9,107,111]],[[9,112,117]],[[9,118,122]],[[9,123,129]],[[10,1,6]],[[10,7,14]],[[10,15,20]],[[10,21,25]],[[10,26,33]],[[10,34,42]],[[10,43,53]],[[10,54,61]],[[10,62,70]],[[10,71,78]],[[10,79,88]],[[10,89,97]],[[10,98,106]],[[10,107,109],[11,1,5]],[[11,6,12]],[[11,13,19]],[[11,20,28]],[[11,29,37]],[[11,38,45]],[[11,46,53]],[[11,54,62]],[[11,63,71]],[[11,72,81]],[[11,82,88]],[[11,89,97]],[[11,98,108]],[[11,109,117]],[[11,118,123],[12,1,4]],[[12,5,14]],[[12,15,22]],[[12,23,30]],[[12,31,37]],[[12,38,43]],[[12,44,52]],[[12,53,63]],[[12,64,69]],[[12,70,78]],[[12,79,86]],[[12,87,95]],[[12,96,103]],[[12,104,111]],[[13,1,5]],[[13,6,13]],[[13,14,18]],[[13,19,28]],[[13,29,34]],[[13,35,42]],[[13,43,43],[14,1,5]],[[14,6,10]],[[14,11,18]],[[14,19,24]],[[14,25,33]],[[14,34,42]],[[14,43,52]],[[15,1,15]],[[15,16,31]],[[15,32,51]],[[15,52,70]],[[15,71,90]],[[15,91,99],[16,1,6]],[[16,7,14]],[[16,15,26]],[[16,27,34]],[[16,35,42]],[[16,43,54]],[[16,55,64]],[[16,65,72]],[[16,73,79]],[[16,80,87]],[[16,88,93]],[[16,94,102]],[[16,103,110]],[[16,111,118]],[[16,119,128]],[[17,1,7]],[[17,8,17]],[[17,18,27]],[[17,28,38]],[[17,39,49]],[[17,50,58]],[[17,59,66]],[[17,67,75]],[[17,76,86]],[[17,87,96]],[[17,97,104]],[[17,105,111],[18,1,4]],[[18,5,15]],[[18,16,20]],[[18,21,27]],[[18,28,34]],[[18,35,45]],[[18,46,53]],[[18,54,61]],[[18,62,74]],[[18,75,83]],[[18,84,97]],[[18,98,110]],[[19,1,11]],[[19,12,25]],[[19,26,38]],[[19,39,51]],[[19,52,64]],[[19,65,76]],[[19,77,95]],[[19,96,98],[20,1,12]],[[20,13,37]],[[20,38,51]],[[20,52,64]],[[20,65,76]],[[20,77,87]],[[20,88,98]],[[20,99,113]],[[20,114,125]],[[20,126,135]],[[21,1,10]],[[21,11,24]],[[21,25,35]],[[21,36,44]],[[21,45,57]],[[21,58,72]],[[21,73,81]],[[21,82,90]],[[21,91,101]],[[21,102,112]],[[22,1,5]],[[22,6,15]],[[22,16,23]],[[22,24,30]],[[22,31,38]],[[22,39,46]],[[22,47,55]],[[22,56,64]],[[22,65,72]],[[22,73,78]],[[23,1,17]],[[23,18,27]],[[23,28,42]],[[23,43,59]],[[23,60,74]],[[23,75,89]],[[23,90,104]],[[23,105,118]],[[24,1,10]],[[24,11,20]],[[24,21,27]],[[24,28,31]],[[24,32,36]],[[24,37,43]],[[24,44,53]],[[24,54,58]],[[24,59,61]],[[24,62,64],[25,1,2]],[[25,3,11]],[[25,12,20]],[[25,21,32]],[[25,33,43]],[[25,44,55]],[[25,56,67]],[[25,68,77]],[[26,1,19]],[[26,20,39]],[[26,40,60]],[[26,61,83]],[[26,84,111]],[[26,112,136]],[[26,137,159]],[[26,160,183]],[[26,184,206]],[[26,207,227]],[[27,1,13]],[[27,14,22]],[[27,23,35]],[[27,36,44]],[[27,45,55]],[[27,56,63]],[[27,64,76]],[[27,77,88]],[[27,89,93],[28,1,5]],[[28,6,13]],[[28,14,21]],[[28,22,28]],[[28,29,35]],[[28,36,43]],[[28,44,50]],[[28,51,59]],[[28,60,70]],[[28,71,77]],[[28,78,84]],[[28,85,88],[29,1,6]],[[29,7,14]],[[29,15,23]],[[29,24,30]],[[29,31,38]],[[29,39,45]],[[29,46,52]],[[29,53,63]],[[29,64,69],[30,1,5]],[[30,6,15]],[[30,16,24]],[[30,25,32]],[[30,33,41]],[[30,42,50]],[[30,51,60]],[[31,1,11]],[[31,12,19]],[[31,20,28]],[[31,29,34]],[[32,1,11]],[[32,12,20]],[[32,21,30]],[[33,1,6]],[[33,7,15]],[[33,16,22]],[[33,23,30]],[[33,31,35]],[[33,36,43]],[[33,44,50]],[[33,51,54]],[[33,55,62]],[[33,63,73]],[[34,1,7]],[[34,8,14]],[[34,15,22]],[[34,23,31]],[[34,32,39]],[[34,40,48]],[[34,49,54],[35,1,3]],[[35,4,11]],[[35,12,18]],[[35,19,30]],[[35,31,38]],[[35,39,44]],[[35,45,45],[36,1,12]],[[36,13,27]],[[36,28,40]],[[36,41,54]],[[36,55,70]],[[36,71,83]],[[37,1,24]],[[37,25,51]],[[37,52,76]],[[37,77,102]],[[37,103,126]],[[37,127,153]],[[37,154,182]],[[38,1,16]],[[38,17,26]],[[38,27,42]],[[38,43,61]],[[38,62,83]],[[38,84,88],[39,1,5]],[[39,6,10]],[[39,11,21]],[[39,22,31]],[[39,32,40]],[[39,41,47]],[[39,48,56]],[[39,57,67]],[[39,68,74]],[[39,75,75],[40,1,7]],[[40,8,16]],[[40,17,25]],[[40,26,33]],[[40,34,40]],[[40,41,49]],[[40,50,58]],[[40,59,66]],[[40,67,77]],[[40,78,85]],[[41,1,11]],[[41,12,20]],[[41,21,29]],[[41,30,38]],[[41,39,46]],[[41,47,54]],[[42,1,10]],[[42,11,15]],[[42,16,22]],[[42,23,31]],[[42,32,44]],[[42,45,51]],[[42,52,53],[43,1,10]],[[43,11,22]],[[43,23,33]],[[43,34,47]],[[43,48,60]],[[43,61,73]],[[43,74,89]],[[44,1,18]],[[44,19,39]],[[44,40,59]],[[45,1,13]],[[45,14,22]],[[45,23,32]],[[45,33,37],[46,1,5]],[[46,6,14]],[[46,15,20]],[[46,21,28]],[[46,29,35]],[[47,1,11]],[[47,12,19]],[[47,20,29]],[[47,30,38]],[[48,1,9]],[[48,10,15]],[[48,16,23]],[[48,24,28]],[[48,29,29],[49,1,4]],[[49,5,11]],[[49,12,18]],[[50,1,15]],[[50,16,35]],[[50,36,45],[51,1,6]],[[51,7,30]],[[51,31,51]],[[51,52,60],[52,1,14]],[[52,15,31]],[[52,32,49]],[[53,1,26]],[[53,27,44]],[[53,45,62],[54,1,6]],[[54,7,27]],[[54,28,49]],[[54,50,55],[55,1,16]],[[55,17,40]],[[55,41,67]],[[55,68,78],[56,1,16]],[[56,17,50]],[[56,51,76]],[[56,77,96],[57,1,3]],[[57,4,11]],[[57,12,18]],[[57,19,24]],[[57,25,29]],[[58,1,6]],[[58,7,11]],[[58,12,21]],[[58,22,22],[59,1,3]],[[59,4,9]],[[59,10,16]],[[59,17,24]],[[60,1,5]],[[60,6,11]],[[60,12,13],[61,1,5]],[[61,6,14]],[[62,1,8]],[[62,9,11],[63,1,4]],[[63,5,11]],[[64,1,9]],[[64,10,18]],[[65,1,5]],[[65,6,12]],[[66,1,7]],[[66,8,12]],[[67,1,12]],[[67,13,26]],[[67,27,30],[68,1,15]],[[68,16,42]],[[68,43,52],[69,1,8]],[[69,9,34]],[[69,35,52],[70,1,10]],[[70,11,39]],[[70,40,44],[71,1,10]],[[71,11,28]],[[72,1,13]],[[72,14,28]],[[73,1,19]],[[73,20,20],[74,1,17]],[[74,18,47]],[[74,48,56],[75,1,19]],[[75,20,40],[76,1,5]],[[76,6,25]],[[76,26,31],[77,1,19]],[[77,20,50]],[[78,1,30]],[[78,31,40],[79,1,15]],[[79,16,46]],[[80,1,42]],[[81,1,29]],[[82,1,19],[83,1,6]],[[83,7,34]],[[83,35,36],[84,1,25]],[[85,1,22]],[[86,1,17],[87,1,15]],[[87,16,19],[88,1,26]],[[89,1,23]],[[89,24,30],[90,1,20]],[[91,1,15],[92,1,14]],[[92,15,21],[93,1,11],[94,1,8]],[[95,1,8],[96,1,19]],[[97,1,5],[98,1,7]],[[98,8,8],[99,1,8],[100,1,9]],[[100,10,11],[101,1,11],[102,1,8]],[[103,1,3],[104,1,9],[105,1,5]],[[106,1,4],[107,1,7],[108,1,3]],[[109,1,6],[110,1,3],[111,1,5]],[[112,1,4],[113,1,5],[114,1,6]]];

function getPageVerseSections(pageNumber) {
  if (!pageNumber || pageNumber < 1 || pageNumber > 604) return [];
  const raw = MADINAH_PAGE_VERSES[pageNumber - 1];
  if (!raw) return [];
  const list = window.SURAHS_DATA || SURAHS_LIST;
  return raw.map(([sId, fromA, toA]) => {
    const sData = list.find((s) => s.id === sId) || {};
    return {
      surahId: sId,
      fromAyah: fromA,
      toAyah: toA,
      surahNameAr: sData.name_ar || sData.name || '',
      surahNameEn: window.I18N ? window.I18N.getSurahName(sId) : (sData.name_en || sData.name || ''),
      totalAyahs: sData.ayahs || 0,
    };
  });
}

const JUZ_START_PAGES = [
  1, 22, 42, 62, 82, 102, 121, 142, 162, 182,
  201, 222, 242, 262, 282, 302, 322, 342, 362, 382,
  402, 422, 442, 462, 482, 502, 522, 542, 562, 582,
];

function getJuzForPage(pageNumber) {
  const p = parseInt(pageNumber, 10);
  if (!Number.isFinite(p) || p < 1) return 1;
  let juz = 1;
  for (let i = 0; i < JUZ_START_PAGES.length; i++) {
    if (p >= JUZ_START_PAGES[i]) juz = i + 1;
    else break;
  }
  return juz;
}

function formatPageVerseSummary(pageNumber, isEnglish = false) {
  const sections = getPageVerseSections(pageNumber);
  if (!sections || sections.length === 0) return '';
  return sections.map((sec) => {
    const sName = isEnglish ? sec.surahNameEn : sec.surahNameAr;
    const prefix = isEnglish ? `Surah ${sName}` : `سورة ${sName}`;
    const range = (sec.fromAyah === sec.toAyah)
      ? (isEnglish ? `v. ${sec.fromAyah}` : `الآية ${sec.fromAyah}`)
      : (isEnglish ? `vv. ${sec.fromAyah}–${sec.toAyah}` : `الآيات ${sec.fromAyah}–${sec.toAyah}`);
    return `${prefix} (${range})`;
  }).join(isEnglish ? ' • ' : '، ');
}

// Ayah Al-Dayn (2:282, Page 48) split into 15 Mushaf waqf (مواقف) segments
// with exact Mishary Alafasy recitation timestamps (in seconds).
const AYAH_AL_DAYN_MAWAQIF = [
  { startSec: 0.00, endSec: 16.45, text: 'يَٰٓأَيُّهَا ٱلَّذِينَ ءَامَنُوٓا۟ إِذَا تَدَايَنتُم بِدَيْنٍ إِلَىٰٓ أَجَلٍۢ مُّسَمًّۭى فَٱكْتُبُوهُ ۚ' },
  { startSec: 16.46, endSec: 21.43, text: 'وَلْيَكْتُب بَّيْنَكُمْ كَاتِبٌۢ بِٱلْعَدْلِ ۚ' },
  { startSec: 21.45, endSec: 29.32, text: 'وَلَا يَأْبَ كَاتِبٌ أَن يَكْتُبَ كَمَا عَلَّمَهُ ٱللَّهُ ۚ' },
  { startSec: 29.32, endSec: 39.31, text: 'فَلْيَكْتُبْ وَلْيُمْلِلِ ٱلَّذِى عَلَيْهِ ٱلْحَقُّ وَلْيَتَّقِ ٱللَّهَ رَبَّهُۥ وَلَا يَبْخَسْ مِنْهُ شَيْـًۭٔا ۚ' },
  { startSec: 39.34, endSec: 51.98, text: 'فَإِن كَانَ ٱلَّذِى عَلَيْهِ ٱلْحَقُّ سَفِيهًا أَوْ ضَعِيفًا أَوْ لَا يَسْتَطِيعُ أَن يُمِلَّ هُوَ فَلْيُمْلِلْ وَلِيُّهُۥ بِٱلْعَدْلِ ۚ' },
  { startSec: 51.98, endSec: 56.63, text: 'وَٱسْتَشْهِدُوا۟ شَهِيدَيْنِ مِن رِّجَالِكُمْ ۖ' },
  { startSec: 56.66, endSec: 73.64, text: 'فَإِن لَّمْ يَكُونَا رَجُلَيْنِ فَرَجُلٌۭ وَٱمْرَأَتَانِ مِمَّن تَرْضَوْنَ مِنَ ٱلشُّهَدَآءِ أَن تَضِلَّ إِحْدَىٰهُمَا فَتُذَكِّرَ إِحْدَىٰهُمَا ٱلْأُخْرَىٰ ۚ' },
  { startSec: 73.64, endSec: 78.63, text: 'وَلَا يَأْبَ ٱلشُّهَدَآءُ إِذَا مَا دُعُوا۟ ۚ' },
  { startSec: 78.63, endSec: 88.69, text: 'وَلَا تَسْـَٔمُوٓا۟ أَن تَكْتُبُوهُ صَغِيرًا أَوْ كَبِيرًا إِلَىٰٓ أَجَلِهِۦ ۚ' },
  { startSec: 88.72, endSec: 98.39, text: 'ذَٰلِكُمْ أَقْسَطُ عِندَ ٱللَّهِ وَأَقْوَمُ لِلشَّهَٰدَةِ وَأَدْنَىٰٓ أَلَّا تَرْتَابُوٓا۟ ۖ' },
  { startSec: 98.39, endSec: 113.03, text: 'إِلَّآ أَن تَكُونَ تِجَٰرَةً حَاضِرَةًۭ تُدِيرُونَهَا بَيْنَكُمْ فَلَيْسَ عَلَيْكُمْ جُنَاحٌ أَلَّا تَكْتُبُوهَا ۗ' },
  { startSec: 113.05, endSec: 118.30, text: 'وَأَشْهِدُوٓا۟ إِذَا تَبَايَعْتُمْ ۚ' },
  { startSec: 118.31, endSec: 126.64, text: 'وَلَا يُضَآرَّ كَاتِبٌۭ وَلَا شَهِيدٌۭ ۚ' },
  { startSec: 126.64, endSec: 132.87, text: 'وَإِن تَفْعَلُوا۟ فَإِنَّهُۥ فُسُوقٌۢ بِكُمْ ۗ' },
  { startSec: 132.90, endSec: 144.69, text: 'وَٱتَّقُوا۟ ٱللَّهَ ۖ وَيُعَلِّمُكُمُ ٱللَّهُ ۗ وَٱللَّهُ بِكُلِّ شَىْءٍ عَلِيمٌۭ' },
];

function expandAyahSegments(surah, ayah, fullText, page, surahName, extra = {}) {
  if (Number(surah) === 2 && Number(ayah) === 282) {
    const total = AYAH_AL_DAYN_MAWAQIF.length;
    return AYAH_AL_DAYN_MAWAQIF.map((seg, idx) => ({
      page,
      surah: 2,
      ayah: 282,
      segmentIndex: idx + 1,
      segmentTotal: total,
      surahName,
      text: seg.text,
      key: `2:282#${idx + 1}`,
      audioStartSec: seg.startSec,
      audioEndSec: seg.endSec,
      isWaqfSegment: true,
      ...extra,
    }));
  }
  return [{
    page,
    surah: Number(surah),
    ayah: Number(ayah),
    surahName,
    text: fullText,
    key: `${surah}:${ayah}`,
    ...extra,
  }];
}

function formatWaqfArabicLabel(verse, formatNumFn, compact = false) {
  const fmt = typeof formatNumFn === 'function' ? formatNumFn : (n) => String(n);
  if (verse && verse.isWaqfSegment) {
    if (compact) {
      return `${verse.surahName} ${fmt(verse.ayah)} (${fmt(verse.segmentIndex)}/${fmt(verse.segmentTotal)})`;
    }
    return `آية ${fmt(verse.ayah)} (موقف ${fmt(verse.segmentIndex)}/${fmt(verse.segmentTotal)})`;
  }
  return compact
    ? `${verse.surahName} ${fmt(verse.ayah)}`
    : `آية ${fmt(verse.ayah)}`;
}

function stopQuranAudioSegment(audio) {
  if (audio && typeof audio._segCleanup === 'function') {
    audio._segCleanup();
    audio._segCleanup = null;
  }
}

function playQuranAudioSegment(audio, src, startSec, endSec, onEnded, onError) {
  if (!audio) return;
  stopQuranAudioSegment(audio);

  const hasRange = Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec;
  if (!hasRange) {
    audio.onended = onEnded || null;
    audio.onerror = onError || null;
    if (audio.src !== src) audio.src = src;
    try {
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => { if (onError) onError(); });
    } catch (e) {
      if (onError) onError();
    }
    return;
  }

  let finished = false;
  const cleanup = () => {
    audio.removeEventListener('timeupdate', onTimeUpdate);
    audio.removeEventListener('loadedmetadata', onLoadedMeta);
    audio.removeEventListener('ended', onNativeEnded);
    audio.removeEventListener('error', onNativeError);
    if (audio._segCleanup === cleanup) audio._segCleanup = null;
  };
  const finish = (isErr = false) => {
    if (finished) return;
    finished = true;
    cleanup();
    try { audio.pause(); } catch (e) {}
    if (isErr) {
      if (onError) onError();
    } else if (onEnded) {
      onEnded();
    }
  };
  const onTimeUpdate = () => {
    if (!finished && audio.currentTime >= endSec - 0.04) {
      finish(false);
    }
  };
  const seekAndPlay = () => {
    if (finished) return;
    try { audio.currentTime = startSec; } catch (e) {}
    try {
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => finish(true));
    } catch (e) {
      finish(true);
    }
  };
  const onLoadedMeta = () => seekAndPlay();
  const onNativeEnded = () => finish(false);
  const onNativeError = () => finish(true);

  audio._segCleanup = cleanup;
  audio.onended = null;
  audio.onerror = null;
  audio.addEventListener('timeupdate', onTimeUpdate);
  audio.addEventListener('ended', onNativeEnded);
  audio.addEventListener('error', onNativeError);

  const sameSrc = audio.src === src || (audio.currentSrc && audio.currentSrc === src);
  if (sameSrc && audio.readyState >= 1) {
    seekAndPlay();
  } else {
    audio.addEventListener('loadedmetadata', onLoadedMeta, { once: true });
    audio.src = src;
  }
}

let modalShowAllAyahs = false;

function populateSurahOptions(pageNumber) {
  const surahSelect = document.getElementById('mistake-surah');
  if (!surahSelect) return;
  const currentVal = parseInt(surahSelect.value, 10);
  surahSelect.innerHTML = `<option value="">${window.I18N ? window.I18N.t('mistake_surah_placeholder') : '— اختر السورة —'}</option>`;
  const list = window.SURAHS_DATA || SURAHS_LIST;

  const sections = pageNumber ? getPageVerseSections(pageNumber) : [];
  const pageSurahIds = sections.map((s) => s.surahId);

  if (pageSurahIds.length > 0) {
    const pageGroup = document.createElement('optgroup');
    pageGroup.label = window.I18N ? window.I18N.t('optgroup_page_surahs') : 'سور هذه الصفحة';
    pageSurahIds.forEach((sId) => {
      const s = list.find((item) => item.id === sId);
      if (s) {
        const opt = document.createElement('option');
        opt.value = s.id;
        const sName = window.I18N ? window.I18N.getSurahName(s.id) : (s.name_ar || s.name);
        opt.textContent = `${s.id}. ${(window.I18N && window.I18N.lang === 'en') ? 'Surah ' + sName : 'سورة ' + sName}`;
        pageGroup.appendChild(opt);
      }
    });
    surahSelect.appendChild(pageGroup);

    const otherGroup = document.createElement('optgroup');
    otherGroup.label = window.I18N ? window.I18N.t('optgroup_all_surahs') : 'باقي سور القرآن';
    list.forEach((s) => {
      if (!pageSurahIds.includes(s.id)) {
        const opt = document.createElement('option');
        opt.value = s.id;
        const sName = window.I18N ? window.I18N.getSurahName(s.id) : (s.name_ar || s.name);
        opt.textContent = `${s.id}. ${(window.I18N && window.I18N.lang === 'en') ? 'Surah ' + sName : 'سورة ' + sName}`;
        otherGroup.appendChild(opt);
      }
    });
    surahSelect.appendChild(otherGroup);
  } else {
    list.forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s.id;
      const sName = window.I18N ? window.I18N.getSurahName(s.id) : (s.name_ar || s.name);
      opt.textContent = `${s.id}. ${(window.I18N && window.I18N.lang === 'en') ? 'Surah ' + sName : 'سورة ' + sName}`;
      surahSelect.appendChild(opt);
    });
  }

  if (currentVal) surahSelect.value = currentVal;
}

function renderAyahOptions(sId, pageNumber, showAll = false) {
  const ayahSelect = document.getElementById('mistake-ayah');
  if (!ayahSelect) return;

  const currentAyah = parseInt(ayahSelect.value, 10);
  ayahSelect.innerHTML = `<option value="">${window.I18N ? I18N.t('mistake_ayah_placeholder') : '— اختر الآية —'}</option>`;

  const list = window.SURAHS_DATA || SURAHS_LIST;
  const sData = list.find((s) => s.id === sId);
  if (!sData) return;

  const sections = pageNumber ? getPageVerseSections(pageNumber) : [];
  const matchingSection = sections.find((sec) => sec.surahId === sId);

  const chipsWrap = document.getElementById('ayah-chips-wrap');
  const chipsGroup = document.getElementById('ayah-chips-group');
  const toggleBtn = document.getElementById('btn-toggle-all-ayahs');

  let startAyah = 1;
  let endAyah = sData.ayahs;
  const isPageRestricted = matchingSection && !showAll;

  if (isPageRestricted) {
    startAyah = matchingSection.fromAyah;
    endAyah = matchingSection.toAyah;
  }

  for (let i = startAyah; i <= endAyah; i++) {
    const opt = document.createElement('option');
    opt.value = i;
    opt.textContent = window.I18N ? I18N.t('ayah_label', { num: i }) : ('الآية ' + i);
    ayahSelect.appendChild(opt);
  }

  if (currentAyah >= startAyah && currentAyah <= endAyah) {
    ayahSelect.value = currentAyah;
  }

  // Render quick chips for this page's verses
  if (matchingSection && chipsWrap && chipsGroup) {
    chipsWrap.classList.remove('hidden');
    let chipsHtml = '';
    for (let i = matchingSection.fromAyah; i <= matchingSection.toAyah; i++) {
      const isSelected = (ayahSelect.value && parseInt(ayahSelect.value, 10) === i);
      chipsHtml += `<button type="button" class="ayah-chip ${isSelected ? 'active' : ''}" data-ayah="${i}">${i}</button>`;
    }
    chipsGroup.innerHTML = chipsHtml;

    chipsGroup.querySelectorAll('.ayah-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = parseInt(btn.dataset.ayah, 10);
        ayahSelect.value = val;
        chipsGroup.querySelectorAll('.ayah-chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        // Only the 🔗 link-icon flow can be in transition mode, so this never
        // turns a normal mistake into a "forgot next verse" record.
        if (modalSelectedTag === 'TRANSITION_FAILURE') autoFillNextVerse(true);
        if (modalSelectedTag === 'MUTASHABIHAT') refreshMistakeSuggestions(true);
        updateMistakePairPreview();
      });
    });
  } else if (chipsWrap) {
    chipsWrap.classList.add('hidden');
  }

  // Toggle button state
  if (toggleBtn) {
    if (matchingSection) {
      toggleBtn.classList.remove('hidden');
      if (showAll) {
        const count = matchingSection.toAyah - matchingSection.fromAyah + 1;
        toggleBtn.textContent = window.I18N ? I18N.t('btn_show_page_ayahs_only', { count }) : `الاقتصار على آيات الصفحة (${count} آية)`;
      } else {
        toggleBtn.textContent = window.I18N ? I18N.t('btn_show_all_ayahs', { total: sData.ayahs }) : `عرض جميع آيات السورة (${sData.ayahs} آية)`;
      }
    } else {
      toggleBtn.classList.add('hidden');
    }
  }
}

function populateConfusedSurahOptions() {
  const sel = document.getElementById('mistake-confused-surah');
  if (!sel) return;
  const current = sel.value;
  const list = window.SURAHS_DATA || SURAHS_LIST;
  sel.innerHTML = `<option value="">${window.I18N ? I18N.t('mistake_confused_placeholder') : '— لا يوجد التباس —'}</option>`;
  list.forEach((s) => {
    const opt = document.createElement('option');
    opt.value = s.id;
    const sName = window.I18N ? I18N.getSurahName(s.id) : (s.name_ar || s.name);
    opt.textContent = `${s.id}. ${(window.I18N && window.I18N.lang === 'en') ? 'Surah ' + sName : 'سورة ' + sName}`;
    sel.appendChild(opt);
  });
  if (current) sel.value = current;
}

function renderConfusedAyahOptions(sId) {
  const sel = document.getElementById('mistake-confused-ayah');
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = `<option value="">${window.I18N ? I18N.t('mistake_confused_placeholder') : '— لا يوجد التباس —'}</option>`;
  const list = window.SURAHS_DATA || SURAHS_LIST;
  const sData = list.find((s) => s.id === sId);
  if (!sData) return;
  for (let i = 1; i <= sData.ayahs; i++) {
    const opt = document.createElement('option');
    opt.value = i;
    opt.textContent = window.I18N ? I18N.t('ayah_label', { num: i }) : ('الآية ' + i);
    sel.appendChild(opt);
  }
  if (current) sel.value = current;
}

/**
 * The verse that follows (surah, ayah) in mushaf order. Used to pre-fill the
 * "next verse" of a TRANSITION_FAILURE — the verse the reciter could not move
 * on to. Wraps to the first ayah of the following surah at a surah boundary.
 */
function nextAyahRef(surahNumber, ayahNumber) {
  const list = window.SURAHS_DATA || SURAHS_LIST;
  const sData = list.find((s) => s.id === surahNumber);
  if (!sData) return null;
  if (ayahNumber < sData.ayahs) return { surah: surahNumber, ayah: ayahNumber + 1 };
  const next = list.find((s) => s.id === surahNumber + 1);
  if (next) return { surah: next.id, ayah: 1 };
  return null; // end of the mushaf
}

/**
 * The pair section doubles as "confused with" (MUTASHABIHAT) and "the next
 * verse I forgot" (TRANSITION_FAILURE). Relabel it for the active type.
 */
function applyMistakePairUI() {
  const wrap = document.getElementById('mistake-confused-wrap');
  if (!wrap) return;

  const isTransition = modalSelectedTag === 'TRANSITION_FAILURE';
  const isMutashabih = modalSelectedTag === 'MUTASHABIHAT';
  const show = isTransition || isMutashabih;
  wrap.classList.toggle('hidden', !show);

  const suggestWrap = document.getElementById('mistake-suggest-wrap');
  if (suggestWrap) suggestWrap.classList.toggle('hidden', !isMutashabih);
  if (!isMutashabih) {
    const chips = document.getElementById('mistake-suggest-chips');
    if (chips) chips.innerHTML = '';
  }

  if (!show) {
    const preview = document.getElementById('mistake-pair-preview');
    if (preview) {
      preview.classList.add('hidden');
      preview.textContent = '';
    }
    return;
  }

  const label = wrap.querySelector('label');
  if (label) {
    label.textContent = window.I18N
      ? I18N.t(isTransition ? 'mistake_next_verse_label' : 'mistake_confused_label')
      : (isTransition ? 'الآية التالية التي نسيتها' : 'الآية المشتبهة معها');
  }

  const hint = wrap.querySelector('p[data-i18n="mistake_confused_hint"]');
  if (hint) {
    hint.textContent = window.I18N
      ? I18N.t(isTransition ? 'mistake_next_verse_hint' : 'mistake_confused_hint')
      : (isTransition
          ? 'تُملأ تلقائياً بالآية التالية — عدّلها إن أردت'
          : 'اختياري، ومفيد جداً لأخطاء المتشابهات');
  }

  const btn = document.getElementById('btn-next-verse');
  if (btn) {
    btn.classList.toggle('hidden', !isTransition);
    btn.textContent = window.I18N ? I18N.t('btn_next_verse') : '↻ الآية التالية تلقائياً';
  }

  updateMistakePairPreview();
}

/** Current paired verse, or null. */
function mistakePairValue() {
  const cs = document.getElementById('mistake-confused-surah');
  const ca = document.getElementById('mistake-confused-ayah');
  const surah = cs ? parseInt(cs.value, 10) : 0;
  const ayah = ca ? parseInt(ca.value, 10) : 0;
  return (surah > 0 && ayah > 0) ? { surah, ayah } : null;
}

/** Set the paired verse (and its selects when requested). */
function setMistakePair(surah, ayah, syncSelects = true) {
  const cs = document.getElementById('mistake-confused-surah');
  const ca = document.getElementById('mistake-confused-ayah');
  if (syncSelects && cs) {
    cs.value = String(surah);
    renderConfusedAyahOptions(surah);
  }
  if (syncSelects && ca) ca.value = String(ayah);
  syncMistakeSuggestChips();
  updateMistakePairPreview();
}

function syncMistakeSuggestChips() {
  const pair = mistakePairValue();
  document.querySelectorAll('#mistake-suggest-chips .ayah-chip').forEach((chip) => {
    chip.classList.toggle(
      'active',
      !!pair
        && parseInt(chip.dataset.surah, 10) === pair.surah
        && parseInt(chip.dataset.ayah, 10) === pair.ayah
    );
  });
}

/** Show the paired verse's reference and first words under the selects. */
async function updateMistakePairPreview() {
  const el = document.getElementById('mistake-pair-preview');
  if (!el) return;
  const pair = mistakePairValue();
  if (!pair) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }

  const isTransition = modalSelectedTag === 'TRANSITION_FAILURE';
  const label = window.I18N
    ? I18N.t(isTransition ? 'mistake_next_verse_preview_label' : 'mistake_pair_preview_label')
    : (isTransition ? 'الآية التالية:' : 'الآية المشتبهة:');

  el.classList.remove('hidden');
  el.textContent = '';

  const labelEl = document.createElement('span');
  labelEl.className = 'mistake-pair-preview-label';
  labelEl.textContent = label + ' ';

  const refEl = document.createElement('span');
  refEl.className = 'mistake-pair-preview-ref';
  refEl.textContent = window.Mutashabihat
    ? Mutashabihat.label(pair.surah, pair.ayah)
    : (pair.surah + ':' + pair.ayah);

  const textEl = document.createElement('span');
  textEl.className = 'mistake-pair-preview-text';
  textEl.textContent = '';

  el.append(labelEl, refEl, textEl);

  const token = ++mistakePreviewToken;
  const text = window.Mutashabihat ? await Mutashabihat.text(pair.surah, pair.ayah) : '';
  if (token !== mistakePreviewToken) return;
  textEl.textContent = text ? ' — ' + text : '';
}

/**
 * Suggest the verses most often confused with the selected one. Suggestions
 * are local (bundled JSON), so this also works offline.
 */
async function refreshMistakeSuggestions(force) {
  const wrap = document.getElementById('mistake-suggest-wrap');
  const chips = document.getElementById('mistake-suggest-chips');
  const hint = document.getElementById('mistake-suggest-hint');
  if (!wrap || !chips) return;

  const show = modalSelectedTag === 'MUTASHABIHAT';
  wrap.classList.toggle('hidden', !show);
  if (!show) {
    chips.innerHTML = '';
    chips.dataset.for = '';
    if (hint) hint.textContent = '';
    return;
  }

  const surahSel = document.getElementById('mistake-surah');
  const ayahSel = document.getElementById('mistake-ayah');
  const s = surahSel ? parseInt(surahSel.value, 10) : 0;
  const a = ayahSel ? parseInt(ayahSel.value, 10) : 0;
  const token = ++mistakeSuggestToken;

  if (!s || !a) {
    chips.innerHTML = '';
    chips.dataset.for = '';
    if (hint) {
      hint.textContent = window.I18N
        ? I18N.t('mistake_suggest_pick_ayah')
        : 'اختر السورة والآية أولاً لتظهر الاقتراحات.';
    }
    return;
  }

  const forKey = s + ':' + a;
  if (!force && chips.dataset.for === forKey) return;
  chips.dataset.for = forKey;
  chips.innerHTML = '';
  if (hint) {
    hint.textContent = window.I18N ? I18N.t('mistake_suggest_loading') : 'جاري البحث عن الآيات المتشابهة…';
  }

  const list = window.Mutashabihat ? await Mutashabihat.suggest(s, a, 6) : [];
  if (token !== mistakeSuggestToken) return;

  chips.innerHTML = '';
  if (!list.length) {
    if (hint) {
      hint.textContent = window.I18N
        ? I18N.t('mistake_suggest_none')
        : 'لا توجد اقتراحات محفوظة — اختر الآية يدوياً من القائمتين.';
    }
    return;
  }

  if (hint) hint.textContent = '';
  list.forEach((ref) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ayah-chip';
    btn.dataset.surah = String(ref.surah);
    btn.dataset.ayah = String(ref.ayah);
    btn.textContent = ref.label;
    btn.title = ref.label;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setMistakePair(ref.surah, ref.ayah, true);
    });
    chips.appendChild(btn);
  });
  syncMistakeSuggestChips();
}

/**
 * Fill the pair with the verse that follows the selected ayah. `force`
 * overwrites an existing choice (used when the selected ayah itself changes).
 */
function autoFillNextVerse(force) {
  const surahSel = document.getElementById('mistake-surah');
  const ayahSel = document.getElementById('mistake-ayah');
  const csSel = document.getElementById('mistake-confused-surah');
  const caSel = document.getElementById('mistake-confused-ayah');
  if (!surahSel || !ayahSel || !csSel || !caSel) return;

  const s = parseInt(surahSel.value, 10);
  const a = parseInt(ayahSel.value, 10);
  if (!s || !a) return;
  if (!force && csSel.value && caSel.value) return;

  const next = nextAyahRef(s, a);
  if (!next) return;

  csSel.value = String(next.surah);
  renderConfusedAyahOptions(next.surah);
  caSel.value = String(next.ayah);
  syncMistakeSuggestChips();
  updateMistakePairPreview();
}

function refreshMistakeModalLabels() {
  populateSurahOptions(modalActivePage);
  populateConfusedSurahOptions();
  if (document.getElementById('mistake-surah')) {
    const currentSurah = parseInt(document.getElementById('mistake-surah').value, 10);
    if (currentSurah) {
      renderAyahOptions(currentSurah, modalActivePage, modalShowAllAyahs);
    }
  }
  document.querySelectorAll('#mistake-tags .tag-btn').forEach((btn) => {
    if (window.I18N) btn.textContent = I18N.getMistakeLabel(btn.dataset.type);
  });
  setMistakeTag(modalSelectedTag);
  refreshMistakeSuggestions(true);
  updateMistakePairPreview();
}

function initMistakeModal() {
  const modal = document.getElementById('mistake-modal');
  if (!modal) return;

  const surahSelect = document.getElementById('mistake-surah');
  const ayahSelect = document.getElementById('mistake-ayah');
  const toggleBtn = document.getElementById('btn-toggle-all-ayahs');

  refreshMistakeModalLabels();

  if (window.I18N && !window._mistakeModalLangBound) {
    I18N.onChange(refreshMistakeModalLabels);
    window._mistakeModalLangBound = true;
  }

  if (surahSelect) {
    surahSelect.addEventListener('change', () => {
      const sId = parseInt(surahSelect.value, 10);
      modalShowAllAyahs = false;
      renderAyahOptions(sId, modalActivePage, false);
      if (modalSelectedTag === 'TRANSITION_FAILURE') autoFillNextVerse(true);
      if (modalSelectedTag === 'MUTASHABIHAT') refreshMistakeSuggestions(true);
      updateMistakePairPreview();
    });
  }

  if (ayahSelect) {
    ayahSelect.addEventListener('change', () => {
      const val = parseInt(ayahSelect.value, 10);
      const chipsGroup = document.getElementById('ayah-chips-group');
      if (chipsGroup) {
        chipsGroup.querySelectorAll('.ayah-chip').forEach((b) => {
          b.classList.toggle('active', parseInt(b.dataset.ayah, 10) === val);
        });
      }
      // Keep the transition pair in sync when the ayah changes (link-icon flow only).
      if (modalSelectedTag === 'TRANSITION_FAILURE') autoFillNextVerse(true);
      if (modalSelectedTag === 'MUTASHABIHAT') refreshMistakeSuggestions(true);
      updateMistakePairPreview();
    });
  }

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      modalShowAllAyahs = !modalShowAllAyahs;
      const sId = parseInt(surahSelect.value, 10);
      renderAyahOptions(sId, modalActivePage, modalShowAllAyahs);
      if (modalSelectedTag === 'TRANSITION_FAILURE') autoFillNextVerse(true);
      if (modalSelectedTag === 'MUTASHABIHAT') refreshMistakeSuggestions(true);
      updateMistakePairPreview();
    });
  }

  document.querySelectorAll('#mistake-tags .tag-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      setMistakeTag(btn.dataset.type);
      if (modalSelectedTag === 'TRANSITION_FAILURE') autoFillNextVerse(true);
    });
  });

  document.querySelectorAll('#mistake-severity .tag-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#mistake-severity .tag-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      modalSeverity = parseInt(btn.dataset.sev, 10) || 1;
    });
  });

  populateConfusedSurahOptions();

  // "Use the next verse" shortcut — only meaningful for transition mistakes.
  const pairWrap = document.getElementById('mistake-confused-wrap');
  if (pairWrap && !document.getElementById('btn-next-verse')) {
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.id = 'btn-next-verse';
    nextBtn.className = 'btn btn-ghost hidden';
    nextBtn.style.cssText = 'font-size:0.78rem; margin-top:0.45rem;';
    nextBtn.textContent = window.I18N ? I18N.t('btn_next_verse') : '↻ الآية التالية تلقائياً';
    nextBtn.addEventListener('click', () => autoFillNextVerse(true));
    pairWrap.appendChild(nextBtn);
  }

  const confusedSurahSel = document.getElementById('mistake-confused-surah');
  if (confusedSurahSel) {
    confusedSurahSel.addEventListener('change', () => {
      renderConfusedAyahOptions(parseInt(confusedSurahSel.value, 10));
      syncMistakeSuggestChips();
      updateMistakePairPreview();
    });
  }

  const confusedAyahSel = document.getElementById('mistake-confused-ayah');
  if (confusedAyahSel) {
    confusedAyahSel.addEventListener('change', () => {
      syncMistakeSuggestChips();
      updateMistakePairPreview();
    });
  }

  const cancelBtn = document.getElementById('modal-cancel');
  if (cancelBtn) cancelBtn.addEventListener('click', closeMistakeModal);

  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeMistakeModal();
  });

  const saveBtn = document.getElementById('modal-save');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const surahVal = parseInt(surahSelect.value, 10);
      const ayahVal = parseInt(ayahSelect.value, 10);
      const notesVal = document.getElementById('mistake-note').value.trim();

      if (!surahVal || !ayahVal) {
        showToast(window.I18N ? I18N.t('mistake_select_required') : 'يرجى اختيار السورة ورقم الآية أولاً', true);
        return;
      }

      saveBtn.disabled = true;
      try {
        const confusedSurahEl = document.getElementById('mistake-confused-surah');
        const confusedAyahEl = document.getElementById('mistake-confused-ayah');
        // A paired verse only belongs to transition (forgotten next verse) and
        // mutashabihat (confused verse) mistakes.
        const sendsPair = modalSelectedTag === 'TRANSITION_FAILURE' || modalSelectedTag === 'MUTASHABIHAT';
        const confusedSurah = sendsPair && confusedSurahEl && confusedSurahEl.value ? parseInt(confusedSurahEl.value, 10) : null;
        const confusedAyah = sendsPair && confusedAyahEl && confusedAyahEl.value ? parseInt(confusedAyahEl.value, 10) : null;

        const res = await API.call('mistakes/record_mistake.php', {
          method: 'POST',
          body: {
            page_number: modalActivePage,
            surah_number: surahVal,
            ayah_number: ayahVal,
            mistake_type: modalSelectedTag,
            notes: notesVal || null,
            severity: modalSeverity,
            confused_with_surah: confusedSurah,
            confused_with_ayah: confusedAyah,
            source_task: document.body.dataset.taskType || null,
          },
          redirectOn401: true,
        });

        if (res && res.merged) {
          showToast(window.I18N ? I18N.t('mistake_restart_toast') : 'هذا الخطأ مسجل مسبقاً — أُعيد عدّاد التكرار إلى ٠');
        } else {
          showToast(window.I18N ? I18N.t('mistake_logged_toast') : 'تم تسجيل الخطأ بنجاح 🔴 وسيظهر في بطاقات المعالجة');
        }
        closeMistakeModal();

        // Refresh shared data and re-render the current view. The standalone
        // Mushaf reader also hosts this modal but has neither a task type nor
        // a dashboard grid, and calling loadSharedData() there would redirect
        // logged-out readers to the login page.
        const activeType = document.body.dataset.taskType;
        if (activeType || document.getElementById('tasks-grid')) {
          await loadSharedData();
          if (activeType) {
            renderTaskPage(activeType);
          } else {
            renderDashboardUI();
          }
          if (typeof SmartMushaf !== 'undefined') {
            SmartMushaf.refreshIfOpen();
          }
        }
      } catch (err) {
        showToast(err.message, true);
      } finally {
        saveBtn.disabled = false;
      }
    });
  }
}

/**
 * Open the mistake modal for a page.
 * `opts.mistakeType` is passed by the recall board's 🔗 link icon; without it
 * the modal opens as a normal mistake log (never a transition).
 */
function openMistakeModal(pageNumber, opts = {}) {
  modalActivePage = pageNumber;
  modalShowAllAyahs = false;
  const initialType = opts.mistakeType || 'AYAH_MISTAKE';
  const modal = document.getElementById('mistake-modal');
  if (!modal) return;

  const pageBadge = document.getElementById('modal-page');
  if (pageBadge) pageBadge.textContent = (window.I18N ? window.I18N.t('page_prefix') : 'صفحة ') + pageNumber;

  const verseSummary = formatPageVerseSummary(pageNumber, window.I18N && window.I18N.lang === 'en');
  let versesBadge = document.getElementById('modal-page-verses');
  if (!versesBadge) {
    const headTitle = modal.querySelector('.modal-head h3');
    if (headTitle) {
      versesBadge = document.createElement('div');
      versesBadge.id = 'modal-page-verses';
      versesBadge.className = 'modal-page-verses';
      headTitle.parentNode.insertBefore(versesBadge, headTitle.nextSibling);
    }
  }
  if (versesBadge) {
    versesBadge.textContent = verseSummary;
    versesBadge.classList.toggle('hidden', !verseSummary);
  }

  document.getElementById('mistake-note').value = '';

  // Reset severity + mutashabihat pairing
  modalSeverity = 1;
  const sevFirst = document.querySelector('#mistake-severity .tag-btn');
  if (sevFirst) {
    document.querySelectorAll('#mistake-severity .tag-btn').forEach((b) => b.classList.remove('active'));
    sevFirst.classList.add('active');
  }
  // Reset the pair (mutashabihat confusion / transition "next verse")
  if (document.getElementById('mistake-confused-surah')) document.getElementById('mistake-confused-surah').value = '';
  if (document.getElementById('mistake-confused-ayah')) document.getElementById('mistake-confused-ayah').value = '';
  populateConfusedSurahOptions();
  const suggestChips = document.getElementById('mistake-suggest-chips');
  if (suggestChips) {
    suggestChips.innerHTML = '';
    suggestChips.dataset.for = '';
  }
  const pairPreview = document.getElementById('mistake-pair-preview');
  if (pairPreview) {
    pairPreview.classList.add('hidden');
    pairPreview.textContent = '';
  }

  // Auto-detect and populate Surahs for this page
  populateSurahOptions(pageNumber);

  const surahSelect = document.getElementById('mistake-surah');
  if (surahSelect) {
    const sections = getPageVerseSections(pageNumber);
    const detectedSurah = sections.length > 0 ? sections[0].surahId : (SURAH_START_PAGES[0]?.id || 1);
    surahSelect.value = detectedSurah;
    renderAyahOptions(detectedSurah, pageNumber, false);
  }

  // Reset the type tags (defaults to a single-verse mistake).
  setMistakeTag(initialType);
  if (modalSelectedTag === 'TRANSITION_FAILURE') autoFillNextVerse(true);
  if (modalSelectedTag === 'MUTASHABIHAT') refreshMistakeSuggestions(true);
  updateMistakePairPreview();

  modal.classList.remove('hidden');
}

/**
 * Open the mistake modal pre-filled with a specific surah/ayah (used by the
 * recall board's long-press, so a wrong ayah can be logged in one gesture).
 * Passing `mistakeType` selects that tag; for TRANSITION_FAILURE the "next
 * verse" is auto-filled from the chosen ayah.
 */
function openMistakeModalForAyah(pageNumber, surahNumber, ayahNumber, mistakeType) {
  openMistakeModal(pageNumber, { mistakeType: mistakeType || 'AYAH_MISTAKE' });

  const surahSelect = document.getElementById('mistake-surah');
  if (surahSelect && surahNumber) {
    surahSelect.value = String(surahNumber);
    renderAyahOptions(surahNumber, pageNumber, false);
  }

  const ayahSelect = document.getElementById('mistake-ayah');
  if (ayahSelect && ayahNumber) {
    ayahSelect.value = String(ayahNumber);
    // renderAyahOptions built the chips before we set the value — sync them.
    document.querySelectorAll('#ayah-chips-group .ayah-chip').forEach((chip) => {
      chip.classList.toggle('active', parseInt(chip.dataset.ayah, 10) === Number(ayahNumber));
    });
  }

  applyMistakePairUI();
  if (modalSelectedTag === 'TRANSITION_FAILURE') autoFillNextVerse(true);
  if (modalSelectedTag === 'MUTASHABIHAT') refreshMistakeSuggestions(true);
  updateMistakePairPreview();

  const note = document.getElementById('mistake-note');
  if (note) {
    setTimeout(() => { try { note.focus(); } catch (e) {} }, 80);
  }
}

function closeMistakeModal() {
  const modal = document.getElementById('mistake-modal');
  if (modal) modal.classList.add('hidden');
}

/* ---------------- 8b. Smart In-App Floating Mushaf Drawer ---------------- */

/**
 * Floating zero-reload Smart Mushaf Drawer inside the active task page:
 *   - Keeps live recorded audio & audit state intact
 *   - Docks a mini recorded audio bar with speed controls (1x / 1.25x / 1.5x)
 *   - Supports Blur-Peek test mode, font zoom (A-/A+), Prev/Next page flip,
 *     page-boundary context snippets, and 1-tap mistake / Qari playback per ayah.
 */
const SmartMushaf = {
  page: 1,
  blurMode: false,
  peekedKeys: new Set(),
  selectedVerse: null, // { surah, ayah, key }
  fontScale: 1.0,
  playbackRate: 1.0,
  qariAudio: null,
  activeQariKey: null,
  _fallbackAudio: null,
  _boundAudioEl: null,
  _audioListeners: null,
  _mutashabihCache: {},

  initPrefs() {
    try {
      const saved = parseFloat(localStorage.getItem('rh_mushaf_zoom'));
      if (Number.isFinite(saved) && saved >= 0.8 && saved <= 1.6) {
        this.fontScale = saved;
      }
    } catch (e) {}
  },

  getActiveRecordingUrl() {
    if (typeof PageAuditor !== 'undefined' && PageAuditor.recordedAudioUrl) {
      return PageAuditor.recordedAudioUrl;
    }
    if (window.HifzPage && window.HifzPage.recordedAudioUrl) {
      return window.HifzPage.recordedAudioUrl;
    }
    return null;
  },

  /**
   * Returns the live recorded audio player already on the task page so audio
   * continues playing seamlessly across opening/closing the Mushaf drawer.
   */
  getActiveAudioElement() {
    const recUrl = this.getActiveRecordingUrl();
    if (!recUrl) return null;
    const domAudio = document.getElementById('stage-recorded-audio') || document.getElementById('recorded-audio');
    if (domAudio) {
      if (domAudio.src !== recUrl) domAudio.src = recUrl;
      return domAudio;
    }
    if (!this._fallbackAudio) {
      this._fallbackAudio = new Audio();
    }
    if (this._fallbackAudio.src !== recUrl) {
      this._fallbackAudio.src = recUrl;
    }
    return this._fallbackAudio;
  },

  formatClock(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const total = Math.floor(sec);
    const m = String(Math.floor(total / 60)).padStart(2, '0');
    const s = String(total % 60).padStart(2, '0');
    return `${m}:${s}`;
  },

  detachAudioListeners() {
    if (this._boundAudioEl && this._audioListeners) {
      Object.entries(this._audioListeners).forEach(([evt, fn]) => {
        this._boundAudioEl.removeEventListener(evt, fn);
      });
    }
    this._boundAudioEl = null;
    this._audioListeners = null;
  },

  refreshIfOpen() {
    const overlay = document.getElementById('smart-mushaf-sheet');
    if (!overlay || overlay.classList.contains('hidden')) return;
    const pill = document.getElementById('sm-mistake-count-pill');
    const count = (typeof sharedState !== 'undefined' && sharedState.badges && sharedState.badges[this.page]) || 0;
    const isEn = window.I18N && window.I18N.lang === 'en';
    if (pill) {
      pill.textContent = isEn ? `🔴 Mistakes: ${count}` : `🔴 أخطاء: ${count}`;
    }
  },

  qariUrl(surah, ayah) {
    const pad = (n) => String(Number(n) || 0).padStart(3, '0');
    return 'https://everyayah.com/data/Alafasy_128kbps/' + pad(surah) + pad(ayah) + '.mp3';
  },

  stopQari() {
    if (this.qariAudio) {
      try {
        this.qariAudio.pause();
        this.qariAudio.currentTime = 0;
      } catch (e) {}
    }
    this.activeQariKey = null;
    this.updateSelectionUi();
  },

  toggleQari(surah, ayah) {
    const key = `${surah}:${ayah}`;
    if (this.activeQariKey === key && this.qariAudio && !this.qariAudio.paused) {
      this.stopQari();
      return;
    }
    this.stopQari();
    if (!this.qariAudio) {
      this.qariAudio = new Audio();
      this.qariAudio.addEventListener('ended', () => this.stopQari());
      this.qariAudio.addEventListener('error', () => {
        showToast(window.I18N && window.I18N.lang === 'en' ? 'Unable to load Qari audio.' : 'تعذر تحميل صوت القارئ لهذه الآية.', true);
        this.stopQari();
      });
    }
    this.qariAudio.src = this.qariUrl(surah, ayah);
    this.activeQariKey = key;
    this.updateSelectionUi();
    try {
      const p = this.qariAudio.play();
      if (p && typeof p.catch === 'function') p.catch(() => this.stopQari());
    } catch (e) {
      this.stopQari();
    }
  },

  ensureModal() {
    let overlay = document.getElementById('smart-mushaf-sheet');
    if (overlay) return overlay;

    overlay = document.createElement('div');
    overlay.id = 'smart-mushaf-sheet';
    overlay.className = 'modal-overlay sheet-overlay smart-mushaf-overlay hidden';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'المصحف الذكي');

    overlay.innerHTML = `<div class="modal sheet smart-mushaf-modal" id="smart-mushaf-card"></div>`;
    document.body.appendChild(overlay);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.close();
    });

    return overlay;
  },

  open(pageNumber) {
    this.initPrefs();
    const p = parseInt(pageNumber, 10);
    this.page = (Number.isFinite(p) && p >= 1 && p <= 604) ? p : 1;
    this.peekedKeys.clear();
    this.selectedVerse = null;
    if (typeof PageAuditor !== 'undefined' && PageAuditor.playbackRate) {
      this.playbackRate = PageAuditor.playbackRate;
    } else if (window.HifzPage && window.HifzPage.playbackRate) {
      this.playbackRate = window.HifzPage.playbackRate;
    }

    const overlay = this.ensureModal();
    overlay.classList.remove('hidden');
    document.body.classList.add('sheet-open');

    this.render();
    if (typeof PageAuditor !== 'undefined' && PageAuditor.loadQuran && !PageAuditor.quranData) {
      PageAuditor.loadQuran().then(() => {
        if (!overlay.classList.contains('hidden')) {
          this.render();
        }
      });
    }
  },

  close() {
    this.stopQari();
    this.detachAudioListeners();
    const overlay = document.getElementById('smart-mushaf-sheet');
    if (overlay) {
      overlay.classList.add('hidden');
    }
    if (!document.querySelector('.sheet-overlay:not(.hidden)')) {
      document.body.classList.remove('sheet-open');
    }
  },

  goToPage(nextPage) {
    const p = parseInt(nextPage, 10);
    if (!Number.isFinite(p) || p < 1 || p > 604) return;
    this.stopQari();
    this.page = p;
    this.peekedKeys.clear();
    this.selectedVerse = null;
    this.render();
    const scrollBox = document.getElementById('smart-mushaf-scroll');
    if (scrollBox) scrollBox.scrollTop = 0;
  },

  changeZoom(delta) {
    this.fontScale = Math.min(1.5, Math.max(0.85, Math.round((this.fontScale + delta) * 10) / 10));
    try { localStorage.setItem('rh_mushaf_zoom', String(this.fontScale)); } catch (e) {}
    const canvas = document.getElementById('smart-mushaf-paper');
    if (canvas) {
      canvas.style.setProperty('--sm-font-scale', String(this.fontScale));
    }
  },

  async loadMutashabihatForSelected() {
    const panel = document.getElementById('sm-mutashabih-panel');
    if (!panel || !this.selectedVerse) return;
    const { surah, ayah, key } = this.selectedVerse;
    const isEn = window.I18N && window.I18N.lang === 'en';
    if (!window.Mutashabihat || typeof Mutashabihat.suggest !== 'function') {
      panel.innerHTML = `<div class="sm-mutashabih-empty">${esc(isEn ? 'Mutashabihat module unavailable.' : 'بيانات المتشابهات غير متاحة حالياً.')}</div>`;
      panel.classList.remove('hidden');
      return;
    }

    panel.innerHTML = `<div class="sm-mutashabih-empty">${esc(isEn ? 'Searching similar verses…' : 'جاري البحث عن المتشابهات…')}</div>`;
    panel.classList.remove('hidden');

    try {
      const items = await Mutashabihat.suggest(surah, ayah, 4);
      if (!this.selectedVerse || this.selectedVerse.key !== key) return;
      if (!items.length) {
        panel.innerHTML = `<div class="sm-mutashabih-empty">${esc(isEn ? 'No similar verses linked to this ayah.' : 'لا توجد متشابهات مسجلة لهذه الآية.')}</div>`;
        return;
      }
      const enriched = await Promise.all(items.map(async (it) => ({
        ...it,
        text: await Mutashabihat.text(it.surah, it.ayah),
      })));
      if (!this.selectedVerse || this.selectedVerse.key !== key) return;
      panel.innerHTML = enriched.map((it) => `
        <div class="sm-mutashabih-item">
          <div class="sm-mutashabih-ref">🔗 ${esc(it.label)}</div>
          ${it.text ? `<div class="sm-mutashabih-text" dir="rtl">${esc(it.text)}</div>` : ''}
        </div>
      `).join('');
    } catch (e) {
      panel.innerHTML = `<div class="sm-mutashabih-empty">${esc(isEn ? 'Failed to load Mutashabihat.' : 'تعذر تحميل المتشابهات.')}</div>`;
    }
  },

  renderVerseBarHtml() {
    const isEn = window.I18N && window.I18N.lang === 'en';
    if (!this.selectedVerse) {
      return `
        <div class="sm-verse-bar is-empty">
          <span>✨ ${esc(isEn
            ? 'Tap any verse to log a mistake, listen to Qari, or view Mutashabihat.'
            : (this.blurMode
              ? 'انقر على أي آية لكشفها مؤقتاً وتحديدها (خطأ · قارئ · متشابهات)'
              : 'انقر على أي آية لتحديدها (تسجيل خطأ · استماع للقارئ · متشابهات)'))}</span>
        </div>`;
    }
    const { surah, ayah, key } = this.selectedVerse;
    const isPlayingQari = this.activeQariKey === key && this.qariAudio && !this.qariAudio.paused;
    return `
      <div class="sm-verse-bar is-selected">
        <span class="sm-verse-bar-ref">${esc(isEn ? `Ayah ${ayah}` : `آية ${ayah}`)}</span>
        <div class="sm-verse-bar-actions">
          <button type="button" class="sm-bar-btn is-mistake" data-sm-mistake="${surah}:${ayah}">
            🔴 <span>${esc(isEn ? 'Mistake' : 'خطأ')}</span>
          </button>
          <button type="button" class="sm-bar-btn is-qari ${isPlayingQari ? 'is-playing' : ''}" data-sm-qari="${surah}:${ayah}">
            🔊 <span>${esc(isPlayingQari ? (isEn ? 'Stop' : 'إيقاف القارئ') : (isEn ? 'Qari' : 'القارئ'))}</span>
          </button>
          <button type="button" class="sm-bar-btn is-mutashabih" data-sm-mutashabih="${surah}:${ayah}">
            🔗 <span>${esc(isEn ? 'Similar' : 'متشابهات')}</span>
          </button>
        </div>
      </div>`;
  },

  updateSelectionUi() {
    const selKey = this.selectedVerse ? this.selectedVerse.key : null;
    document.querySelectorAll('#smart-mushaf-card .sm-ayah-inline').forEach((el) => {
      const k = el.dataset.key;
      const isSelected = k === selKey;
      const isPeeked = !this.blurMode || this.peekedKeys.has(k) || isSelected;
      el.classList.toggle('is-selected', isSelected);
      el.classList.toggle('is-blurred', this.blurMode && !isPeeked);
      el.classList.toggle('is-peeked', this.blurMode && isPeeked);
    });

    const barWrap = document.getElementById('sm-verse-bar-wrap');
    if (barWrap) {
      barWrap.innerHTML = this.renderVerseBarHtml();
      this.bindVerseBarEvents();
    }
  },

  bindVerseBarEvents() {
    const barWrap = document.getElementById('sm-verse-bar-wrap');
    if (!barWrap) return;

    barWrap.querySelectorAll('[data-sm-qari]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const [s, a] = btn.dataset.smQari.split(':').map(Number);
        this.toggleQari(s, a);
      });
    });

    barWrap.querySelectorAll('[data-sm-mistake]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const [s, a] = btn.dataset.smMistake.split(':').map(Number);
        if (typeof openMistakeModalForAyah === 'function') {
          openMistakeModalForAyah(this.page, s, a);
        }
      });
    });

    barWrap.querySelectorAll('[data-sm-mutashabih]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.loadMutashabihatForSelected();
      });
    });
  },

  bindAudioDock(player) {
    this.detachAudioListeners();
    if (!player) return;

    if (this.playbackRate && player.playbackRate !== this.playbackRate) {
      player.playbackRate = this.playbackRate;
    }

    const syncDockUi = () => {
      const isEn = window.I18N && window.I18N.lang === 'en';
      const toggleBtn = document.getElementById('sm-audio-toggle');
      const slider = document.getElementById('sm-audio-slider');
      const timeEl = document.getElementById('sm-audio-time');
      const dot = document.getElementById('sm-audio-dot');
      const statusTxt = document.getElementById('sm-audio-status');
      const dur = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 0;
      const cur = Number.isFinite(player.currentTime) ? player.currentTime : 0;
      const playing = !player.paused && !player.ended;

      if (toggleBtn) toggleBtn.textContent = playing ? '⏸️' : '▶️';
      if (dot) dot.classList.toggle('is-playing', playing);
      if (statusTxt) {
        statusTxt.textContent = playing
          ? (isEn ? 'Playing your recitation' : 'استماع لتلاوتك المسجلة')
          : (isEn ? 'Recording ready to review' : 'تسجيلك جاهز للمطابقة');
      }
      if (slider && dur > 0) {
        slider.value = String(Math.min(1000, Math.round((cur / dur) * 1000)));
      }
      if (timeEl) {
        timeEl.textContent = `${this.formatClock(cur)} / ${this.formatClock(dur)}`;
      }
    };

    const listeners = {
      timeupdate: syncDockUi,
      loadedmetadata: syncDockUi,
      durationchange: syncDockUi,
      play: syncDockUi,
      pause: syncDockUi,
      ended: syncDockUi,
    };
    Object.entries(listeners).forEach(([evt, fn]) => player.addEventListener(evt, fn));
    this._boundAudioEl = player;
    this._audioListeners = listeners;
    syncDockUi();

    document.getElementById('sm-audio-toggle')?.addEventListener('click', () => {
      if (player.paused || player.ended) {
        player.playbackRate = this.playbackRate || 1;
        const p = player.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } else {
        player.pause();
      }
    });

    document.getElementById('sm-audio-slider')?.addEventListener('input', (e) => {
      const dur = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 0;
      if (!dur) return;
      const val = Number(e.target.value) || 0;
      player.currentTime = (val / 1000) * dur;
      syncDockUi();
    });
  },

  render() {
    const card = document.getElementById('smart-mushaf-card');
    if (!card) return;
    this.detachAudioListeners();

    const isEn = window.I18N && window.I18N.lang === 'en';
    const page = this.page;
    const juz = (typeof getJuzForPage === 'function') ? getJuzForPage(page) : 1;
    const mistakeCount = (typeof sharedState !== 'undefined' && sharedState.badges && sharedState.badges[page]) || 0;
    const activeAudio = this.getActiveAudioElement();
    const recUrl = this.getActiveRecordingUrl();
    const summary = (typeof formatPageVerseSummary === 'function')
      ? formatPageVerseSummary(page, isEn)
      : '';
    const juzBadge = isEn ? `Juz ${juz}` : `الجزء ${juz}`;
    const verses = (typeof PageAuditor !== 'undefined' && PageAuditor.buildVerses)
      ? PageAuditor.buildVerses(page)
      : [];

    let versesHtml = '';
    if (!verses.length || (typeof PageAuditor !== 'undefined' && !PageAuditor.quranData)) {
      versesHtml = `<p class="hint" style="text-align:center; padding:2rem 0;">${esc(isEn ? 'Loading Uthmani Mushaf page…' : 'جاري تحميل آيات الصفحة بالخط العثماني…')}</p>`;
    } else {
      let lastSurah = null;
      let flowOpen = false;
      const chunks = [];
      verses.forEach((v) => {
        if (v.surah !== lastSurah) {
          if (flowOpen) {
            chunks.push('</div>');
            flowOpen = false;
          }
          chunks.push(`<div class="sm-surah-banner"><span>سورة ${esc(v.surahName)}</span></div>`);
          chunks.push('<div class="sm-verses-flow" dir="rtl">');
          flowOpen = true;
          lastSurah = v.surah;
        }
        const isSelected = this.selectedVerse && this.selectedVerse.key === v.key;
        const isPeeked = !this.blurMode || this.peekedKeys.has(v.key) || isSelected;
        chunks.push(`
          <span class="sm-ayah-inline ${this.blurMode && !isPeeked ? 'is-blurred' : ''} ${this.blurMode && isPeeked ? 'is-peeked' : ''} ${isSelected ? 'is-selected' : ''}" data-surah="${v.surah}" data-ayah="${v.ayah}" data-key="${v.key}">
            <span class="sm-ayah-text">${esc(v.text || '…')}</span><span class="sm-ayah-num">﴿${v.ayah}﴾</span>
          </span> `);
      });
      if (flowOpen) chunks.push('</div>');
      versesHtml = chunks.join('');
    }

    const mistakePillHtml = `<span class="sm-mistake-pill" id="sm-mistake-count-pill">🔴 ${esc(isEn ? `Mistakes: ${mistakeCount}` : `أخطاء: ${mistakeCount}`)}</span>`;

    const audioDockHtml = recUrl ? `
      <div class="sm-audio-dock">
        <div class="sm-audio-dock-head">
          <span class="sm-audio-status-wrap">
            <span class="sm-audio-dot" id="sm-audio-dot"></span>
            <span id="sm-audio-status">${esc(isEn ? 'Recording ready to review' : 'تسجيلك جاهز للمطابقة')}</span>
          </span>
          <div class="sm-dock-right">
            ${mistakePillHtml}
            <div class="sm-speed-pills">
              ${[1, 1.25, 1.5].map((r) => `
                <button type="button" class="stage-speed-btn ${this.playbackRate === r ? 'active' : ''}" data-sm-speed="${r}">${r}×</button>
              `).join('')}
            </div>
          </div>
        </div>
        <div class="sm-audio-player-row" dir="ltr">
          <button type="button" class="sm-audio-toggle-btn" id="sm-audio-toggle" aria-label="Play or pause">▶️</button>
          <input type="range" class="sm-audio-slider" id="sm-audio-slider" min="0" max="1000" value="0" />
          <span class="sm-audio-time" id="sm-audio-time">00:00 / 00:00</span>
        </div>
      </div>` : `
      <div class="sm-status-strip">
        ${mistakePillHtml}
        <span class="sm-status-hint">${esc(isEn ? 'No recording yet — tap any ayah to audit' : 'تصفح ومطابقة النص · انقر أي آية للأدوات')}</span>
      </div>`;

    card.innerHTML = `
      <div class="sm-sheet-handle" aria-hidden="true"></div>
      <div class="sm-header">
        <div class="sm-title-block">
          <div class="sm-title-line">
            <h3>📖 ${esc(isEn ? `Page ${page}` : `صفحة ${page}`)}</h3>
            <span class="sm-juz-pill">${esc(juzBadge)}</span>
          </div>
          ${summary ? `<span class="sm-subtitle">${esc(summary)}</span>` : ''}
        </div>
        <div class="sm-controls">
          <button type="button" class="sm-ctrl-btn ${this.blurMode ? 'is-active' : ''}" id="sm-btn-blur" title="${esc(isEn ? 'Blur-Peek Test Mode' : 'وضع الاختبار (تضبيب الآيات)')}">
            👁️ <span>${esc(isEn ? 'Test' : 'اختبار')}</span>
          </button>
          <button type="button" class="sm-ctrl-btn" id="sm-btn-zoom-out" title="${esc(isEn ? 'Smaller text' : 'تصغير الخط')}">A-</button>
          <button type="button" class="sm-ctrl-btn" id="sm-btn-zoom-in" title="${esc(isEn ? 'Larger text' : 'تكبير الخط')}">A+</button>
          <button type="button" class="sheet-close" id="sm-btn-close" aria-label="${esc(isEn ? 'Close' : 'إغلاق')}">✕</button>
        </div>
      </div>

      ${audioDockHtml}

      <div class="sm-scroll-area" id="smart-mushaf-scroll">
        <div class="sm-paper sm-paper-ornate" id="smart-mushaf-paper" style="--sm-font-scale:${this.fontScale};" dir="rtl">
          <div class="sm-verses-list">${versesHtml}</div>
          <div id="sm-verse-bar-wrap">${this.renderVerseBarHtml()}</div>
          <div id="sm-mutashabih-panel" class="sm-mutashabih-panel hidden" dir="rtl"></div>
        </div>
      </div>

      <div class="sm-footer">
        <button type="button" class="btn btn-ghost sm-nav-btn" id="sm-btn-prev" ${page <= 1 ? 'disabled' : ''}>‹ ${page > 1 ? (isEn ? `p.${page - 1}` : `ص ${page - 1}`) : ''}</button>
        <button type="button" class="btn btn-primary sm-done-btn" id="sm-btn-return">${esc(isEn ? 'Back to Recitation' : 'العودة للتلاوة')}</button>
        <button type="button" class="btn btn-ghost sm-nav-btn" id="sm-btn-next" ${page >= 604 ? 'disabled' : ''}>${page < 604 ? (isEn ? `p.${page + 1}` : `ص ${page + 1}`) : ''} ›</button>
      </div>
    `;

    document.getElementById('sm-btn-close')?.addEventListener('click', () => this.close());
    document.getElementById('sm-btn-return')?.addEventListener('click', () => this.close());
    document.getElementById('sm-btn-prev')?.addEventListener('click', () => this.goToPage(page - 1));
    document.getElementById('sm-btn-next')?.addEventListener('click', () => this.goToPage(page + 1));
    document.getElementById('sm-btn-zoom-out')?.addEventListener('click', () => this.changeZoom(-0.1));
    document.getElementById('sm-btn-zoom-in')?.addEventListener('click', () => this.changeZoom(0.1));
    document.getElementById('sm-btn-blur')?.addEventListener('click', () => {
      this.blurMode = !this.blurMode;
      this.peekedKeys.clear();
      this.render();
    });

    if (activeAudio) {
      this.bindAudioDock(activeAudio);
    }

    card.querySelectorAll('[data-sm-speed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rate = Number(btn.dataset.smSpeed) || 1;
        this.playbackRate = rate;
        if (typeof PageAuditor !== 'undefined' && typeof PageAuditor.setPlaybackRate === 'function') {
          PageAuditor.setPlaybackRate(rate);
        } else if (window.HifzPage) {
          window.HifzPage.playbackRate = rate;
        }
        if (activeAudio) activeAudio.playbackRate = rate;
        card.querySelectorAll('[data-sm-speed]').forEach((b) => b.classList.toggle('active', Number(b.dataset.smSpeed) === rate));
      });
    });

    card.querySelectorAll('.sm-ayah-inline').forEach((el) => {
      el.addEventListener('click', () => {
        const s = parseInt(el.dataset.surah, 10);
        const a = parseInt(el.dataset.ayah, 10);
        const key = el.dataset.key;
        const alreadySelected = this.selectedVerse && this.selectedVerse.key === key;
        this.selectedVerse = { surah: s, ayah: a, key };
        if (this.blurMode) {
          if (alreadySelected && this.peekedKeys.has(key)) {
            this.peekedKeys.delete(key);
          } else {
            this.peekedKeys.add(key);
          }
        }
        const mPanel = document.getElementById('sm-mutashabih-panel');
        if (mPanel) mPanel.classList.add('hidden');
        this.updateSelectionUi();
      });
    });

    this.bindVerseBarEvents();
  },
};

function openMushafModal(pageNumber) {
  SmartMushaf.open(pageNumber);
}

/* ---------------- 8c. Keyboard Navigation Engine ---------------- */

function initKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;

    const mistakeModal = document.getElementById('mistake-modal');
    const smartMushafSheet = document.getElementById('smart-mushaf-sheet');

    if (e.key === 'Escape') {
      if (mistakeModal && !mistakeModal.classList.contains('hidden')) {
        closeMistakeModal();
        return;
      }
      if (smartMushafSheet && !smartMushafSheet.classList.contains('hidden')) {
        SmartMushaf.close();
        return;
      }
      return;
    }

    if ((mistakeModal && !mistakeModal.classList.contains('hidden')) || (smartMushafSheet && !smartMushafSheet.classList.contains('hidden'))) {
      return;
    }

    if (e.key === 'ArrowLeft') {
      const nextBtn = document.getElementById('btn-next-page');
      if (nextBtn) nextBtn.click();
    } else if (e.key === 'ArrowRight') {
      const prevBtn = document.getElementById('btn-prev-page');
      if (prevBtn) prevBtn.click();
    } else if (e.key === 'Enter' || e.key === ' ') {
      const addRepBtn = document.getElementById('btn-add-rep');
      const compBtn = document.getElementById('btn-complete-page');
      if (addRepBtn && !addRepBtn.disabled) {
        if (e.key === ' ') e.preventDefault();
        addRepBtn.click();
      } else if (compBtn && !compBtn.disabled) {
        compBtn.click();
      }
    } else if (e.key === 'u' || e.key === 'U' || e.key === 'ع') {
      const undoRepBtn = document.getElementById('btn-undo-rep');
      const undoBtn = document.getElementById('btn-undo-page');
      if (undoRepBtn && !undoRepBtn.disabled) {
        undoRepBtn.click();
      } else if (undoBtn && !undoBtn.disabled) {
        undoBtn.click();
      }
    } else if (e.key === 'm' || e.key === 'M' || e.key === 'ة') {
      const mistBtn = document.getElementById('btn-open-mistake');
      if (mistBtn) mistBtn.click();
    } else if (e.key === 'f' || e.key === 'F') {
      if (document.getElementById('btn-focus')) {
        e.preventDefault();
        toggleFocusMode();
      }
    } else if (e.key === 'n' || e.key === 'N') {
      const pnToggle = document.getElementById('pn-toggle');
      if (pnToggle) {
        e.preventDefault();
        pnToggle.click();
        if (window.PageNotes && PageNotes.collapsed === false) {
          const ta = document.getElementById('pn-note');
          if (ta) ta.focus();
        }
      }
    }
  });
}

/* ---------------- 8d. Focus Mode & Sticky Action Bar ---------------- */

function syncHeaderHeightVar() {
  const header = document.querySelector('.app-header');
  if (!header) return;
  const h = document.body.classList.contains('focus-mode') ? 0 : header.offsetHeight;
  document.documentElement.style.setProperty('--header-h', h + 'px');
}

function applyFocusMode(on) {
  document.body.classList.toggle('focus-mode', on);

  let exit = document.getElementById('focus-exit');
  if (on) {
    if (!exit) {
      exit = document.createElement('button');
      exit.id = 'focus-exit';
      exit.type = 'button';
      exit.className = 'focus-exit-btn';
      exit.innerHTML = '✕ ' + (window.I18N ? I18N.t('focus_exit') : 'إنهاء وضع التركيز');
      exit.addEventListener('click', () => applyFocusMode(false));
      document.body.appendChild(exit);
    }
    exit.classList.remove('hidden');
  } else if (exit) {
    exit.classList.add('hidden');
  }

  try { localStorage.setItem('rh_focus_mode', on ? '1' : '0'); } catch (e) {}
  requestAnimationFrame(syncHeaderHeightVar);
}

function toggleFocusMode() {
  applyFocusMode(!document.body.classList.contains('focus-mode'));
}

function initFocusMode() {
  let on = false;
  try { on = localStorage.getItem('rh_focus_mode') === '1'; } catch (e) {}

  syncHeaderHeightVar();
  window.addEventListener('resize', syncHeaderHeightVar);

  // Delegated so it keeps working after the stage re-renders.
  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('#btn-focus') : null;
    if (btn) {
      e.preventDefault();
      toggleFocusMode();
    }
  });

  if (on) applyFocusMode(true);
}

/* ---------------- 8b. Password reveal controls ---------------- */

function initPasswordToggles() {
  const toggles = Array.from(document.querySelectorAll('[data-password-toggle]'));
  if (!toggles.length) return;

  function labelFor(shown) {
    if (window.I18N) return I18N.t(shown ? 'toggle_hide_password' : 'toggle_show_password');
    return shown ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور';
  }

  function syncToggle(btn) {
    const input = document.getElementById(btn.getAttribute('data-password-toggle'));
    if (!input) return;
    const shown = input.type === 'text';
    const label = labelFor(shown);
    btn.setAttribute('aria-pressed', shown ? 'true' : 'false');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  }

  toggles.forEach((btn) => {
    const input = document.getElementById(btn.getAttribute('data-password-toggle'));
    if (!input) return;
    btn.addEventListener('click', () => {
      const caret = input.selectionStart;
      input.type = input.type === 'password' ? 'text' : 'password';
      syncToggle(btn);
      try {
        input.focus({ preventScroll: true });
        if (caret !== null) input.setSelectionRange(caret, caret);
      } catch (e) {
        input.focus();
      }
    });
    syncToggle(btn);
  });

  if (window.I18N && !window._pwToggleLangBound) {
    window._pwToggleLangBound = true;
    I18N.onChange(() => toggles.forEach(syncToggle));
  }
}

/* ---------------- 9. DOM Ready Initialization ---------------- */

document.addEventListener('DOMContentLoaded', () => {
  initThemeEngine();
  initWakeLockEngine();
  AudioEngine.init();
  initKeyboardShortcuts();
  initFocusMode();
  initPWAEngine();
  initPasswordToggles();

  // Route by current page element
  if (document.getElementById('register-form')) {
    initAuthPage();
  } else if (document.getElementById('tasks-grid')) {
    initDashboard();
  } else if (document.body.dataset.taskType && document.body.dataset.taskType !== 'PAGE_TAMKIN') {
    // PAGE_TAMKIN has its own controller (js/consolidation.js) and markup.
    initDedicatedTaskPage(document.body.dataset.taskType);
  }

  // Re-sync when crossing the 6:00 AM logical day boundary or restoring from BFCache
  let rolloverSyncInFlight = false;
  const syncAcrossDayBoundary = async (forceRefresh = false) => {
    if (rolloverSyncInFlight || document.hidden) return;
    const isDash = !!document.getElementById('tasks-grid');
    const activeType = document.body && document.body.dataset ? document.body.dataset.taskType : '';
    const isTaskPage = !!(activeType && activeType !== 'PAGE_TAMKIN');
    if (!isDash && !isTaskPage) return;

    const currentLogicalDay = getClientLogicalDateStr();
    const dayRolled = !!(lastSharedFetchLogicalDate && currentLogicalDay !== lastSharedFetchLogicalDate);
    if (!forceRefresh && !dayRolled) return;

    if (typeof AudioRecorder !== 'undefined' && AudioRecorder && AudioRecorder.recording) return;

    rolloverSyncInFlight = true;
    try {
      await loadSharedData();
      if (isDash) {
        renderDashboardUI();
      } else if (isTaskPage) {
        renderTaskPage(activeType);
      }
    } catch (e) {
      // Non-fatal: 401 redirects automatically; transient errors stay quiet
    } finally {
      rolloverSyncInFlight = false;
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncAcrossDayBoundary(false);
  });
  window.addEventListener('focus', () => syncAcrossDayBoundary(false));
  window.addEventListener('pageshow', (e) => {
    syncAcrossDayBoundary(!!(e && e.persisted));
  });
});
