<?php
declare(strict_types=1);

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_prayer_helpers.php';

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
$action = (string) ($body['action'] ?? 'complete_prayer');

if ($action !== 'complete_prayer') {
    json_out(400, ['success' => false, 'error' => 'Invalid action.']);
}

try {
    rh_prayer_v2_ensure_schema($pdo);
    $pdo->beginTransaction();

    $stmt = $pdo->prepare('SELECT `current_page`, `khatmah_count` FROM `prayer_khatmah_state` WHERE `user_id` = :u FOR UPDATE');
    $stmt->execute([':u' => $userId]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);

    $cur = $row ? max(2, min(604, (int) $row['current_page'])) : 2;
    $kCount = $row ? (int) $row['khatmah_count'] : 0;

    // Each 2-rak'ah Nafl prayer covers 2 pages (e.g. p.2-3 -> next is p.4).
    // When reaching or passing page 604, complete the Khatmah and wrap back to page 2.
    $nextPage = $cur + 2;
    $completedKhatmah = false;
    if ($nextPage > 604) {
        $nextPage = 2;
        $kCount += 1;
        $completedKhatmah = true;
    }

    if (!$row) {
        $pdo->prepare('INSERT INTO `prayer_khatmah_state` (`user_id`, `current_page`, `khatmah_count`) VALUES (:u, :p, :k)')
            ->execute([':u' => $userId, ':p' => $nextPage, ':k' => $kCount]);
    } else {
        $pdo->prepare('UPDATE `prayer_khatmah_state` SET `current_page` = :p, `khatmah_count` = :k WHERE `user_id` = :u')
            ->execute([':p' => $nextPage, ':k' => $kCount, ':u' => $userId]);
    }

    $pdo->commit();
    json_out(200, [
        'success'           => true,
        'current_page'      => $nextPage,
        'khatmah_count'     => $kCount,
        'completed_khatmah' => $completedKhatmah,
    ]);
} catch (Throwable $t) {
    if (isset($pdo) && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('[Prayer Khatmah Action Error] ' . $t->getMessage());
    json_out(500, ['success' => false, 'error' => 'Unable to update Khatmah prayer progress.']);
}
