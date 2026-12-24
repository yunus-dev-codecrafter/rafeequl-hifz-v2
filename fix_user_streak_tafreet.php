<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - One-Time Repair for Missed-Day Tafreet & Streak (2026-12-16 -> 2026-12-17)
 *
 * Scope: Authenticated user only (or matching يونس عبدالحميد when admin).
 * Upload to server root (htdocs/), open https://rafeequlhifz.infy.click/fix_user_streak_tafreet.php,
 * verify the preview, click Apply Repair, then delete this file from the server.
 */

header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store, max-age=0');

require __DIR__ . '/config/database.php';
require_once __DIR__ . '/config/auth.php';

$authUser = rh_current_user($pdo);
if (!$authUser) {
    ?>
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>تسجيل الدخول مطلوب — إصلاح التفريط والسلسلة</title>
      <style>
        body { font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; padding: 2rem; text-align: center; }
        .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 2rem; max-width: 460px; margin: 2rem auto; }
        a.btn { display: inline-block; background: #0f766e; color: #fff; padding: 0.65rem 1.4rem; border-radius: 8px; text-decoration: none; font-weight: 700; margin-top: 1rem; }
      </style>
    </head>
    <body>
      <div class="card">
        <h2>يلزم تسجيل الدخول أولاً</h2>
        <p>سجّل الدخول بحسابك في رفيق الحفظ ثم أعد فتح هذه الصفحة.</p>
        <a class="btn" href="web/index.html">الذهاب لتسجيل الدخول</a>
      </div>
    </body>
    </html>
    <?php
    exit;
}

$userId = (int) $authUser['id'];
$missedDateDefault = '2026-12-16';
rh_session_start();
if (empty($_SESSION['fix_streak_csrf']) || !is_string($_SESSION['fix_streak_csrf'])) {
    $_SESSION['fix_streak_csrf'] = bin2hex(random_bytes(24));
}
$csrf = $_SESSION['fix_streak_csrf'];

$h = static fn($v): string => htmlspecialchars((string) $v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

$stmt = $pdo->prepare(
    'SELECT `id`, `name`, `email`, `tafreet_count`, `clean_streak_days`,
            `last_tafreet_check_date`, `last_streak_completed_date`
     FROM `users` WHERE `id` = :u LIMIT 1'
);
$stmt->execute([':u' => $userId]);
$user = $stmt->fetch(PDO::FETCH_ASSOC);

if (!$user) {
    die('User record not found.');
}

// Check recent core logs and tafreet logs for inspection
$logsStmt = $pdo->prepare(
    "SELECT `id`, `task_date`, `task_type`, `start_page`, `end_page`, `is_completed`, `last_rollover_date`
     FROM `daily_task_logs`
     WHERE `user_id` = :u AND `task_type` IN ('HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH')
     ORDER BY `task_date` DESC, `id` DESC
     LIMIT 16"
);
$logsStmt->execute([':u' => $userId]);
$recentLogs = $logsStmt->fetchAll(PDO::FETCH_ASSOC);

// Detect if a date before today had last_rollover_date > task_date
$detectedMissedDate = $missedDateDefault;
foreach ($recentLogs as $rl) {
    $td = (string) $rl['task_date'];
    $rd = (string) ($rl['last_rollover_date'] ?? '');
    if ($td !== '' && $rd !== '' && $rd > $td) {
        $detectedMissedDate = $td;
        break;
    }
}

$tafStmt = $pdo->prepare(
    'SELECT `id`, `missed_date`, `reason`, `created_at`
     FROM `tafreet_logs` WHERE `user_id` = :u ORDER BY `missed_date` DESC, `id` DESC LIMIT 10'
);
$tafStmt->execute([':u' => $userId]);
$tafreetLogs = $tafStmt->fetchAll(PDO::FETCH_ASSOC);

$actionResult = null;
$actionError = null;

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $postedCsrf = (string) ($_POST['csrf_token'] ?? '');
    if (!hash_equals($csrf, $postedCsrf)) {
        $actionError = 'رمز الأمان (CSRF) غير صالح. حدّث الصفحة وحاول مرة أخرى.';
    } else {
        $targetMissedDate = trim((string) ($_POST['missed_date'] ?? $detectedMissedDate));
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $targetMissedDate)) {
            $actionError = 'تاريخ غير صالح.';
        } else {
            try {
                // 1. Backup affected tables scoped strictly to this user_id
                $pdo->exec(
                    "CREATE TABLE IF NOT EXISTS `users_backup_streak_fix` LIKE `users`"
                );
                $pdo->prepare("INSERT IGNORE INTO `users_backup_streak_fix` SELECT * FROM `users` WHERE `id` = :u")
                    ->execute([':u' => $userId]);

                $pdo->exec(
                    "CREATE TABLE IF NOT EXISTS `tafreet_logs_backup_streak_fix` LIKE `tafreet_logs`"
                );
                $pdo->prepare("INSERT IGNORE INTO `tafreet_logs_backup_streak_fix` SELECT * FROM `tafreet_logs` WHERE `user_id` = :u")
                    ->execute([':u' => $userId]);

                $pdo->beginTransaction();

                // 2. Record the missing يوم تفريط entry (idempotent via INSERT IGNORE)
                $ins = $pdo->prepare(
                    'INSERT IGNORE INTO `tafreet_logs` (`user_id`, `missed_date`, `reason`)
                     VALUES (:u, :d, :r)'
                );
                $ins->execute([
                    ':u' => $userId,
                    ':d' => $targetMissedDate,
                    ':r' => 'INCOMPLETE_TASKS',
                ]);
                $insertedStrike = $ins->rowCount() > 0;

                // 3. Synchronize users.tafreet_count from tafreet_logs
                $cntStmt = $pdo->prepare('SELECT COUNT(*) FROM `tafreet_logs` WHERE `user_id` = :u');
                $cntStmt->execute([':u' => $userId]);
                $trueTafreetCount = (int) $cntStmt->fetchColumn();

                // 4. Correct clean_streak_days: 2 -> 1 (broken at 6 AM, then +1 from morning catch-up)
                $currentStreak = (int) $user['clean_streak_days'];
                $newStreak = ($currentStreak > 1) ? 1 : $currentStreak;

                $upd = $pdo->prepare(
                    'UPDATE `users`
                     SET `tafreet_count` = :tc,
                         `clean_streak_days` = :cs
                     WHERE `id` = :u'
                );
                $upd->execute([
                    ':tc' => $trueTafreetCount,
                    ':cs' => $newStreak,
                    ':u'  => $userId,
                ]);

                $pdo->commit();

                // Refresh data for display
                $stmt->execute([':u' => $userId]);
                $user = $stmt->fetch(PDO::FETCH_ASSOC);
                $tafStmt->execute([':u' => $userId]);
                $tafreetLogs = $tafStmt->fetchAll(PDO::FETCH_ASSOC);

                $actionResult = [
                    'missed_date'        => $targetMissedDate,
                    'strike_inserted'    => $insertedStrike,
                    'new_tafreet_count'  => (int) $user['tafreet_count'],
                    'old_streak'         => $currentStreak,
                    'new_streak'         => (int) $user['clean_streak_days'],
                ];
            } catch (Throwable $e) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                $actionError = 'فشل التحديث: ' . $e->getMessage();
            }
        }
    }
}
?>
<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>إصلاح السلسلة ويوم التفريط — رفيق الحفظ</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; padding: 1.5rem; line-height: 1.6; }
    .wrap { max-width: 760px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 1.5rem; }
    h2 { margin-top: 0; color: #0f766e; }
    table { width: 100%; border-collapse: collapse; margin: 1rem 0; font-size: 0.9rem; }
    th, td { border: 1px solid #e2e8f0; padding: 0.5rem 0.65rem; text-align: right; }
    th { background: #f1f5f9; }
    .ok { background: #ecfdf5; border: 1px solid #10b981; color: #065f46; padding: 1rem; border-radius: 10px; margin: 1rem 0; }
    .err { background: #fef2f2; border: 1px solid #ef4444; color: #991b1b; padding: 1rem; border-radius: 10px; margin: 1rem 0; }
    .btn { background: #0f766e; color: #fff; border: none; padding: 0.75rem 1.5rem; border-radius: 8px; font-weight: 700; cursor: pointer; font-size: 1rem; }
    .btn:hover { background: #115e59; }
    .warn { background: #fffbeb; border: 1px solid #f59e0b; color: #92400e; padding: 0.8rem 1rem; border-radius: 8px; margin-top: 1rem; }
  </style>
</head>
<body>
  <div class="wrap">
    <h2>إصلاح يوم التفريط والسلسلة (حساب: <?= $h($user['name']) ?>)</h2>
    <p>البريد: <strong><?= $h($user['email']) ?></strong> (User ID: <?= (int) $user['id'] ?>)</p>

    <?php if ($actionResult): ?>
      <div class="ok">
        <strong>✓ تم الإصلاح بنجاح وأُخذت نسخة احتياطية قبل التعديل!</strong><br>
        • تاريخ يوم التفريط المسجل: <strong><?= $h($actionResult['missed_date']) ?></strong>
        (<?= $actionResult['strike_inserted'] ? 'تمت الإضافة الآن' : 'كان مسجلاً مسبقاً' ?>)<br>
        • رصيد أيام التفريط الحالي: <strong><?= $actionResult['new_tafreet_count'] ?> / 25</strong><br>
        • سلسلة الالتزام النظيف: <strong><?= $actionResult['old_streak'] ?> ← <?= $actionResult['new_streak'] ?> / 7</strong>
      </div>
      <div class="warn">
        <strong>مهم جداً:</strong> يرجى الآن <strong>حذف ملف <code>fix_user_streak_tafreet.php</code> من الخادم</strong>، ثم فتح <a href="web/dashboard.html">لوحة التحكم</a> للتحقق.
      </div>
    <?php elseif ($actionError): ?>
      <div class="err"><?= $h($actionError) ?></div>
    <?php endif; ?>

    <h3>الحالة الحالية في قاعدة البيانات</h3>
    <table>
      <tr><th>أيام التفريط (tafreet_count)</th><td><?= (int) $user['tafreet_count'] ?></td></tr>
      <tr><th>سلسلة الالتزام (clean_streak_days)</th><td><?= (int) $user['clean_streak_days'] ?></td></tr>
      <tr><th>آخر تاريخ فحص تفريط (last_tafreet_check_date)</th><td><?= $h($user['last_tafreet_check_date'] ?? 'NULL') ?></td></tr>
      <tr><th>آخر تاريخ احتساب سلسلة (last_streak_completed_date)</th><td><?= $h($user['last_streak_completed_date'] ?? 'NULL') ?></td></tr>
    </table>

    <?php if (!$actionResult): ?>
      <form method="post">
        <input type="hidden" name="csrf_token" value="<?= $h($csrf) ?>">
        <label for="missed_date">تاريخ اليوم المفقود لإضافة يوم تفريط له:</label>
        <input type="date" id="missed_date" name="missed_date" value="<?= $h($detectedMissedDate) ?>" required style="padding:0.4rem; margin:0 0.5rem;">
        <button type="submit" class="btn">تطبيق الإصلاح الآن (تسجيل يوم تفريط + تصحيح السلسلة إلى 1)</button>
      </form>
    <?php endif; ?>

    <h3>أحدث المهام الأساسية (daily_task_logs)</h3>
    <table>
      <tr><th>التاريخ</th><th>المهمة</th><th>من</th><th>إلى</th><th>مكتمل؟</th><th>last_rollover_date</th></tr>
      <?php foreach ($recentLogs as $rl): ?>
        <tr>
          <td><?= $h($rl['task_date']) ?></td>
          <td><?= $h($rl['task_type']) ?></td>
          <td><?= (int) $rl['start_page'] ?></td>
          <td><?= (int) $rl['end_page'] ?></td>
          <td><?= ((int) $rl['is_completed'] === 1) ? 'نعم' : 'لا' ?></td>
          <td><?= $h($rl['last_rollover_date'] ?? 'NULL') ?></td>
        </tr>
      <?php endforeach; ?>
    </table>

    <h3>سجل أيام التفريط (tafreet_logs)</h3>
    <table>
      <tr><th>missed_date</th><th>reason</th><th>created_at</th></tr>
      <?php foreach ($tafreetLogs as $tl): ?>
        <tr>
          <td><?= $h($tl['missed_date']) ?></td>
          <td><?= $h($tl['reason']) ?></td>
          <td><?= $h($tl['created_at']) ?></td>
        </tr>
      <?php endforeach; ?>
    </table>
  </div>
</body>
</html>
