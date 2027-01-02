<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Gharib al-Quran entry state (locked sequential word, stats, test pool, daily review).
 */

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_catalog.php';

try {
    $authUser = rh_require_login($pdo);
    $userId = (int) $authUser['id'];
    gh_ensure_schema($pdo);

    $catalogOk = true;
    $locked = null;
    $stats = [
        'total_words'       => 0,
        'locked_words'      => 0,
        'ready_words'       => 0,
        'mastered_words'    => 0,
        'total_repetitions' => 0,
        'catalog_total'     => 0,
    ];
    $testPool = ['eligible' => 0, 'ready' => 0];
    $dailyReview = [
        'active'          => false,
        'task_date'       => gh_today(),
        'cycle_day'       => 1,
        'cycle_days'      => GHARIB_CYCLE_DAYS,
        'total_mastered'  => 0,
        'total_words'     => 0,
        'completed_count' => 0,
        'completed_keys'  => [],
        'is_completed'    => true,
        'words'           => [],
    ];
    $reason = '';

    try {
        $locked = gh_ensure_locked($pdo, $userId);
        $stats = gh_user_stats($pdo, $userId);
        $testPool = gh_test_pool_counts($pdo, $userId);
        $dailyReview = gh_daily_review_state($pdo, $userId);
        if (!$locked && $stats['total_words'] >= $stats['catalog_total'] && $stats['catalog_total'] > 0) {
            $reason = 'ALL_WORDS_STARTED';
        }
    } catch (Throwable $e) {
        $catalogOk = false;
        $reason = 'CATALOG_MISSING';
        error_log('[Gharib get_entry] ' . $e->getMessage());
    }

    $mustChange = (bool) ($authUser['must_change_password'] ?? false);

    gh_json_out(200, [
        'success'              => true,
        'available'            => !$mustChange && $catalogOk && $locked !== null,
        'catalog_ok'           => $catalogOk,
        'locked'               => $locked ? gh_word_payload([], $locked) : null,
        'target'               => GHARIB_TARGET,
        'entry_min'            => GHARIB_ENTRY_MIN,
        'test_mastery_correct' => GHARIB_TEST_MASTERY_CORRECT,
        'stats'                => $stats,
        'test_available'       => $testPool['eligible'] > 0,
        'test_pool'            => $testPool['eligible'],
        'test_ready'           => $testPool['ready'],
        'daily_review'         => $dailyReview,
        'reason'               => $reason,
    ]);
} catch (Throwable $e) {
    error_log('[Gharib get_entry fatal] ' . $e->getMessage());
    gh_json_out(500, ['success' => false, 'error' => 'Could not load Gharib al-Quran data.']);
}
