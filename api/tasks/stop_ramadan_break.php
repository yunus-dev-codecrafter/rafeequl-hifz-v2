<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Stop a Ramadan Muraja'ah break
 * POST JSON: { mode: 'skip' | 'today', user_id?: int }
 *
 * mode = 'skip'  : end only the currently active 45-minute break.
 *                  Later division breaks still trigger normally.
 * mode = 'today' : end the current break and disable all remaining breaks
 *                  for today's Muraja'ah row. Breaks resume automatically
 *                  on tomorrow's new row.
 */

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_ramadan.php';
require_once __DIR__ . '/_attention.php';

if (!function_exists('json_out')) {
    function json_out(int $code, array $payload): void
    {
        http_response_code($code);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
        echo json_encode($payload, JSON_UNESCAPED_UNICODE);
        exit;
    }
}

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    json_out(405, ['success' => false, 'error' => 'Method not allowed. Use POST.']);
}

$input = $_GET;
$raw = file_get_contents('php://input');
if (is_string($raw) && $raw !== '') {
    $json = json_decode($raw, true);
    if (!is_array($json)) {
        json_out(400, ['success' => false, 'error' => 'Invalid JSON payload.']);
    }
    $input = array_merge($input, $json);
} elseif (!empty($_POST)) {
    $input = array_merge($input, $_POST);
}

$authUser = rh_require_login($pdo);
$userId   = rh_resolve_user_id($pdo, $authUser, $input['user_id'] ?? null);

$mode = strtolower(trim((string) ($input['mode'] ?? '')));
if (!in_array($mode, ['skip', 'today'], true)) {
    json_out(400, ['success' => false, 'error' => 'mode must be "skip" or "today".']);
}

try {
    rh_ramadan_ensure_schema($pdo);
    rh_ramadan_ensure_break_schema($pdo);
    rh_attention_ensure_schema($pdo);

    if (!rh_ramadan_is_enabled($pdo, $userId)) {
        json_out(400, [
            'success'  => false,
            'code'     => 'RAMADAN_MODE_OFF',
            'error'    => 'وضع رمضان غير مفعّل حالياً.',
            'error_en' => 'Ramadan Mode is not active.',
        ]);
    }

    $today = rh_today();
    // Update every active/pending Muraja'ah row for this user. The dashboard
    // and progress endpoint can resolve different rows when a rolled-over row
    // coexists with today's row; clearing only one would leave the UI locked.
    $stmt = $pdo->prepare(
        "SELECT `id`, `task_date`, `start_page`, `end_page`, `completed_pages`, `is_completed`,
                `ramadan_break_until`,
                COALESCE(`ramadan_breaks_used`, 0) AS `ramadan_breaks_used`,
                `ramadan_breaks_disabled_date`
         FROM `daily_task_logs`
         WHERE `user_id` = ? AND `task_type` = 'MURAJAAH'
           AND (`task_date` = ? OR (`task_date` < ? AND `is_completed` = 0))
         ORDER BY (`task_date` = ?) DESC, (`is_completed` = 1) ASC, `id` DESC"
    );
    $stmt->execute([$userId, $today, $today, $today]);
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
    if (empty($rows)) {
        json_out(404, [
            'success'  => false,
            'code'     => 'MURAJAAH_TASK_NOT_FOUND',
            'error'    => 'لا توجد مهمة مراجعة نشطة اليوم.',
            'error_en' => 'No active Muraja\'ah task found for today.',
        ]);
    }

    $ids = array_map(static fn(array $r): int => (int) $r['id'], $rows);
    $placeholders = implode(',', array_fill(0, count($ids), '?'));

    if ($mode === 'today') {
        $pdo->prepare(
            "UPDATE `daily_task_logs`
             SET `ramadan_break_until` = NULL, `ramadan_breaks_disabled_date` = ?
             WHERE `id` IN ($placeholders)"
        )->execute(array_merge([$today], $ids));
        foreach ($rows as &$r) {
            $r['ramadan_break_until'] = null;
            $r['ramadan_breaks_disabled_date'] = $today;
        }
        unset($r);
    } else {
        $pdo->prepare(
            "UPDATE `daily_task_logs`
             SET `ramadan_break_until` = NULL
             WHERE `id` IN ($placeholders)"
        )->execute($ids);
        foreach ($rows as &$r) {
            $r['ramadan_break_until'] = null;
        }
        unset($r);
    }

    // Use the row most likely displayed today for the returned break payload.
    $row = $rows[0];

    $start = (int) $row['start_page'];
    $end   = (int) $row['end_page'];
    $attentionLockedSet = rh_attention_locked_set($pdo, $userId);
    $attentionInRange = rh_attention_range_pages($attentionLockedSet, $start, $end);
    $totalNeeded = max(0, ($end - $start + 1) - count($attentionInRange));

    $completed = [];
    if (!empty($row['completed_pages'])) {
        $decoded = json_decode((string) $row['completed_pages'], true);
        if (is_array($decoded)) {
            $completed = array_map('intval', $decoded);
        }
    }
    $totalDone = 0;
    foreach ($completed as $cp) {
        if (empty($attentionLockedSet[$cp]) && $cp >= $start && $cp <= $end) {
            $totalDone++;
        }
    }

    json_out(200, [
        'success'       => true,
        'mode'          => $mode,
        'message_ar'    => $mode === 'today'
            ? 'تم إيقاف الاستراحة وكل استراحات اليوم. ستستأنف الاستراحات غداً تلقائياً.'
            : 'تم إنهاء الاستراحة الحالية. يمكنك متابعة المراجعة الآن.',
        'message_en'    => $mode === 'today'
            ? 'Current break ended and all breaks are stopped for today. Breaks resume automatically tomorrow.'
            : 'Current break ended. You can continue Muraja\'ah now.',
        'ramadan_break' => rh_ramadan_build_break_payload($row, $totalNeeded, $totalDone),
    ]);
} catch (Throwable $e) {
    error_log('[StopRamadanBreak Failed] ' . $e->getMessage());
    json_out(500, [
        'success'  => false,
        'error'    => 'تعذر إيقاف الاستراحة. حاول مرة أخرى.',
        'error_en' => 'Could not stop the break. Please try again.',
    ]);
}
