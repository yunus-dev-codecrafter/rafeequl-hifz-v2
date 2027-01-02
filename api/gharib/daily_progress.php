<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Save progress on today's 30-day Gharib al-Quran mastered-words audio review.
 * POST JSON: word_key (marks that word in today's slice as recited with audio)
 */

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_catalog.php';

try {
    $input = gh_require_post();
    $authUser = rh_require_login($pdo);
    $userId = (int) $authUser['id'];
    gh_ensure_schema($pdo);

    $key = trim((string) ($input['word_key'] ?? ''));
    if (strlen($key) !== 40) {
        gh_json_out(400, ['success' => false, 'error' => 'Invalid word_key.']);
    }

    $today = gh_today();
    $daily = gh_daily_review_state($pdo, $userId, $today);
    if (!$daily['active']) {
        gh_json_out(400, ['success' => false, 'error' => 'No mastered words available for daily review yet.']);
    }

    $sliceKeys = array_map(fn($w) => $w['key'], $daily['words']);
    if (!in_array($key, $sliceKeys, true)) {
        gh_json_out(400, ['success' => false, 'error' => 'Word is not part of today\'s review slice.']);
    }

    $completedKeys = $daily['completed_keys'];
    if (!in_array($key, $completedKeys, true)) {
        $completedKeys[] = $key;
    }
    $totalSlice = count($sliceKeys);
    $completedCount = count($completedKeys);
    $isCompleted = $totalSlice > 0 && $completedCount >= $totalSlice;

    $pdo->prepare(
        'UPDATE `gharib_daily_logs`
         SET `total_words` = :tw, `completed_count` = :cc, `completed_keys` = :ck, `is_completed` = :done
         WHERE `user_id` = :u AND `task_date` = :d'
    )->execute([
        ':tw'   => $totalSlice,
        ':cc'   => $completedCount,
        ':ck'   => json_encode(array_values($completedKeys)),
        ':done' => $isCompleted ? 1 : 0,
        ':u'    => $userId,
        ':d'    => $today,
    ]);

    $freshDaily = gh_daily_review_state($pdo, $userId, $today);
    gh_json_out(200, [
        'success'      => true,
        'daily_review' => $freshDaily,
    ]);
} catch (Throwable $e) {
    error_log('[Gharib daily_progress] ' . $e->getMessage());
    gh_json_out(500, ['success' => false, 'error' => 'Server error.']);
}
