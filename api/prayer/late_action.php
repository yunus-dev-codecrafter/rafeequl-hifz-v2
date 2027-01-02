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
$ids = array_values(array_filter(array_map('intval', (array) ($body['ids'] ?? [])), static fn($id) => $id > 0));

if (empty($ids) || count($ids) > 2) {
    json_out(400, ['success' => false, 'error' => 'Select 1 or 2 pending late pages to complete.']);
}

try {
    rh_prayer_v2_ensure_schema($pdo);
    $pdo->beginTransaction();

    $placeholders = implode(',', array_fill(0, count($ids), '?'));
    $now = date('Y-m-d H:i:s');
    $params = array_merge([$now, $userId], $ids);

    $stmt = $pdo->prepare(
        "UPDATE `prayer_late_pages`
         SET `status` = 'COMPLETED', `completed_at` = ?
         WHERE `user_id` = ? AND `status` = 'PENDING' AND `id` IN ({$placeholders})"
    );
    $stmt->execute($params);
    $updated = $stmt->rowCount();

    $remStmt = $pdo->prepare("SELECT COUNT(*) FROM `prayer_late_pages` WHERE `user_id` = :u AND `status` = 'PENDING'");
    $remStmt->execute([':u' => $userId]);
    $remaining = (int) $remStmt->fetchColumn();

    $pdo->commit();
    json_out(200, [
        'success'   => true,
        'completed' => $updated,
        'remaining' => $remaining,
    ]);
} catch (Throwable $t) {
    if (isset($pdo) && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('[Prayer Late Action Error] ' . $t->getMessage());
    json_out(500, ['success' => false, 'error' => 'Unable to complete late prayer pages.']);
}
