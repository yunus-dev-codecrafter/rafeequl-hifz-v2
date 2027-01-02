<?php
declare(strict_types=1);

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_prayer_helpers.php';
require_once __DIR__ . '/../tasks/_attention.php';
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
$action = (string) ($body['action'] ?? '');

try {
    rh_prayer_v2_ensure_schema($pdo);
    rh_attention_ensure_schema($pdo);
    $pdo->beginTransaction();

    $stmt = $pdo->prepare('SELECT * FROM `prayer_attention_state` WHERE `user_id` = :u FOR UPDATE');
    $stmt->execute([':u' => $userId]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC) ?: null;

    if ($action === 'select_page') {
        $page = (int) ($body['page'] ?? 0);
        if ($page < 1 || $page > 604) {
            $pdo->rollBack();
            json_out(400, ['success' => false, 'error' => 'Invalid page number.']);
        }
        if ($row && !empty($row['page_number']) && (int) $row['page_number'] !== $page) {
            $pdo->rollBack();
            json_out(409, ['success' => false, 'error' => 'Complete the currently locked Attention page first.']);
        }
        $chk = $pdo->prepare(
            "SELECT `id` FROM `special_attention_pages`
             WHERE `user_id` = :u AND `page_number` = :p AND `status` != 'COMPLETED'
             LIMIT 1"
        );
        $chk->execute([':u' => $userId, ':p' => $page]);
        if (!$chk->fetch()) {
            $pdo->rollBack();
            json_out(404, ['success' => false, 'error' => 'Page is not pending in Special Attention.']);
        }

        if (!$row) {
            $pdo->prepare(
                'INSERT INTO `prayer_attention_state` (`user_id`, `page_number`, `quiz_passed`, `rakah_count`, `audit_passed`)
                 VALUES (:u, :p, 0, 0, 0)'
            )->execute([':u' => $userId, ':p' => $page]);
        } else {
            $pdo->prepare(
                'UPDATE `prayer_attention_state`
                 SET `page_number` = :p, `quiz_passed` = 0, `rakah_count` = 0, `audit_passed` = 0
                 WHERE `user_id` = :u'
            )->execute([':u' => $userId, ':p' => $page]);
        }
        $pdo->commit();
        json_out(200, ['success' => true, 'locked_page' => $page]);
    }

    if (!$row || empty($row['page_number'])) {
        $pdo->rollBack();
        json_out(400, ['success' => false, 'error' => 'No Attention page is currently selected.']);
    }

    $lockedPage = (int) $row['page_number'];

    if ($action === 'pass_quiz') {
        $pdo->prepare('UPDATE `prayer_attention_state` SET `quiz_passed` = 1 WHERE `user_id` = :u')
            ->execute([':u' => $userId]);
        $pdo->commit();
        json_out(200, ['success' => true, 'quiz_passed' => true]);
    }

    if ($action === 'pass_audit') {
        if ((int) $row['quiz_passed'] !== 1) {
            $pdo->rollBack();
            json_out(400, ['success' => false, 'error' => 'Pass the next-verse test first.']);
        }
        $pdo->prepare('UPDATE `prayer_attention_state` SET `audit_passed` = 1 WHERE `user_id` = :u')
            ->execute([':u' => $userId]);
        $pdo->commit();
        json_out(200, ['success' => true, 'audit_passed' => true]);
    }

    if ($action === 'complete_prayer') {
        if ((int) $row['quiz_passed'] !== 1) {
            $pdo->rollBack();
            json_out(400, ['success' => false, 'error' => 'Pass the next-verse test first.']);
        }
        if ((int) $row['audit_passed'] !== 1) {
            $pdo->rollBack();
            json_out(400, ['success' => false, 'error' => 'Record and pass the off-head voice audit before praying.']);
        }

        $newRakah = min(20, (int) $row['rakah_count'] + 2);
        $graduated = ($newRakah >= 20);

        if ($graduated) {
            // Graduate page from Special Attention -> returns to Rabt/Muraja'ah
            $now = date('Y-m-d H:i:s');
            $pdo->prepare(
                "UPDATE `special_attention_pages`
                 SET `status` = 'COMPLETED', `completed_at` = :now
                 WHERE `user_id` = :u AND `page_number` = :p AND `status` != 'COMPLETED'"
            )->execute([':now' => $now, ':u' => $userId, ':p' => $lockedPage]);

            $pdo->prepare('DELETE FROM `prayer_attention_state` WHERE `user_id` = :u')
                ->execute([':u' => $userId]);

            // Credit today's compulsory Special Attention daily requirement if active
            $today = function_exists('rh_today') ? rh_today() : date('Y-m-d');
            if (function_exists('rh_attention_mark_daily_completed')) {
                rh_attention_mark_daily_completed($pdo, $userId, $today);
            }
        } else {
            // Reset audit_passed = 0 so the user must re-audit off-head before the next 2 rak'ahs
            $pdo->prepare(
                'UPDATE `prayer_attention_state`
                 SET `rakah_count` = :r, `audit_passed` = 0
                 WHERE `user_id` = :u'
            )->execute([':r' => $newRakah, ':u' => $userId]);
        }

        $pdo->commit();
        json_out(200, [
            'success'     => true,
            'rakah_count' => $newRakah,
            'graduated'   => $graduated,
            'page'        => $lockedPage,
        ]);
    }

    $pdo->rollBack();
    json_out(400, ['success' => false, 'error' => 'Invalid action.']);
} catch (Throwable $t) {
    if (isset($pdo) && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('[Prayer Attention Action Error] ' . $t->getMessage());
    json_out(500, ['success' => false, 'error' => 'Unable to update prayer attention state.']);
}
