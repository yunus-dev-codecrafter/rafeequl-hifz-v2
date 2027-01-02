<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Grade one Gharib al-Quran test answer.
 * POST JSON: word_key, selected_meaning, test_session (32 hex chars)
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
    $selected = trim((string) ($input['selected_meaning'] ?? ''));
    $session = strtolower(trim((string) ($input['test_session'] ?? '')));
    if (!preg_match('/^[a-f0-9]{32}$/', $session)) {
        $session = '';
    }
    if (strlen($key) !== 40 || $selected === '') {
        gh_json_out(400, ['success' => false, 'error' => 'word_key and selected_meaning are required.']);
    }

    $pdo->beginTransaction();
    try {
        $stmt = $pdo->prepare(
            'SELECT * FROM `gharib_progress` WHERE `user_id` = :u AND `word_key` = :k FOR UPDATE'
        );
        $stmt->execute([':u' => $userId, ':k' => $key]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!$row || !in_array((string) $row['status'], ['READY', 'MASTERED'], true)) {
            $pdo->rollBack();
            gh_json_out(404, ['success' => false, 'error' => 'Word is not in the test pool.']);
        }

        $correctMeaning = (string) $row['meaning'];
        $isCorrect = gh_norm_key($selected) === gh_norm_key($correctMeaning);
        $step = gh_test_mastery_step($row, $isCorrect, $session);

        if ($isCorrect) {
            $upd = $pdo->prepare(
                "UPDATE `gharib_progress`
                 SET `status` = :st,
                     `test_correct_count` = :cc,
                     `test_sessions` = :sess,
                     `mastered_at` = " . ($step['just_mastered'] ? 'NOW()' : '`mastered_at`') . "
                 WHERE `id` = :id AND `user_id` = :u"
            );
            $upd->execute([
                ':st'   => $step['status'],
                ':cc'   => $step['correct_count'],
                ':sess' => json_encode($step['sessions']),
                ':id'   => (int) $row['id'],
                ':u'    => $userId,
            ]);
        } else {
            $upd = $pdo->prepare(
                "UPDATE `gharib_progress`
                 SET `status` = 'READY',
                     `test_correct_count` = 0,
                     `test_sessions` = '[]',
                     `mastered_at` = NULL
                 WHERE `id` = :id AND `user_id` = :u"
            );
            $upd->execute([':id' => (int) $row['id'], ':u' => $userId]);
        }

        $stmt = $pdo->prepare('SELECT * FROM `gharib_progress` WHERE `id` = :id LIMIT 1');
        $stmt->execute([':id' => (int) $row['id']]);
        $fresh = $stmt->fetch(PDO::FETCH_ASSOC) ?: $row;

        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }

    $pool = gh_test_pool_counts($pdo, $userId);
    gh_json_out(200, [
        'success'         => true,
        'correct'         => $isCorrect,
        'correct_meaning' => $correctMeaning,
        'already_counted' => $step['already_counted'],
        'just_mastered'   => $step['just_mastered'],
        'word'            => gh_word_payload([], $fresh),
        'stats'           => gh_user_stats($pdo, $userId),
        'test_pool'       => $pool['eligible'],
        'test_ready'      => $pool['ready'],
        'daily_review'    => gh_daily_review_state($pdo, $userId),
    ]);
} catch (Throwable $e) {
    error_log('[Gharib test_answer] ' . $e->getMessage());
    gh_json_out(500, ['success' => false, 'error' => 'Server error.']);
}
