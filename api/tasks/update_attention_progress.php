<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Update Special Attention Page Memorization Progress
 * POST JSON: { "page_number": int, "hifz_progress": object }
 *
 * Saves incremental or complete memorization progress for a page in Special Attention.
 * When all verses and the final whole-page pass are completed, marks the page COMPLETED
 * and removes it from the active Special Attention list.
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

$pageNumber = (int) ($input['page_number'] ?? 0);
$hifzProgress = $input['hifz_progress'] ?? null;

if ($pageNumber < 1 || $pageNumber > 604) {
    json_out(400, ['success' => false, 'error' => 'page_number must be between 1 and 604.']);
}

if (!is_array($hifzProgress)) {
    json_out(400, ['success' => false, 'error' => 'hifz_progress must be an object.']);
}

$isWholePageCompleted = !empty($hifzProgress['whole_page_completed'])
    || !empty($hifzProgress['page_completed'])
    || !empty($hifzProgress['complete'])
    || (isset($hifzProgress['substage']) && $hifzProgress['substage'] === 'complete')
    || rh_hifz_is_complete($hifzProgress);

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

    $stmt = $pdo->prepare(
        'SELECT `id`, `status` FROM `special_attention_pages`
         WHERE `user_id` = :uid AND `page_number` = :p AND `status` != "COMPLETED"
         ORDER BY `id` DESC LIMIT 1'
    );
    $stmt->execute([':uid' => $userId, ':p' => $pageNumber]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);

    $jsonProg = json_encode($hifzProgress, JSON_UNESCAPED_UNICODE);

    if (!$row) {
        // Check if this page is already completed (e.g. user clicked "Review Page Again")
        $compStmt = $pdo->prepare(
            'SELECT `id`, `status` FROM `special_attention_pages`
             WHERE `user_id` = :uid AND `page_number` = :p AND `status` = "COMPLETED"
             ORDER BY `id` DESC LIMIT 1'
        );
        $compStmt->execute([':uid' => $userId, ':p' => $pageNumber]);
        $completedRow = $compStmt->fetch(PDO::FETCH_ASSOC);

        if ($completedRow) {
            if ($isWholePageCompleted) {
                $stmt = $pdo->prepare(
                    'UPDATE `special_attention_pages`
                     SET `hifz_progress` = :prog, `completed_at` = COALESCE(`completed_at`, CURRENT_TIMESTAMP)
                     WHERE `id` = :id'
                );
                $stmt->execute([':prog' => $jsonProg, ':id' => $completedRow['id']]);
            }
            $isWholePageCompleted = true;
        } else {
            if ($isWholePageCompleted) {
                $stmt = $pdo->prepare(
                    'INSERT INTO `special_attention_pages`
                        (`user_id`, `page_number`, `source_task`, `status`, `hifz_progress`, `completed_at`)
                     VALUES
                        (:uid, :p, "MURAJAAH", "COMPLETED", :prog, CURRENT_TIMESTAMP)'
                );
            } else {
                $stmt = $pdo->prepare(
                    'INSERT INTO `special_attention_pages`
                        (`user_id`, `page_number`, `source_task`, `status`, `hifz_progress`)
                     VALUES
                        (:uid, :p, "MURAJAAH", "IN_PROGRESS", :prog)'
                );
            }
            $stmt->execute([':uid' => $userId, ':p' => $pageNumber, ':prog' => $jsonProg]);
        }
    } else {
        if ($isWholePageCompleted) {
            $stmt = $pdo->prepare(
                'UPDATE `special_attention_pages`
                 SET `status` = "COMPLETED", `hifz_progress` = :prog, `completed_at` = CURRENT_TIMESTAMP
                 WHERE `id` = :id'
            );
        } else {
            $stmt = $pdo->prepare(
                'UPDATE `special_attention_pages`
                 SET `status` = "IN_PROGRESS", `hifz_progress` = :prog
                 WHERE `id` = :id'
            );
        }
        $stmt->execute([':prog' => $jsonProg, ':id' => $row['id']]);
    }

    json_out(200, [
        'success'      => true,
        'page_number'  => $pageNumber,
        'is_completed' => $isWholePageCompleted,
        'status'       => $isWholePageCompleted ? 'COMPLETED' : 'IN_PROGRESS',
        'progress'     => $hifzProgress,
        'message_ar'   => $isWholePageCompleted ? "مبارك! تم إتقان صفحة {$pageNumber} وإزالتها من العناية الخاصة بنجاح 🎉" : "تم حفظ تقدم الحفظ لصفحة {$pageNumber}.",
    ]);
} catch (Throwable $t) {
    error_log('[update_attention_progress error] ' . $t->getMessage());
    json_out(500, [
        'success' => false,
        'error'   => 'تعذر حفظ تقدم الحفظ: ' . $t->getMessage(),
    ]);
}
