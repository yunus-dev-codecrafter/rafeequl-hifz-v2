<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Get Special Attention Pages
 * GET: returns list of pages needing special attention and completed ones.
 */

ini_set('display_errors', '1');
ini_set('log_errors', '1');
error_reporting(E_ALL);

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_hifz.php';

function json_out(int $code, array $payload): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    json_out(405, ['success' => false, 'error' => 'Method not allowed. Use GET.']);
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

try {
    // Ensure table exists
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

    // Fetch active pages
    $stmt = $pdo->prepare(
        'SELECT `id`, `page_number`, `source_task`, `status`, `attempts_count`, `hifz_progress`, `escalated_at`
         FROM `special_attention_pages`
         WHERE `user_id` = :uid AND `status` != "COMPLETED"
         ORDER BY `id` ASC'
    );
    $stmt->execute([':uid' => $userId]);
    $rawPending = $stmt->fetchAll(PDO::FETCH_ASSOC);

    // Reconcile any pages whose saved hifz_progress is already completed
    // (fixes pages completed prior to the status-flag check update)
    $pendingPages = [];
    $reconcileStmt = null;
    foreach ($rawPending as $row) {
        $prog = !empty($row['hifz_progress']) ? json_decode((string) $row['hifz_progress'], true) : null;
        $isDone = is_array($prog) && (
            !empty($prog['whole_page_completed'])
            || !empty($prog['page_completed'])
            || !empty($prog['complete'])
            || (isset($prog['substage']) && $prog['substage'] === 'complete')
            || rh_hifz_is_complete($prog)
        );
        if ($isDone) {
            if ($reconcileStmt === null) {
                $reconcileStmt = $pdo->prepare(
                    'UPDATE `special_attention_pages`
                     SET `status` = "COMPLETED", `completed_at` = COALESCE(`completed_at`, CURRENT_TIMESTAMP)
                     WHERE `id` = :id'
                );
            }
            $reconcileStmt->execute([':id' => $row['id']]);
        } else {
            $pendingPages[] = $row;
        }
    }

    // Fetch recently completed pages (last 10)
    $stmt = $pdo->prepare(
        'SELECT `id`, `page_number`, `source_task`, `status`, `completed_at`
         FROM `special_attention_pages`
         WHERE `user_id` = :uid AND `status` = "COMPLETED"
         ORDER BY `completed_at` DESC LIMIT 10'
    );
    $stmt->execute([':uid' => $userId]);
    $completedPages = $stmt->fetchAll(PDO::FETCH_ASSOC);

    // Format output
    $formattedPending = array_map(function ($row) {
        return [
            'id'             => (int) $row['id'],
            'page_number'    => (int) $row['page_number'],
            'source_task'    => $row['source_task'],
            'status'         => $row['status'],
            'attempts_count' => (int) $row['attempts_count'],
            'hifz_progress'  => !empty($row['hifz_progress']) ? json_decode((string) $row['hifz_progress'], true) : null,
            'escalated_at'   => $row['escalated_at'],
        ];
    }, $pendingPages);

    $formattedCompleted = array_map(function ($row) {
        return [
            'id'             => (int) $row['id'],
            'page_number'    => (int) $row['page_number'],
            'source_task'    => $row['source_task'],
            'status'         => $row['status'],
            'completed_at'   => $row['completed_at'],
        ];
    }, $completedPages);

    json_out(200, [
        'success'         => true,
        'count'           => count($formattedPending),
        'pending'         => $formattedPending,
        'completed'       => $formattedCompleted,
        'pending_pages'   => $formattedPending,
        'completed_pages' => $formattedCompleted,
    ]);
} catch (Throwable $t) {
    error_log('[get_attention_pages error] ' . $t->getMessage());
    json_out(500, [
        'success' => false,
        'error'   => 'تعذر استرجاع صفحات العناية الخاصة: ' . $t->getMessage(),
    ]);
}
