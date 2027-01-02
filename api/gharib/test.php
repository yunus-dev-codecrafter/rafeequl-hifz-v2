<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Serve a random Gharib al-Quran test question from READY/MASTERED words.
 */

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_catalog.php';

try {
    $authUser = rh_require_login($pdo);
    $userId = (int) $authUser['id'];
    gh_ensure_schema($pdo);

    $input = gh_read_input();
    $excludeRaw = $input['exclude'] ?? [];
    if (is_string($excludeRaw)) {
        $excludeRaw = array_filter(explode(',', $excludeRaw));
    }
    $exclude = is_array($excludeRaw) ? $excludeRaw : [];

    $row = gh_test_random_word($pdo, $userId, $exclude);
    $pool = gh_test_pool_counts($pdo, $userId);

    if (!$row) {
        gh_json_out(200, [
            'success'        => true,
            'available'      => false,
            'question'       => null,
            'test_available' => false,
            'test_pool'      => 0,
            'test_ready'     => 0,
        ]);
    }

    gh_json_out(200, [
        'success'        => true,
        'available'      => true,
        'question'       => gh_test_question_payload($row),
        'test_available' => true,
        'test_pool'      => $pool['eligible'],
        'test_ready'     => $pool['ready'],
    ]);
} catch (Throwable $e) {
    error_log('[Gharib test] ' . $e->getMessage());
    gh_json_out(500, ['success' => false, 'error' => 'Could not load Gharib test.']);
}
