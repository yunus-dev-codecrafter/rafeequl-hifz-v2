<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Get Special Attention Pages
 * GET: returns list of pages needing special attention and completed ones.
 */

require __DIR__ . '/../../config/database.php';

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
    json_out(401, ['success' => false, 'error' => 'Authentication required.']);
}

$userId = (int) $user['id'];

try {
    // Check if table exists
    $tableExists = (bool) $pdo->query("SHOW TABLES LIKE 'special_attention_pages'")->fetchColumn();
    if (!$tableExists) {
        json_out(200, [
            'success'          => true,
            'pending_pages'    => [],
            'completed_pages'  => [],
            'pending_count'    => 0,
            'completed_count'  => 0,
        ]);
    }

    // Pending or In Progress pages
    $stmt = $pdo->prepare(
        'SELECT `id`, `page_number`, `source_task`, `status`, `attempts_count`, `hifz_progress`, `escalated_at`, `completed_at`
         FROM `special_attention_pages`
         WHERE `user_id` = :uid AND `status` != "COMPLETED"
         ORDER BY `escalated_at` ASC, `id` ASC'
    );
    $stmt->execute([':uid' => $userId]);
    $pending = $stmt->fetchAll(PDO::FETCH_ASSOC);

    // Completed pages (last 20)
    $stmt = $pdo->prepare(
        'SELECT `id`, `page_number`, `source_task`, `status`, `attempts_count`, `escalated_at`, `completed_at`
         FROM `special_attention_pages`
         WHERE `user_id` = :uid AND `status` = "COMPLETED"
         ORDER BY `completed_at` DESC
         LIMIT 20'
    );
    $stmt->execute([':uid' => $userId]);
    $completed = $stmt->fetchAll(PDO::FETCH_ASSOC);

    $formatPage = static function (array $row): array {
        $hifz = null;
        if (!empty($row['hifz_progress'])) {
            $dec = json_decode((string) $row['hifz_progress'], true);
            if (is_array($dec)) {
                $hifz = $dec;
            }
        }
        return [
            'id'             => (int) $row['id'],
            'page_number'    => (int) $row['page_number'],
            'source_task'    => (string) $row['source_task'],
            'status'         => (string) $row['status'],
            'attempts_count' => (int) ($row['attempts_count'] ?? 3),
            'hifz_progress'  => $hifz,
            'escalated_at'   => (string) ($row['escalated_at'] ?? ''),
            'completed_at'   => isset($row['completed_at']) ? (string) $row['completed_at'] : null,
        ];
    };

    $pendingList = array_map($formatPage, $pending);
    $completedList = array_map($formatPage, $completed);

    json_out(200, [
        'success'         => true,
        'pending_pages'   => $pendingList,
        'completed_pages' => $completedList,
        'pending_count'   => count($pendingList),
        'completed_count' => count($completedList),
    ]);
} catch (Throwable $t) {
    error_log('[get_attention_pages error] ' . $t->getMessage());
    json_out(500, [
        'success' => false,
        'error'   => 'Error retrieving special attention pages: ' . $t->getMessage(),
    ]);
}
