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

require __DIR__ . '/../../config/database.php';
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
    json_out(401, ['success' => false, 'error' => 'Authentication required.']);
}

$userId = (int) $user['id'];
$rawInput = file_get_contents('php://input');
$input = json_decode($rawInput, true);

if (!is_array($input)) {
    json_out(400, ['success' => false, 'error' => 'Invalid JSON body.']);
}

$pageNumber = (int) ($input['page_number'] ?? 0);
if ($pageNumber < 1 || $pageNumber > 604) {
    json_out(400, ['success' => false, 'error' => 'page_number must be between 1 and 604.']);
}

$incomingHifz = $input['hifz_progress'] ?? null;
if (!is_array($incomingHifz)) {
    json_out(400, ['success' => false, 'error' => 'hifz_progress must be a JSON object.']);
}

$hifzState = rh_hifz_sanitize($incomingHifz, $pageNumber);
if ($hifzState === null) {
    json_out(400, ['success' => false, 'error' => 'Invalid hifz_progress payload.']);
}

$isDone = rh_hifz_is_complete($hifzState);
$hifzJson = json_encode($hifzState, JSON_UNESCAPED_UNICODE);

try {
    $stmt = $pdo->prepare(
        'SELECT `id`, `status` FROM `special_attention_pages`
         WHERE `user_id` = :uid AND `page_number` = :p AND `status` != "COMPLETED"
         ORDER BY `id` DESC LIMIT 1'
    );
    $stmt->execute([':uid' => $userId, ':p' => $pageNumber]);
    $row = $stmt->fetch();

    if (!$row) {
        // If not found as pending, insert as completed or in progress
        if ($isDone) {
            $stmt = $pdo->prepare(
                'INSERT INTO `special_attention_pages`
                    (`user_id`, `page_number`, `source_task`, `status`, `hifz_progress`, `completed_at`)
                 VALUES
                    (:uid, :p, "MURAJAAH", "COMPLETED", :hp, CURRENT_TIMESTAMP)'
            );
            $stmt->execute([':uid' => $userId, ':p' => $pageNumber, ':hp' => $hifzJson]);
        } else {
            $stmt = $pdo->prepare(
                'INSERT INTO `special_attention_pages`
                    (`user_id`, `page_number`, `source_task`, `status`, `hifz_progress`)
                 VALUES
                    (:uid, :p, "MURAJAAH", "IN_PROGRESS", :hp)'
            );
            $stmt->execute([':uid' => $userId, ':p' => $pageNumber, ':hp' => $hifzJson]);
        }
    } else {
        if ($isDone) {
            $stmt = $pdo->prepare(
                'UPDATE `special_attention_pages`
                 SET `status` = "COMPLETED", `hifz_progress` = :hp, `completed_at` = CURRENT_TIMESTAMP
                 WHERE `id` = :id'
            );
            $stmt->execute([':hp' => $hifzJson, ':id' => $row['id']]);
        } else {
            $stmt = $pdo->prepare(
                'UPDATE `special_attention_pages`
                 SET `status` = "IN_PROGRESS", `hifz_progress` = :hp
                 WHERE `id` = :id'
            );
            $stmt->execute([':hp' => $hifzJson, ':id' => $row['id']]);
        }
    }

    json_out(200, [
        'success'      => true,
        'page_number'  => $pageNumber,
        'status'       => $isDone ? 'COMPLETED' : 'IN_PROGRESS',
        'is_completed' => $isDone,
        'message_ar'   => $isDone
            ? "مبارك! تم إتقان حفظ صفحة {$pageNumber} بنجاح وإخراجها من صفحات العناية الخاصة."
            : "تم حفظ تقدم صفحة {$pageNumber}.",
        'message_en'   => $isDone
            ? "Congratulations! Page {$pageNumber} was mastered and removed from Special Attention Pages."
            : "Progress saved for page {$pageNumber}.",
    ]);
} catch (Throwable $t) {
    error_log('[update_attention_progress error] ' . $t->getMessage());
    json_out(500, [
        'success' => false,
        'error'   => 'Error updating special attention progress: ' . $t->getMessage(),
    ]);
}
