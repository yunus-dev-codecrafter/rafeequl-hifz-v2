<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Draw a random kalimaat test question.
 * GET only.
 *
 * Every question is drawn at random from all studied, non-mastered words in
 * the user's zone (LOCKED practice words + READY words with at least one
 * repetition), so the pool never shrinks to a fixed loop and every studied
 * word can appear. MASTERED words drop out automatically.
 */

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_catalog.php';

try {
    $authUser = rh_require_login($pdo);
    $userId = (int) $authUser['id'];
    $zone = kal_zone($pdo, $userId);
    $stats = kal_user_stats($pdo, $userId);

    // The client sends the word keys it has already answered in this session so
    // the same question is never drawn twice while other pool words remain.
    $exclude = [];
    if (isset($_GET['exclude'])) {
        foreach (explode(',', (string) $_GET['exclude']) as $key) {
            $key = trim($key);
            if (strlen($key) === 40) {
                $exclude[] = $key;
            }
        }
    }

    $row = kal_test_random_word($pdo, $userId, $zone, $exclude);
    if (!$row) {
        $noPool = kal_test_no_pool_state($pdo, $userId, $zone);
        kal_json_out(200, [
            'success' => true,
            'state' => 'NO_POOL',
            'reason' => $noPool['reason'],
            'zone' => $zone,
            'question' => null,
            'pool' => $noPool['pool'],
            'stats' => $stats,
            'mastery_correct' => KALIMAAT_TEST_MASTERY_CORRECT,
        ]);
    }

    kal_json_out(200, [
        'success' => true,
        'state' => 'OK',
        'reason' => '',
        'zone' => $zone,
        'question' => kal_test_question_payload($row),
        'stats' => $stats,
        'mastery_correct' => KALIMAAT_TEST_MASTERY_CORRECT,
    ]);
} catch (Throwable $e) {
    error_log('[Kalimaat test] ' . $e->getMessage());
    kal_json_out(500, ['success' => false, 'error' => 'Server error. Please try again.']);
}
