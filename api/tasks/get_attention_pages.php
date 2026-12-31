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
require_once __DIR__ . '/_attention.php';
require_once __DIR__ . '/_ramadan.php';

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
    rh_attention_ensure_schema($pdo);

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
    $reconcileNow = date('Y-m-d H:i:s');
    $reconcileToday = rh_today();
    foreach ($rawPending as $row) {
        $prog = !empty($row['hifz_progress']) ? json_decode((string) $row['hifz_progress'], true) : null;
        $isDone = rh_attention_payload_is_complete($prog);
        if ($isDone) {
            if ($reconcileStmt === null) {
                $reconcileStmt = $pdo->prepare(
                    'UPDATE `special_attention_pages`
                     SET `status` = "COMPLETED", `completed_at` = COALESCE(`completed_at`, :doneAt)
                     WHERE `id` = :id'
                );
            }
            $reconcileStmt->execute([':doneAt' => $reconcileNow, ':id' => $row['id']]);
            $isRamadan = rh_ramadan_is_enabled($pdo, $userId);
            rh_attention_mark_page_completed($pdo, $userId, $reconcileToday, $isRamadan ? 2 : 1);
        } else {
            $pendingPages[] = $row;
        }
    }

    // Count all mastered pages (the stat must not be capped by the list limit)
    $countStmt = $pdo->prepare(
        'SELECT COUNT(*) FROM `special_attention_pages`
         WHERE `user_id` = :uid AND `status` = "COMPLETED"'
    );
    $countStmt->execute([':uid' => $userId]);
    $completedTotal = (int) $countStmt->fetchColumn();

    // Fetch all completed pages (newest first)
    $stmt = $pdo->prepare(
        'SELECT `id`, `page_number`, `source_task`, `status`, `completed_at`
         FROM `special_attention_pages`
         WHERE `user_id` = :uid AND `status` = "COMPLETED"
         ORDER BY `completed_at` DESC, `id` DESC'
    );
    $stmt->execute([':uid' => $userId]);
    $completedPages = $stmt->fetchAll(PDO::FETCH_ASSOC);

    // Load active logged mistakes for pending attention pages (helps pinpoint weak ayat)
    $mistakesByPage = [];
    if (!empty($pendingPages)) {
        try {
            $pageNums = array_values(array_unique(array_map(function ($r) {
                return (int) $r['page_number'];
            }, $pendingPages)));
            if (!empty($pageNums)) {
                $placeholders = implode(',', array_fill(0, count($pageNums), '?'));
                $mStmt = $pdo->prepare(
                    "SELECT `id`, `page_number`, `surah_number`, `ayah_number`, `mistake_type`, `severity`, `notes`, `occurrence_count`
                     FROM `mistakes`
                     WHERE `user_id` = ? AND `status` = 'ACTIVE' AND `page_number` IN ({$placeholders})
                     ORDER BY `occurrence_count` DESC, `severity` DESC, `ayah_number` ASC"
                );
                $mStmt->execute(array_merge([$userId], $pageNums));
                foreach ($mStmt->fetchAll(PDO::FETCH_ASSOC) as $mRow) {
                    $p = (int) $mRow['page_number'];
                    $mistakesByPage[$p][] = [
                        'id'               => (int) $mRow['id'],
                        'page_number'      => $p,
                        'surah_number'     => (int) $mRow['surah_number'],
                        'ayah_number'      => (int) $mRow['ayah_number'],
                        'mistake_type'     => (string) $mRow['mistake_type'],
                        'severity'         => (int) $mRow['severity'],
                        'notes'            => (string) ($mRow['notes'] ?? ''),
                        'occurrence_count' => (int) $mRow['occurrence_count'],
                    ];
                }
            }
        } catch (Throwable $t) {
            $mistakesByPage = [];
        }
    }

    // Format output
    $formattedPending = array_map(function ($row) use ($mistakesByPage) {
        $pNum = (int) $row['page_number'];
        $pageMistakes = $mistakesByPage[$pNum] ?? [];
        return [
            'id'             => (int) $row['id'],
            'page_number'    => $pNum,
            'source_task'    => $row['source_task'],
            'status'         => $row['status'],
            'attempts_count' => (int) $row['attempts_count'],
            'hifz_progress'  => !empty($row['hifz_progress']) ? json_decode((string) $row['hifz_progress'], true) : null,
            'escalated_at'   => $row['escalated_at'],
            'mistakes'       => $pageMistakes,
            'mistake_count'  => count($pageMistakes),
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
        'completed_total' => $completedTotal,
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
