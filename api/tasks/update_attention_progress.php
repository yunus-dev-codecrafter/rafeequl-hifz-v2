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
require_once __DIR__ . '/_rollover.php';
require_once __DIR__ . '/_tafreet.php';
require_once __DIR__ . '/_attention.php';
require_once __DIR__ . '/_ramadan.php';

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

$isWholePageCompleted = rh_attention_payload_is_complete($hifzProgress);

try {
    $today = rh_today();
    $nowAt = date('Y-m-d H:i:s');

    // Audit missed days before recording mastery so late submissions after 6:00 AM
    // break an expired streak and log Tafreet before earning today's catch-up streak.
    if (function_exists('rh_evaluate_tafreet')) {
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
    }

    rh_attention_ensure_schema($pdo);

    $pdo->beginTransaction();

    $stmt = $pdo->prepare(
        'SELECT `id`, `status` FROM `special_attention_pages`
         WHERE `user_id` = :uid AND `page_number` = :p AND `status` != "COMPLETED"
         ORDER BY `id` DESC LIMIT 1'
    );
    $stmt->execute([':uid' => $userId, ':p' => $pageNumber]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);

    $jsonProg = json_encode($hifzProgress, JSON_UNESCAPED_UNICODE);
    $newlyMastered = false;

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
                     SET `hifz_progress` = :prog, `completed_at` = COALESCE(`completed_at`, :doneAt)
                     WHERE `id` = :id'
                );
                $stmt->execute([':prog' => $jsonProg, ':doneAt' => $nowAt, ':id' => $completedRow['id']]);
            }
            $isWholePageCompleted = true;
        } else {
            if ($isWholePageCompleted) {
                $stmt = $pdo->prepare(
                    'INSERT INTO `special_attention_pages`
                        (`user_id`, `page_number`, `source_task`, `status`, `hifz_progress`, `completed_at`)
                     VALUES
                        (:uid, :p, "MURAJAAH", "COMPLETED", :prog, :doneAt)'
                );
                $stmt->execute([':uid' => $userId, ':p' => $pageNumber, ':prog' => $jsonProg, ':doneAt' => $nowAt]);
                $newlyMastered = true;
            } else {
                $stmt = $pdo->prepare(
                    'INSERT INTO `special_attention_pages`
                        (`user_id`, `page_number`, `source_task`, `status`, `hifz_progress`)
                     VALUES
                        (:uid, :p, "MURAJAAH", "IN_PROGRESS", :prog)'
                );
                $stmt->execute([':uid' => $userId, ':p' => $pageNumber, ':prog' => $jsonProg]);
            }
        }
    } else {
        if ($isWholePageCompleted) {
            $stmt = $pdo->prepare(
                'UPDATE `special_attention_pages`
                 SET `status` = "COMPLETED", `hifz_progress` = :prog, `completed_at` = :doneAt
                 WHERE `id` = :id'
            );
            $stmt->execute([':prog' => $jsonProg, ':doneAt' => $nowAt, ':id' => $row['id']]);
            $newlyMastered = true;
        } else {
            $stmt = $pdo->prepare(
                'UPDATE `special_attention_pages`
                 SET `status` = "IN_PROGRESS", `hifz_progress` = :prog
                 WHERE `id` = :id'
            );
            $stmt->execute([':prog' => $jsonProg, ':id' => $row['id']]);
        }
    }

    $isRamadan = rh_ramadan_is_enabled($pdo, $userId);
    $attnRequiredPerDay = $isRamadan ? 2 : 1;
    $recoveryInfo = null;
    if ($newlyMastered) {
        // Mark the returning page as done in any matching active Rabt/Muraja'ah tasks
        // before evaluating daily completion and Tafreet recovery.
        $syncedDates = rh_attention_sync_page_to_daily_tasks($pdo, $userId, $pageNumber, $today);
        $targetDate = rh_attention_mark_page_completed($pdo, $userId, $today, $attnRequiredPerDay);
        if (function_exists('rh_process_tafreet_recovery')) {
            $coreTypesIn = $isRamadan
                ? "('MURAJAAH')"
                : "('HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH')";
            $datesToCheck = array_values(array_unique(array_merge([$targetDate], $syncedDates)));
            foreach ($datesToCheck as $checkDate) {
                $checkAllDone = $pdo->prepare(
                    "SELECT COUNT(*) AS `total_core`,
                            SUM(CASE WHEN `is_completed` = 1 THEN 1 ELSE 0 END) AS `completed_core`
                     FROM `daily_task_logs`
                     WHERE `user_id` = :u AND `task_date` = :d
                       AND `task_type` IN {$coreTypesIn}"
                );
                $checkAllDone->execute([':u' => $userId, ':d' => $checkDate]);
                $doneRow = $checkAllDone->fetch(PDO::FETCH_ASSOC);
                $attnSatisfied = rh_attention_is_satisfied_for_date($pdo, $userId, $checkDate);
                if ($attnSatisfied && $doneRow && ((int) $doneRow['total_core'] === 0 || (int) $doneRow['total_core'] === (int) $doneRow['completed_core'])) {
                    $recoveryInfo = rh_process_tafreet_recovery($pdo, $userId, $today);
                    break;
                }
            }
        }
    } elseif ($isWholePageCompleted) {
        rh_attention_ensure_daily_row($pdo, $userId, $today);
    }

    $attentionDaily = rh_attention_daily_summary($pdo, $userId, $today, $attnRequiredPerDay);

    $pdo->commit();

    json_out(200, [
        'success'         => true,
        'page_number'     => $pageNumber,
        'is_completed'    => $isWholePageCompleted,
        'status'          => $isWholePageCompleted ? 'COMPLETED' : 'IN_PROGRESS',
        'progress'        => $hifzProgress,
        'attention_daily' => $attentionDaily,
        'recovery'        => $recoveryInfo,
        'message_ar'      => $isWholePageCompleted ? "مبارك! تم إتقان صفحة {$pageNumber} وإزالتها من العناية الخاصة بنجاح 🎉" : "تم حفظ تقدم الحفظ لصفحة {$pageNumber}.",
    ]);
} catch (Throwable $t) {
    if (isset($pdo) && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('[update_attention_progress error] ' . $t->getMessage());
    json_out(500, [
        'success' => false,
        'error'   => 'تعذر حفظ تقدم الحفظ: ' . $t->getMessage(),
    ]);
}
