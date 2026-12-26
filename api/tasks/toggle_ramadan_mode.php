<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Toggle Ramadan Mode
 * POST JSON: { enabled: true|false, user_id?: int }
 *
 * When enabled:
 *   - All Rabt pages permanently move into Muraja'ah (rabt_base_pages = 0, rabt_extra_pages = 0).
 *   - Current Tikrar Ams and any started Hifz Jadid graduate into Muraja'ah.
 *   - Hifz Jadid, Tikrar Ams, and Rabt are locked.
 *   - Muraja'ah, Attention, Kalimaat, Prayer, Tafreet (+ Planned Absence), Flashcards stay active.
 *
 * When disabled:
 *   - Hifz Jadid, Tikrar Ams, and Rabt unlock.
 *   - Rabt starts at 0 and gradually rebuilds from new Hifz/Tikrar up to 10 pages
 *     before graduating pages to Muraja'ah again.
 */

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_ramadan.php';
require_once __DIR__ . '/_tafreet.php';

function json_out(int $code, array $payload): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE);
    exit;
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

$rawEnabled = $input['enabled'] ?? ($input['ramadan_mode'] ?? null);
if ($rawEnabled === null) {
    json_out(400, ['success' => false, 'error' => 'enabled (boolean) is required.']);
}
$enable = filter_var($rawEnabled, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
if ($enable === null) {
    json_out(400, ['success' => false, 'error' => 'enabled must be a boolean.']);
}

try {
    rh_ramadan_ensure_schema($pdo);
    $today = rh_today();

    // Audit past missed days under the current mode before switching.
    $tafreetAudit = rh_evaluate_tafreet($pdo, $userId, $today);
    if (!empty($tafreetAudit['deleted'])) {
        if (session_status() === PHP_SESSION_ACTIVE) {
            session_destroy();
        }
        json_out(403, [
            'success' => false,
            'code'    => 'ACCOUNT_DELETED_TAFREET',
            'error'   => 'تم حذف حسابك نهائياً لتجاوزك الحد المسموح به لأيام التفريط (٢٥ يوماً).',
        ]);
    }

    $pdo->beginTransaction();

    $stmt = $pdo->prepare(
        'SELECT `id`, `user_type`, `current_hifz_page`,
                COALESCE(`last_tikrar_page`, 0) AS `last_tikrar_page`,
                COALESCE(`rabt_base_pages`, 10) AS `rabt_base_pages`,
                COALESCE(`rabt_extra_pages`, 0) AS `rabt_extra_pages`,
                COALESCE(`ramadan_mode`, 0) AS `ramadan_mode`,
                `ramadan_mode_since`
         FROM `users` WHERE `id` = :id FOR UPDATE'
    );
    $stmt->execute([':id' => $userId]);
    $user = $stmt->fetch();
    if (!$user) {
        $pdo->rollBack();
        json_out(404, ['success' => false, 'error' => 'User not found.']);
    }

    $current    = (int) $user['current_hifz_page'];
    $lastTikrar = (int) $user['last_tikrar_page'];
    $rabtBase   = (int) $user['rabt_base_pages'];
    $rabtExtra  = (int) $user['rabt_extra_pages'];
    $wasEnabled = ((int) $user['ramadan_mode']) === 1;
    $since      = $user['ramadan_mode_since'] ? (string) $user['ramadan_mode_since'] : null;

    if ($enable && !$wasEnabled) {
        $newCurrent = $current;

        // If today's HIFZ_JADID task has been started, graduate it into memorized pool too.
        $hifzStmt = $pdo->prepare(
            "SELECT `id`, `start_page`, `end_page`, `is_completed`, `hifz_progress`, `completed_pages`, COALESCE(`repetition_count`, 0) AS `repetition_count`
             FROM `daily_task_logs`
             WHERE `user_id` = :u AND `task_type` = 'HIFZ_JADID' AND `task_date` = :d
             ORDER BY `id` DESC LIMIT 1"
        );
        $hifzStmt->execute([':u' => $userId, ':d' => $today]);
        $hifzRow = $hifzStmt->fetch();
        if ($hifzRow) {
            $hasProgress = ((int) $hifzRow['is_completed'] === 1)
                || ((int) $hifzRow['repetition_count'] > 0)
                || (!empty($hifzRow['completed_pages']) && $hifzRow['completed_pages'] !== '[]')
                || (!empty($hifzRow['hifz_progress']) && $hifzRow['hifz_progress'] !== '{}');
            if ($hasProgress) {
                $newCurrent = max($newCurrent, (int) $hifzRow['end_page']);
            }
        }

        // Graduate current Tikrar Ams & Hifz into Muraja'ah pool, and move all Rabt pages permanently to Muraja'ah.
        $newLastTikrar = max($lastTikrar, $newCurrent);
        $rabtBase = 0;
        $rabtExtra = 0;
        $since = $today;

        $upd = $pdo->prepare(
            'UPDATE `users`
             SET `current_hifz_page` = :cur,
                 `last_tikrar_page` = :tp,
                 `rabt_base_pages` = 0,
                 `rabt_extra_pages` = 0,
                 `ramadan_mode` = 1,
                 `ramadan_mode_since` = :since
             WHERE `id` = :id'
        );
        $upd->execute([
            ':cur'   => $newCurrent,
            ':tp'    => $newLastTikrar,
            ':since' => $since,
            ':id'    => $userId,
        ]);

        // Clear all uncompleted locked tasks (today and any earlier pending day-lock rows)
        // since their pages have now graduated into Muraja'ah and must not reappear when
        // Ramadan Mode is later turned off.
        $pdo->prepare(
            "DELETE FROM `daily_task_logs`
             WHERE `user_id` = :u AND `task_date` <= :d
               AND `task_type` IN ('HIFZ_JADID', 'TIKRAR_AMS', 'RABT')
               AND `is_completed` = 0"
        )->execute([':u' => $userId, ':d' => $today]);

        // If an uncompleted MURAJAAH row exists with 0 progress (today or earlier locked day),
        // remove it so get_daily_tasks regenerates it with the newly expanded pool.
        $mStmt = $pdo->prepare(
            "SELECT `id`, `is_completed`, `completed_pages`, COALESCE(`repetition_count`, 0) AS `repetition_count`
             FROM `daily_task_logs`
             WHERE `user_id` = :u AND `task_date` <= :d AND `task_type` = 'MURAJAAH' AND `is_completed` = 0"
        );
        $mStmt->execute([':u' => $userId, ':d' => $today]);
        foreach ($mStmt->fetchAll() as $mRow) {
            if ((int) $mRow['repetition_count'] === 0 && (empty($mRow['completed_pages']) || $mRow['completed_pages'] === '[]')) {
                $pdo->prepare('DELETE FROM `daily_task_logs` WHERE `id` = :id')->execute([':id' => (int) $mRow['id']]);
            }
        }

        $current = $newCurrent;
        $lastTikrar = $newLastTikrar;
    } elseif (!$enable && $wasEnabled) {
        $pdo->prepare('UPDATE `users` SET `ramadan_mode` = 0 WHERE `id` = :id')
            ->execute([':id' => $userId]);
    }

    $pdo->commit();

    json_out(200, [
        'success'            => true,
        'ramadan_mode'       => $enable,
        'ramadan_mode_since' => $since,
        'current_hifz_page'  => $current,
        'last_tikrar_page'   => $lastTikrar,
        'rabt_base_pages'    => $rabtBase,
        'rabt_extra_pages'   => $rabtExtra,
    ]);
} catch (Throwable $e) {
    if (isset($pdo) && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('[ToggleRamadanMode] ' . $e->getMessage());
    json_out(500, ['success' => false, 'error' => 'Server error. Please try again.']);
}
