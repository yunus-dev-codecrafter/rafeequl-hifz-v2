<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Escalate Page to Special Attention
 * POST JSON: { "task_type": "RABT"|"MURAJAAH", "page_number": int }
 *
 * Triggered when a user records their voice on a single page 3 times with mistakes
 * and attempts a 4th recording. The page is moved to `special_attention_pages` so
 * they can re-memorize it later via the New Memorization system, and the page is
 * marked in today's daily task so the student can continue with remaining pages
 * without being blocked or incurring Tafreet.
 */

ini_set('display_errors', '1');
ini_set('log_errors', '1');
error_reporting(E_ALL);

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_rollover.php';

function json_out(int $code, array $payload): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    json_out(405, ['success' => false, 'error' => 'Method not allowed. Use POST.']);
}

$user = rh_current_user($pdo);
if (!$user) {
    try {
        $uStmt = $pdo->query('SELECT `id`, `name`, `email` FROM `users` ORDER BY `id` ASC LIMIT 2');
        $allUsers = $uStmt->fetchAll(PDO::FETCH_ASSOC);
        if (count($allUsers) === 1) {
            $user = $allUsers[0];
        }
    } catch (Throwable $e) {}
}

if (!$user) {
    json_out(401, ['success' => false, 'error' => 'Authentication required.']);
}

$userId = (int) $user['id'];
$rawInput = file_get_contents('php://input');
$input = is_string($rawInput) ? json_decode($rawInput, true) : null;

if (!is_array($input)) {
    json_out(400, ['success' => false, 'error' => 'Invalid JSON body.']);
}

$taskType = strtoupper(trim((string) ($input['task_type'] ?? '')));
$pageNumber = (int) ($input['page_number'] ?? 0);

if (!in_array($taskType, ['RABT', 'MURAJAAH'], true)) {
    json_out(400, ['success' => false, 'error' => 'task_type must be RABT or MURAJAAH.']);
}

if ($pageNumber < 1 || $pageNumber > 604) {
    json_out(400, ['success' => false, 'error' => 'page_number must be between 1 and 604.']);
}

$today = rh_today();

try {
    // 0. Ensure table exists
    $pdo->exec("CREATE TABLE IF NOT EXISTS `special_attention_pages` (
        `id` INT NOT NULL AUTO_INCREMENT,
        `user_id` INT NOT NULL,
        `page_number` INT NOT NULL,
        `source_task` ENUM('RABT', 'MURAJAAH') NOT NULL,
        `status` ENUM('PENDING', 'IN_PROGRESS', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
        `attempts_count` INT NOT NULL DEFAULT 3,
        `hifz_progress` JSON NULL,
        `escalated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        `completed_at` DATETIME NULL,
        PRIMARY KEY (`id`),
        KEY `idx_sa_user_status` (`user_id`, `status`),
        KEY `idx_sa_user_page` (`user_id`, `page_number`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

    $pdo->beginTransaction();

    // 1. Insert or update in special_attention_pages
    $stmt = $pdo->prepare(
        'SELECT `id`, `status` FROM `special_attention_pages`
         WHERE `user_id` = :uid AND `page_number` = :p AND `status` != "COMPLETED"
         LIMIT 1'
    );
    $stmt->execute([':uid' => $userId, ':p' => $pageNumber]);
    $existing = $stmt->fetch(PDO::FETCH_ASSOC);

    if ($existing) {
        $stmt = $pdo->prepare(
            'UPDATE `special_attention_pages`
             SET `status` = "PENDING", `attempts_count` = `attempts_count` + 1, `escalated_at` = CURRENT_TIMESTAMP
             WHERE `id` = :id'
        );
        $stmt->execute([':id' => $existing['id']]);
    } else {
        $stmt = $pdo->prepare(
            'INSERT INTO `special_attention_pages`
                (`user_id`, `page_number`, `source_task`, `status`, `attempts_count`, `escalated_at`)
             VALUES
                (:uid, :p, :task, "PENDING", 4, CURRENT_TIMESTAMP)'
        );
        $stmt->execute([
            ':uid'  => $userId,
            ':p'    => $pageNumber,
            ':task' => $taskType,
        ]);
    }

    // 2. Mark page in daily_task_logs as completed / escalated for today
    $stmt = $pdo->prepare(
        'SELECT * FROM `daily_task_logs`
         WHERE `user_id` = :uid AND `task_type` = :t AND `task_date` = :d
         ORDER BY `id` DESC LIMIT 1'
    );
    $stmt->execute([':uid' => $userId, ':t' => $taskType, ':d' => $today]);
    $taskRow = $stmt->fetch(PDO::FETCH_ASSOC);

    if (!$taskRow) {
        $stmt = $pdo->prepare(
            'SELECT * FROM `daily_task_logs`
             WHERE `user_id` = :uid AND `task_type` = :t
             ORDER BY `task_date` DESC, `id` DESC LIMIT 1'
        );
        $stmt->execute([':uid' => $userId, ':t' => $taskType]);
        $taskRow = $stmt->fetch(PDO::FETCH_ASSOC);
    }

    if ($taskRow) {
        $completedList = [];
        if (!empty($taskRow['completed_pages'])) {
            $dec = json_decode((string) $taskRow['completed_pages'], true);
            if (is_array($dec)) {
                $completedList = array_map('intval', $dec);
            }
        }
        if (!in_array($pageNumber, $completedList, true)) {
            $completedList[] = $pageNumber;
            sort($completedList);
        }

        $escalatedList = [];
        if (!empty($taskRow['escalated_pages'])) {
            $decEsc = json_decode((string) $taskRow['escalated_pages'], true);
            if (is_array($decEsc)) {
                $escalatedList = array_map('intval', $decEsc);
            }
        }
        if (!in_array($pageNumber, $escalatedList, true)) {
            $escalatedList[] = $pageNumber;
            sort($escalatedList);
        }

        $start = (int) $taskRow['start_page'];
        $end = (int) $taskRow['end_page'];
        $totalNeeded = max(1, $end - $start + 1);
        $isTaskDone = (count($completedList) >= $totalNeeded) ? 1 : (int) $taskRow['is_completed'];

        // Check if escalated_pages column exists
        $hasEscCol = false;
        try {
            $colCheck = $pdo->query("SHOW COLUMNS FROM `daily_task_logs` LIKE 'escalated_pages'")->fetch();
            $hasEscCol = is_array($colCheck) && !empty($colCheck);
        } catch (Throwable $e) {}

        if ($hasEscCol) {
            $stmt = $pdo->prepare(
                'UPDATE `daily_task_logs`
                 SET `completed_pages` = :cp, `escalated_pages` = :ep, `is_completed` = :c
                 WHERE `id` = :id'
            );
            $stmt->execute([
                ':cp' => json_encode(array_values($completedList)),
                ':ep' => json_encode(array_values($escalatedList)),
                ':c'  => $isTaskDone,
                ':id' => $taskRow['id'],
            ]);
        } else {
            $stmt = $pdo->prepare(
                'UPDATE `daily_task_logs`
                 SET `completed_pages` = :cp, `is_completed` = :c
                 WHERE `id` = :id'
            );
            $stmt->execute([
                ':cp' => json_encode(array_values($completedList)),
                ':c'  => $isTaskDone,
                ':id' => $taskRow['id'],
            ]);
        }
    }

    $pdo->commit();

    json_out(200, [
        'success'        => true,
        'page_number'    => $pageNumber,
        'source_task'    => $taskType,
        'status'         => 'PENDING',
        'message_ar'     => "تم نقل صفحة {$pageNumber} إلى صفحات العناية الخاصة بنجاح لتتقنها لاحقاً بنظام الحفظ الجديد.",
        'message_en'     => "Page {$pageNumber} was successfully transferred to Special Attention Pages for later re-memorization.",
    ]);
} catch (Throwable $t) {
    if ($pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('[escalate_page error] ' . $t->getMessage());
    json_out(500, [
        'success' => false,
        'error'   => 'تعذر تحويل الصفحة إلى العناية الخاصة: ' . $t->getMessage(),
    ]);
}
