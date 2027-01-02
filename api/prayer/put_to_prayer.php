<?php
declare(strict_types=1);

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_prayer_helpers.php';
require_once __DIR__ . '/../tasks/_attention.php';
require_once __DIR__ . '/../tasks/_anti_procrastination.php';
require_once __DIR__ . '/../tasks/_tafreet.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['success' => false, 'error' => 'Method not allowed'], JSON_UNESCAPED_UNICODE);
    exit;
}

$authUser = rh_require_login($pdo);
$userId   = (int) $authUser['id'];
$raw = file_get_contents('php://input');
$body = $raw ? (json_decode($raw, true) ?: []) : [];
$taskId = (int) ($body['task_id'] ?? 0);
$page = (int) ($body['page'] ?? 0);
$clientTime = isset($body['client_time']) ? (string) $body['client_time'] : null;

if ($taskId <= 0 || $page < 1 || $page > 604) {
    json_out(400, ['success' => false, 'error' => 'Invalid task_id or page.']);
}

try {
    rh_prayer_v2_ensure_schema($pdo);
    rh_attention_ensure_schema($pdo);
    $pdo->beginTransaction();

    $tStmt = $pdo->prepare('SELECT * FROM `daily_task_logs` WHERE `id` = :id AND `user_id` = :u FOR UPDATE');
    $tStmt->execute([':id' => $taskId, ':u' => $userId]);
    $task = $tStmt->fetch(PDO::FETCH_ASSOC);
    if (!$task) {
        $pdo->rollBack();
        json_out(404, ['success' => false, 'error' => 'Task not found.']);
    }

    $taskType = (string) $task['task_type'];
    if ($taskType !== 'RABT' && $taskType !== 'MURAJAAH') {
        $pdo->rollBack();
        json_out(400, ['success' => false, 'error' => 'Put to Prayer is only available for Rabt and Muraja\'ah.']);
    }

    $startPage = (int) $task['start_page'];
    $endPage = (int) $task['end_page'];
    if ($page < $startPage || $page > $endPage) {
        $pdo->rollBack();
        json_out(400, ['success' => false, 'error' => 'Page is outside this task range.']);
    }

    // Enforce Anti-Procrastination lock: cannot escape into Prayer if the slot/task is already locked!
    $uStmt = $pdo->prepare('SELECT COALESCE(`ramadan_mode`, 0) AS `ramadan_mode` FROM `users` WHERE `id` = :u LIMIT 1');
    $uStmt->execute([':u' => $userId]);
    $ramadanMode = ((int) ($uStmt->fetchColumn() ?: 0)) === 1;

    $lockErr = rh_apm_check_lock($taskType, $page, $startPage, $endPage, $clientTime, $ramadanMode);
    if ($lockErr !== null) {
        $pdo->rollBack();
        json_out(403, [
            'success'    => false,
            'code'       => $lockErr['code'],
            'error'      => $lockErr['message_ar'],
            'message_ar' => $lockErr['message_ar'],
            'message_en' => $lockErr['message_en'],
        ]);
    }

    $completedPages = json_decode((string) ($task['completed_pages'] ?? '[]'), true);
    if (!is_array($completedPages)) $completedPages = [];
    $completedMap = array_flip(array_map('intval', $completedPages));
    if (isset($completedMap[$page])) {
        $pdo->rollBack();
        json_out(400, ['success' => false, 'error' => 'This page is already completed.']);
    }

    $attnLockedSet = rh_attention_locked_set($pdo, $userId);
    if (!empty($attnLockedSet[$page])) {
        $pdo->rollBack();
        json_out(400, ['success' => false, 'error' => 'This page is locked in Special Attention.']);
    }

    $taskDate = (string) $task['task_date'];
    $dupStmt = $pdo->prepare(
        "SELECT `id` FROM `prayer_late_pages`
         WHERE `user_id` = :u AND `page_number` = :p AND `task_date` = :d AND `status` = 'PENDING'
         LIMIT 1"
    );
    $dupStmt->execute([':u' => $userId, ':p' => $page, ':d' => $taskDate]);
    if ($dupStmt->fetch()) {
        $pdo->rollBack();
        json_out(200, ['success' => true, 'already_in_prayer' => true]);
    }

    $today = function_exists('rh_today') ? rh_today() : date('Y-m-d');
    $cycleKey = rh_prayer_current_cycle_key($pdo, $userId, $today);

    $pdo->prepare(
        "INSERT INTO `prayer_late_pages` (`user_id`, `page_number`, `source_task`, `task_id`, `task_date`, `cycle_key`, `status`)
         VALUES (:u, :p, :src, :tid, :d, :ck, 'PENDING')"
    )->execute([
        ':u'   => $userId,
        ':p'   => $page,
        ':src' => $taskType,
        ':tid' => $taskId,
        ':d'   => $taskDate,
        ':ck'  => $cycleKey,
    ]);

    // Recompute remaining required pages for this task (excluding attention + late prayer pages)
    $lateSet = rh_prayer_late_locked_set($pdo, $userId, $taskDate);
    $requiredPages = 0;
    $effectiveDone = 0;
    for ($p = $startPage; $p <= $endPage; $p++) {
        if (!empty($attnLockedSet[$p]) || !empty($lateSet[$p])) {
            continue;
        }
        $requiredPages++;
        if (isset($completedMap[$p])) {
            $effectiveDone++;
        }
    }
    $isNowDone = ($requiredPages <= 0 || $effectiveDone >= $requiredPages);
    $pdo->prepare('UPDATE `daily_task_logs` SET `is_completed` = :c WHERE `id` = :id')
        ->execute([':c' => $isNowDone ? 1 : 0, ':id' => $taskId]);

    $pdo->commit();
    json_out(200, [
        'success'      => true,
        'page'         => $page,
        'is_completed' => $isNowDone,
        'total_pages'  => $requiredPages,
    ]);
} catch (Throwable $t) {
    if (isset($pdo) && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('[Put To Prayer Error] ' . $t->getMessage());
    json_out(500, ['success' => false, 'error' => 'Unable to move page to prayer.']);
}
