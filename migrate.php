<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - administrator migration runner.
 *
 * Why this page exists: setup.php intentionally locks itself after the first
 * successful install, so it cannot be used for ordinary code upgrades. This
 * page applies migration v14 (including v7-v13) to an existing database without
 * deleting config/installed.lock or re-enabling the installer.
 *
 * Security:
 *   - Only a signed-in administrator may run it.
 *   - The migration is triggered by a CSRF-protected POST, never by a GET.
 *   - config/ itself stays denied over HTTP.
 *
 * Delete this file after the migration if you prefer; keep it if you want a
 * safe place to apply future migrations.
 */

@ini_set('display_errors', '0');
error_reporting(E_ALL);
@set_time_limit(0);

header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store, max-age=0');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: SAMEORIGIN');
header('Referrer-Policy: strict-origin-when-cross-origin');

require __DIR__ . '/config/database.php';
require_once __DIR__ . '/config/auth.php';

function mh_h($value): string
{
    return htmlspecialchars((string) $value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/** Current v20 readiness, without assuming the columns already exist. */
function mh_schema(PDO $pdo): array
{
    $out = [
        'users'           => false,
        'table'           => false,
        'practice_count'  => false,
        'practice_target' => false,
        'enum'            => '',
        'enum_values'     => [],
        'index'           => false,
        'kalimaat_table'  => false,
        'kalimaat_session' => false,
        'kalimaat_tested_at' => false,
        'kalimaat_cycles_table' => false,
        'kalimaat_attempts_table' => false,
        'gate_column'     => false,
        'waqf_table'      => false,
        'waqf_gate_column' => false,
        'rub_session_table' => false,
        'rub_results_table' => false,
        'rub_stats_table' => false,
        'rub_word_misses_table' => false,
        'rub_exercise_enum' => false,
        'consolidation_pages_table' => false,
        'consolidation_selections_table' => false,
        'page_task_enum' => false,
        'daily_escalated_pages' => false,
        'tafreet_logs_table' => false,
        'user_absences_table' => false,
        'tafreet_column' => false,
        'prayer_recitations_table' => false,
        'prayer_cycle_column' => false,
        'tafreet_redemptions_table' => false,
        'clean_streak_columns' => false,
        'special_attention_table' => false,
        'ready'           => false,
    ];

    try {
        $out['users'] = (bool) $pdo->query("SHOW TABLES LIKE 'users'")->fetchColumn();
        $out['kalimaat_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'kalimaat_progress'")->fetchColumn();
        $out['kalimaat_cycles_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'kalimaat_test_cycles'")->fetchColumn();
        $out['kalimaat_attempts_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'kalimaat_test_attempts'")->fetchColumn();
        $out['waqf_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'waqf_flags'")->fetchColumn();
        $out['rub_session_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'rub_sessions'")->fetchColumn();
        $out['rub_results_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'rub_results'")->fetchColumn();
        $out['rub_stats_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'rub_verse_stats'")->fetchColumn();
        $out['rub_word_misses_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'rub_word_misses'")->fetchColumn();
        $out['consolidation_pages_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'consolidation_pages'")->fetchColumn();
        $out['consolidation_selections_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'consolidation_selections'")->fetchColumn();
        $out['tafreet_logs_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'tafreet_logs'")->fetchColumn();
        $out['user_absences_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'user_absences'")->fetchColumn();
        $out['prayer_recitations_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'prayer_recitations'")->fetchColumn();
        $out['tafreet_redemptions_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'tafreet_redemptions'")->fetchColumn();
        $out['special_attention_table'] = (bool) $pdo->query("SHOW TABLES LIKE 'special_attention_pages'")->fetchColumn();
    } catch (Throwable $t) {
        $out['users'] = false;
    }

    try {
        if ($out['prayer_recitations_table']) {
            $prCycle = $pdo->query("SHOW COLUMNS FROM `prayer_recitations` LIKE 'cycle_number'")->fetch();
            $out['prayer_cycle_column'] = is_array($prCycle);
        }
    } catch (Throwable $t) {
        $out['prayer_cycle_column'] = false;
    }

    try {
        if ($out['rub_results_table']) {
            $exerciseColumn = $pdo->query("SHOW COLUMNS FROM `rub_results` LIKE 'exercise'")->fetch();
            $out['rub_exercise_enum'] = is_array($exerciseColumn)
                && strpos((string) ($exerciseColumn['Type'] ?? ''), 'INTERRUPT') !== false;
        }
    } catch (Throwable $t) {
        $out['rub_exercise_enum'] = false;
    }

    try {
        $taskCols = [];
        foreach ($pdo->query('SHOW COLUMNS FROM `daily_task_logs`') as $row) {
            $taskCols[strtolower((string) $row['Field'])] = $row;
        }
        $out['page_task_enum'] = isset($taskCols['task_type'])
            && strpos((string) ($taskCols['task_type']['Type'] ?? ''), "'PAGE_TAMKIN'") !== false;
        $out['daily_escalated_pages'] = isset($taskCols['escalated_pages']);
    } catch (Throwable $t) {
        $out['page_task_enum'] = false;
        $out['daily_escalated_pages'] = false;
    }

    try {
        $userCols = [];
        foreach ($pdo->query('SHOW COLUMNS FROM `users`') as $row) {
            $userCols[strtolower((string) $row['Field'])] = true;
        }
        $out['gate_column'] = isset($userCols['gate_mistake_id'], $userCols['gate_mistake_locked_at']);
        $out['waqf_gate_column'] = isset($userCols['gate_waqf_id'], $userCols['gate_waqf_locked_at']);
        $out['tafreet_column'] = isset($userCols['tafreet_count'], $userCols['rabt_base_pages']);
        $out['clean_streak_columns'] = isset($userCols['clean_streak_days'], $userCols['total_tafreet_redeemed'], $userCols['last_streak_completed_date']);
    } catch (Throwable $t) {
        $out['gate_column'] = false;
    }

    try {
        $kalCols = [];
        foreach ($pdo->query('SHOW COLUMNS FROM `kalimaat_progress`') as $row) {
            $kalCols[strtolower((string) $row['Field'])] = true;
        }
        $out['kalimaat_session'] = isset($kalCols['last_test_session']);
        $out['kalimaat_tested_at'] = isset($kalCols['last_tested_at']);
    } catch (Throwable $t) {
        $out['kalimaat_session'] = false;
        $out['kalimaat_tested_at'] = false;
    }

    $cols = [];
    try {
        foreach ($pdo->query('SHOW COLUMNS FROM `mistakes`') as $row) {
            $cols[strtolower((string) $row['Field'])] = $row;
        }
    } catch (Throwable $t) {
        return $out;
    }

    $out['table'] = true;
    $out['practice_count']  = isset($cols['practice_count']);
    $out['practice_target'] = isset($cols['practice_target']);
    $out['enum'] = (string) ($cols['mistake_type']['Type'] ?? '');

    if (preg_match_all("/'([^']+)'/", $out['enum'], $m)) {
        $out['enum_values'] = $m[1];
    }
    $lower = array_map('strtolower', $out['enum_values']);
    $required = ['ayah_mistake', 'transition_failure', 'mutashabihat'];
    $legacy   = ['tawaqquf', 'tashkeel', 'lafdh'];
    $hasRequired = count(array_intersect($required, $lower)) === count($required);
    $hasLegacy   = count(array_intersect($legacy, $lower)) > 0;

    $out['ready'] = $out['practice_count']
        && $out['practice_target']
        && $hasRequired
        && !$hasLegacy
        && $out['kalimaat_table']
        && $out['kalimaat_session']
        && $out['kalimaat_tested_at']
        && $out['kalimaat_cycles_table']
        && $out['kalimaat_attempts_table']
        && $out['gate_column']
        && $out['waqf_table']
        && $out['waqf_gate_column']
        && $out['rub_session_table']
        && $out['rub_results_table']
        && $out['rub_stats_table']
        && $out['rub_word_misses_table']
        && $out['rub_exercise_enum']
        && $out['consolidation_pages_table']
        && $out['consolidation_selections_table']
        && $out['page_task_enum']
        && $out['tafreet_logs_table']
        && $out['user_absences_table']
        && $out['tafreet_column']
        && $out['prayer_recitations_table']
        && $out['prayer_cycle_column']
        && $out['tafreet_redemptions_table']
        && $out['clean_streak_columns']
        && $out['special_attention_table']
        && $out['daily_escalated_pages'];

    try {
        foreach ($pdo->query('SHOW INDEX FROM `mistakes`') as $row) {
            if ((string) ($row['Key_name'] ?? '') === 'idx_mistakes_user_status_practice') {
                $out['index'] = true;
                break;
            }
        }
    } catch (Throwable $t) {
        $out['index'] = false;
    }

    return $out;
}

function mh_page_start(string $title): void
{
    ?>
<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title><?= mh_h($title) ?></title>
<style>
  :root { color-scheme: light dark; --accent:#0f766e; --line:#d8e3e1; --soft:#f2f8f7; --warn:#9a5b00; --warn-soft:#fff5e6; --ok:#166534; --ok-soft:#ecfdf3; --err:#9f1239; --err-soft:#fff1f2; }
  body { font-family: system-ui, "Segoe UI", Tahoma, sans-serif; margin:0; background:#f6faf9; color:#13302d; line-height:1.9; }
  main { max-width:900px; margin:0 auto; padding:2rem 1rem 4rem; }
  h1 { font-size:1.6rem; margin:0 0 .35rem; }
  h2 { font-size:1.1rem; margin:1.5rem 0 .5rem; }
  p, li { font-size:.95rem; }
  .card { background:#fff; border:1px solid var(--line); border-radius:14px; padding:1.1rem 1.2rem; margin:1rem 0; box-shadow:0 8px 24px rgba(15,118,110,.05); }
  .muted { color:#5b7370; font-size:.88rem; }
  .ok { background:var(--ok-soft); color:var(--ok); border:1px solid #b7e4c7; padding:.75rem .9rem; border-radius:10px; }
  .warn { background:var(--warn-soft); color:var(--warn); border:1px solid #f5d7a6; padding:.75rem .9rem; border-radius:10px; }
  .err { background:var(--err-soft); color:var(--err); border:1px solid #fecdd3; padding:.75rem .9rem; border-radius:10px; }
  ul.clean { list-style:none; padding:0; margin:0; }
  ul.clean li { display:flex; justify-content:space-between; gap:1rem; padding:.35rem 0; border-bottom:1px dashed #e7efee; }
  .pass { color:var(--ok); font-weight:800; }
  .fail { color:#b91c1c; font-weight:800; }
  button { border:0; border-radius:10px; padding:.7rem 1.1rem; font:inherit; font-weight:800; cursor:pointer; background:var(--accent); color:#fff; }
  button.secondary { background:#e7f3f1; color:#0f5b55; }
  code { background:#eef6f5; padding:.1rem .35rem; border-radius:5px; direction:ltr; display:inline-block; }
  .badge { display:inline-block; background:var(--soft); color:var(--accent); border:1px solid #cfe6e2; border-radius:999px; padding:.15rem .6rem; font-size:.78rem; font-weight:700; }
  .log { background:#0f172a; color:#dbeafe; border-radius:10px; padding:.8rem 1rem; font-family:ui-monospace,Consolas,monospace; font-size:.78rem; direction:ltr; text-align:left; max-height:360px; overflow:auto; white-space:pre-wrap; }
  .row { display:flex; gap:.6rem; flex-wrap:wrap; align-items:center; }
  a { color:var(--accent); }
</style>
</head>
<body><main>
    <?php
}

function mh_page_end(): void
{
    ?>
</main></body></html>
    <?php
}

/* -------------------------------------------------------------------------
 * Authentication
 * ---------------------------------------------------------------------- */
$schema = mh_schema($pdo);

if (!$schema['users']) {
    http_response_code(503);
    mh_page_start('رفيق الحفظ — الترقية');
    ?>
    <span class="badge">ترقية قاعدة البيانات</span>
    <h1>التطبيق غير مثبت بعد</h1>
    <div class="card">
      <p>جدول <code>users</code> غير موجود، لذلك لا توجد قاعدة بيانات جاهزة للترقية.</p>
      <p>افتح <a href="setup.php">setup.php</a> لإكمال التثبيت أولاً.</p>
    </div>
    <?php
    mh_page_end();
    exit;
}

$user = null;
try {
    $user = rh_current_user($pdo);
} catch (Throwable $t) {
    error_log('[Migrate auth] ' . $t->getMessage());
}

if (!$user) {
    http_response_code(401);
    mh_page_start('رفيق الحفظ — الترقية');
    ?>
    <span class="badge">ترقية قاعدة البيانات</span>
    <h1>يلزم تسجيل الدخول</h1>
    <div class="card">
      <p>هذه الصفحة مخصصة للمشرف. سجّل الدخول أولاً ثم أعد فتحها.</p>
      <p><a href="web/index.html">الانتقال إلى صفحة الدخول</a></p>
    </div>
    <?php
    mh_page_end();
    exit;
}

$userCols = rh_users_columns($pdo);
$hasRole = in_array('role', $userCols, true);
$active = strtoupper((string) ($user['status'] ?? 'ACTIVE')) === 'ACTIVE';
if (!$active || ($hasRole && !rh_is_admin($user))) {
    http_response_code(403);
    mh_page_start('رفيق الحفظ — الترقية');
    ?>
    <span class="badge">ترقية قاعدة البيانات</span>
    <h1>صلاحية غير كافية</h1>
    <div class="card">
      <p>يجب تسجيل الدخول بحساب مشرف (<code>ADMIN</code> أو <code>SUPER_ADMIN</code>) لتشغيل الترقية.</p>
      <p><a href="web/index.html">العودة إلى التطبيق</a></p>
    </div>
    <?php
    mh_page_end();
    exit;
}

/* -------------------------------------------------------------------------
 * CSRF
 * ---------------------------------------------------------------------- */
rh_session_start();
if (empty($_SESSION['rh_migrate_csrf'])) {
    $_SESSION['rh_migrate_csrf'] = bin2hex(random_bytes(24));
}
$csrf = (string) $_SESSION['rh_migrate_csrf'];

/* -------------------------------------------------------------------------
 * Run migration
 * ---------------------------------------------------------------------- */
$logs = [];
$stats = null;
$error = '';

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!hash_equals($csrf, (string) ($_POST['csrf'] ?? ''))) {
        $error = 'انتهت صلاحية النموذج. أعد تحميل الصفحة وحاول مرة أخرى.';
    } elseif ((string) ($_POST['action'] ?? '') !== 'migrate') {
        $error = 'إجراء غير معروف.';
    } elseif (!$schema['table']) {
        $error = 'جدول mistakes غير موجود. شغّل setup.php أولاً.';
    } else {
        try {
            require_once __DIR__ . '/config/migrate_v9.php';
            if (!function_exists('rh_migrate_v9')) {
                throw new RuntimeException('تعذر تحميل config/migrate_v9.php.');
            }
            $log = static function (string $message) use (&$logs): void {
                $logs[] = $message;
            };
            $stats = rh_migrate_v9($pdo, $log);
            require_once __DIR__ . '/config/migrate_v10.php';
            if (!function_exists('rh_migrate_v10')) {
                throw new RuntimeException('تعذر تحميل config/migrate_v10.php.');
            }
            $stats10 = rh_migrate_v10($pdo, $log);
            require_once __DIR__ . '/config/migrate_v11.php';
            if (!function_exists('rh_migrate_v11')) {
                throw new RuntimeException('Could not load config/migrate_v11.php.');
            }
            $stats11 = rh_migrate_v11($pdo, $log);
            require_once __DIR__ . '/config/migrate_v12.php';
            if (!function_exists('rh_migrate_v12')) {
                throw new RuntimeException('Could not load config/migrate_v12.php.');
            }
            $stats12 = rh_migrate_v12($pdo, $log);
            require_once __DIR__ . '/config/migrate_v13.php';
            if (!function_exists('rh_migrate_v13')) {
                throw new RuntimeException('Could not load config/migrate_v13.php.');
            }
            $stats13 = rh_migrate_v13($pdo, $log);
            require_once __DIR__ . '/config/migrate_v14.php';
            if (!function_exists('rh_migrate_v14')) {
                throw new RuntimeException('Could not load config/migrate_v14.php.');
            }
            $stats14 = rh_migrate_v14($pdo, $log);
            require_once __DIR__ . '/config/migrate_v15.php';
            if (!function_exists('rh_migrate_v15')) {
                throw new RuntimeException('تعذر تحميل ملف الترقية config/migrate_v15.php.');
            }
            $stats15 = rh_migrate_v15($pdo, $log);
            require_once __DIR__ . '/config/migrate_v16.php';
            if (!function_exists('rh_migrate_v16')) {
                throw new RuntimeException('تعذر تحميل ملف الترقية config/migrate_v16.php.');
            }
            $stats16 = rh_migrate_v16($pdo, $log);
            require_once __DIR__ . '/config/migrate_v17.php';
            if (!function_exists('rh_migrate_v17')) {
                throw new RuntimeException('تعذر تحميل ملف الترقية config/migrate_v17.php.');
            }
            $stats17 = rh_migrate_v17($pdo, $log);
            require_once __DIR__ . '/config/migrate_v18.php';
            if (!function_exists('rh_migrate_v18')) {
                throw new RuntimeException('تعذر تحميل ملف الترقية config/migrate_v18.php.');
            }
            $stats18 = rh_migrate_v18($pdo, $log);
            require_once __DIR__ . '/config/migrate_v19.php';
            if (!function_exists('rh_migrate_v19')) {
                throw new RuntimeException('تعذر تحميل ملف الترقية config/migrate_v19.php.');
            }
            $stats19 = rh_migrate_v19($pdo, $log);
            require_once __DIR__ . '/config/migrate_v20.php';
            if (!function_exists('rh_migrate_v20')) {
                throw new RuntimeException('تعذر تحميل ملف الترقية config/migrate_v20.php.');
            }
            $stats20 = rh_migrate_v20($pdo, $log);
            foreach (['columns_added', 'indexes_added', 'tables_created', 'enum_updates'] as $statKey) {
                $stats[$statKey] = (int) ($stats[$statKey] ?? 0) + (int) ($stats10[$statKey] ?? 0);
            }
            $stats['tables_created'] = (int) $stats['tables_created']
                + (int) ($stats11['tables_created'] ?? 0)
                + (int) ($stats12['tables_created'] ?? 0)
                + (int) ($stats13['tables_created'] ?? 0)
                + (int) ($stats14['tables_created'] ?? 0)
                + (int) ($stats15['tables_created'] ?? 0)
                + (int) ($stats16['tables_created'] ?? 0)
                + (int) ($stats18['tables_created'] ?? 0)
                + (int) ($stats19['tables_created'] ?? 0)
                + (int) ($stats20['tables_created'] ?? 0);
            $stats['columns_added'] = (int) $stats['columns_added']
                + (int) ($stats11['columns_added'] ?? 0)
                + (int) ($stats13['columns_added'] ?? 0)
                + (int) ($stats15['columns_added'] ?? 0)
                + (int) ($stats16['columns_added'] ?? 0)
                + (int) ($stats19['columns_added'] ?? 0)
                + (int) ($stats20['columns_added'] ?? 0);
            $stats['columns_modified'] = (int) ($stats17['columns_modified'] ?? 0);
            $stats['rows_updated'] = (int) ($stats['rows_updated'] ?? 0) + (int) ($stats17['rows_updated'] ?? 0);
            $stats['enum_updates'] = (int) ($stats['enum_updates'] ?? 0) + (int) ($stats13['enum_updates'] ?? 0) + (int) ($stats14['enum_updates'] ?? 0);
            $stats['mistakes_purged'] = (int) ($stats11['mistakes_purged'] ?? 0);
        } catch (Throwable $t) {
            error_log('[Migrate v20] ' . $t->getMessage());
            $error = $t->getMessage();
        }
        $schema = mh_schema($pdo);
    }
}

$enumDisplay = $schema['enum'] !== '' ? $schema['enum'] : '—';

mh_page_start('رفيق الحفظ — ترقية قاعدة البيانات');
?>
<span class="badge">ترقية قاعدة البيانات</span>
<h1>ترقية قاعدة البيانات إلى v20</h1>
<p class="muted">
  مرحباً <?= mh_h($user['name'] ?? $user['email'] ?? '') ?>. هذه الصفحة تطبّق ترقية v20
  (وتشمل v7 حتى v19) على قاعدة البيانات الحالية. لا تحذف
  <code>config/installed.lock</code> ولا تعيد تفعيل المثبّت.
</p>
<p class="warn" style="margin-top:0">
  خذ نسخة احتياطية من قاعدة البيانات قبل الترقية. الترقية آمنة ومتكررة، لكن النسخة
  الاحتياطية هي الخطوة الأولى دائماً.
</p>

<?php if ($error !== ''): ?>
  <div class="err"><?= mh_h($error) ?></div>
<?php endif; ?>

<div class="card">
  <h2 style="margin-top:0">حالة قاعدة البيانات</h2>
  <ul class="clean">
    <li><span>جدول <code>users</code></span><span class="<?= $schema['users'] ? 'pass' : 'fail' ?>"><?= $schema['users'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>mistakes</code></span><span class="<?= $schema['table'] ? 'pass' : 'fail' ?>"><?= $schema['table'] ? '✓' : '✗' ?></span></li>
    <li><span>العمود <code>practice_count</code></span><span class="<?= $schema['practice_count'] ? 'pass' : 'fail' ?>"><?= $schema['practice_count'] ? '✓' : '✗' ?></span></li>
    <li><span>العمود <code>practice_target</code></span><span class="<?= $schema['practice_target'] ? 'pass' : 'fail' ?>"><?= $schema['practice_target'] ? '✓' : '✗' ?></span></li>
    <li><span>فهرس <code>idx_mistakes_user_status_practice</code></span><span class="<?= $schema['index'] ? 'pass' : 'fail' ?>"><?= $schema['index'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>kalimaat_progress</code></span><span class="<?= $schema['kalimaat_table'] ? 'pass' : 'fail' ?>"><?= $schema['kalimaat_table'] ? '✓' : '✗' ?></span></li>
    <li><span>العمود <code>kalimaat_progress.last_test_session</code></span><span class="<?= $schema['kalimaat_session'] ? 'pass' : 'fail' ?>"><?= $schema['kalimaat_session'] ? '✓' : '✗' ?></span></li>
    <li><span>العمود <code>kalimaat_progress.last_tested_at</code></span><span class="<?= $schema['kalimaat_tested_at'] ? 'pass' : 'fail' ?>"><?= $schema['kalimaat_tested_at'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>kalimaat_test_cycles</code></span><span class="<?= $schema['kalimaat_cycles_table'] ? 'pass' : 'fail' ?>"><?= $schema['kalimaat_cycles_table'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>kalimaat_test_attempts</code></span><span class="<?= $schema['kalimaat_attempts_table'] ? 'pass' : 'fail' ?>"><?= $schema['kalimaat_attempts_table'] ? '✓' : '✗' ?></span></li>
    <li><span>عمودا <code>users.gate_mistake_*</code></span><span class="<?= $schema['gate_column'] ? 'pass' : 'fail' ?>"><?= $schema['gate_column'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>waqf_flags</code></span><span class="<?= $schema['waqf_table'] ? 'pass' : 'fail' ?>"><?= $schema['waqf_table'] ? '✓' : '✗' ?></span></li>
    <li><span>عمودا <code>users.gate_waqf_*</code></span><span class="<?= $schema['waqf_gate_column'] ? 'pass' : 'fail' ?>"><?= $schema['waqf_gate_column'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>rub_sessions</code></span><span class="<?= $schema['rub_session_table'] ? 'pass' : 'fail' ?>"><?= $schema['rub_session_table'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>rub_results</code></span><span class="<?= $schema['rub_results_table'] ? 'pass' : 'fail' ?>"><?= $schema['rub_results_table'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>rub_verse_stats</code></span><span class="<?= $schema['rub_stats_table'] ? 'pass' : 'fail' ?>"><?= $schema['rub_stats_table'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>rub_word_misses</code></span><span class="<?= $schema['rub_word_misses_table'] ? 'pass' : 'fail' ?>"><?= $schema['rub_word_misses_table'] ? '✓' : '✗' ?></span></li>
    <li><span>تحديات <code>rub_results.exercise</code> المتقدمة</span><span class="<?= $schema['rub_exercise_enum'] ? 'pass' : 'fail' ?>"><?= $schema['rub_exercise_enum'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>consolidation_selections</code></span><span class="<?= $schema['consolidation_selections_table'] ? 'pass' : 'fail' ?>"><?= $schema['consolidation_selections_table'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول <code>consolidation_pages</code></span><span class="<?= $schema['consolidation_pages_table'] ? 'pass' : 'fail' ?>"><?= $schema['consolidation_pages_table'] ? '✓' : '✗' ?></span></li>
    <li><span>نوع المهمة <code>PAGE_TAMKIN</code></span><span class="<?= $schema['page_task_enum'] ? 'pass' : 'fail' ?>"><?= $schema['page_task_enum'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول أيام التفريط <code>tafreet_logs</code></span><span class="<?= $schema['tafreet_logs_table'] ? 'pass' : 'fail' ?>"><?= $schema['tafreet_logs_table'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول الغياب المخطط <code>user_absences</code></span><span class="<?= $schema['user_absences_table'] ? 'pass' : 'fail' ?>"><?= $schema['user_absences_table'] ? '✓' : '✗' ?></span></li>
    <li><span>أعمدة التفريط والربط في <code>users</code></span><span class="<?= $schema['tafreet_column'] ? 'pass' : 'fail' ?>"><?= $schema['tafreet_column'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول تلاوة الصلاة <code>prayer_recitations</code></span><span class="<?= $schema['prayer_recitations_table'] ? 'pass' : 'fail' ?>"><?= $schema['prayer_recitations_table'] ? '✓' : '✗' ?></span></li>
    <li><span>عمود دورة التلاوة <code>prayer_recitations.cycle_number</code></span><span class="<?= $schema['prayer_cycle_column'] ? 'pass' : 'fail' ?>"><?= $schema['prayer_cycle_column'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول محو التفريط <code>tafreet_redemptions</code></span><span class="<?= $schema['tafreet_redemptions_table'] ? 'pass' : 'fail' ?>"><?= $schema['tafreet_redemptions_table'] ? '✓' : '✗' ?></span></li>
    <li><span>أعمدة سلسلة الالتزام في <code>users</code></span><span class="<?= $schema['clean_streak_columns'] ? 'pass' : 'fail' ?>"><?= $schema['clean_streak_columns'] ? '✓' : '✗' ?></span></li>
    <li><span>جدول صفحات العناية الخاصة <code>special_attention_pages</code></span><span class="<?= $schema['special_attention_table'] ? 'pass' : 'fail' ?>"><?= $schema['special_attention_table'] ? '✓' : '✗' ?></span></li>
    <li><span>عمود الصفحات المحولة <code>daily_task_logs.escalated_pages</code></span><span class="<?= $schema['daily_escalated_pages'] ? 'pass' : 'fail' ?>"><?= $schema['daily_escalated_pages'] ? '✓' : '✗' ?></span></li>
  </ul>
  <p class="muted" style="margin-bottom:0">نوع الخطأ الحالي: <code><?= mh_h($enumDisplay) ?></code></p>
</div>

<?php if (!$schema['table']): ?>
  <div class="warn">
    <strong>التطبيق غير مثبت بعد.</strong>
    شغّل <a href="setup.php">setup.php</a> أولاً، ثم عد إلى هذه الصفحة.
  </div>
<?php elseif ($schema['ready']): ?>
  <div class="ok">
    <strong>قاعدة البيانات جاهزة لـ v20.</strong>
    جداول تثبيت الصفحة، ونظام أيام التفريط، والإجازات والغياب المخطط، وضبط قاعدة الربط إلى ١٠ صفحات بحد أقصى ١٦-٢٠ صفحة، ونظام رفيق تلاوة الصلاة (v18)، وسلسلة الالتزام لمحو أيام التفريط (v19)، ونظام صفحات العناية الخاصة (v20) جاهزة تماماً. يمكنك إعادة تشغيل الترقية بأمان إذا أردت إصلاح أي شيء.
  </div>
  <?php if (!$schema['index']): ?>
    <div class="warn">
      الفهرس <code>idx_mistakes_user_status_practice</code> غير موجود. أعد تشغيل الترقية لإضافته.
    </div>
  <?php endif; ?>
  <div class="card">
    <form method="post" action="migrate.php" onsubmit="return confirm('إعادة تشغيل ترقية v20 آمنة ومتكررة. هل تريد المتابعة؟');">
      <input type="hidden" name="csrf" value="<?= mh_h($csrf) ?>">
      <input type="hidden" name="action" value="migrate">
      <button type="submit" class="secondary">إعادة تشغيل ترقية v20</button>
    </form>
  </div>
<?php else: ?>
  <div class="warn">
    <strong>الترقية مطلوبة.</strong>
    ستُضاف أعمدة عدّاد التكرار وجدول المواقف المعلّمة، ويُحوَّل نوع الخطأ إلى التصنيفات الثلاثة،
    وتُحذف البطاقات المكتملة نهائيًا عند 15/15، ويُضاف جدول تقدّم معاني الكلمات ودورات اختبارها،
    وجداول تثبيت الصفحة، ونظام أيام التفريط والغياب المخطط، وتحديث قاعدة الربط الأساسي إلى ١٠ صفحات،
    وجدول تلاوة الصلاة (v18)، ونظام سلسلة الالتزام ومحو أيام التفريط (v19)، وجدول صفحات العناية الخاصة وعمود الإحالة (v20).
    الترقية آمنة ومتكررة.
  </div>
  <div class="card">
    <form method="post" action="migrate.php">
      <input type="hidden" name="csrf" value="<?= mh_h($csrf) ?>">
      <input type="hidden" name="action" value="migrate">
      <button type="submit">تشغيل ترقية v20 الآن</button>
    </form>
    <p class="muted" style="margin-bottom:0">قد تستغرق الترقية بعض الثواني على قاعدة بيانات كبيرة. لا تغلق الصفحة.</p>
  </div>
<?php endif; ?>

<?php if ($stats !== null): ?>
  <div class="card">
    <h2 style="margin-top:0">نتيجة الترقية</h2>
    <div class="ok">
      <strong>تم تنفيذ الترقية.</strong>
      أعمدة مضافة: <?= (int) ($stats['columns_added'] ?? 0) ?> —
      فهارس مضافة: <?= (int) ($stats['indexes_added'] ?? 0) ?> —
      جداول منشأة: <?= (int) ($stats['tables_created'] ?? 0) ?> —
      تحديثات enum: <?= (int) ($stats['enum_updates'] ?? 0) ?> —
      أخطاء مكتملة محذوفة: <?= (int) ($stats['mistakes_purged'] ?? 0) ?>
    </div>
  </div>
<?php endif; ?>

<?php if ($logs): ?>
  <div class="card">
    <h2 style="margin-top:0">سجل التنفيذ</h2>
    <div class="log"><?= mh_h(implode("\n", $logs)) ?></div>
  </div>
<?php endif; ?>

<div class="card">
  <h2 style="margin-top:0">بعد الترقية</h2>
  <ol>
    <li>افتح <a href="api/health.php">api/health.php</a> وتأكد من <code>schema_ok: true</code>.</li>
    <li>أعد تحميل <a href="web/index.html">التطبيق</a> بقوة (أو امسح كاش المتصفح) لتحديث ملفات JavaScript وService Worker.</li>
    <li>اختبر تسجيل خطأ جديد، ثم بطاقة تدريب واحدة.</li>
  </ol>
  <p class="muted" style="margin-bottom:0">
    هذه الصفحة محمية بحساب المشرف ورمز CSRF. يمكنك حذف <code>migrate.php</code>
    بعد انتهاء الترقية، أو الاحتفاظ به للترقيات القادمة.
  </p>
</div>

<?php
mh_page_end();
