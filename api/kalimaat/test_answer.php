<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Grade one kalimaat test answer.
 * POST JSON: word_key, selected_meaning, test_session
 *
 * The client generates one 32-hex `test_session` per app session. Three correct
 * answers in three separate app sessions master a READY word. A LOCKED practice
 * word (still under 500 repetitions) can be answered for practice, but it does
 * not count toward mastery. A wrong answer is recorded as an attempt and does
 * not remove the word from the pool.
 */

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_catalog.php';

try {
    $input = kal_require_post();
    $authUser = rh_require_login($pdo);
    $userId = (int) $authUser['id'];

    $key = trim((string) ($input['word_key'] ?? ''));
    $selected = trim((string) ($input['selected_meaning'] ?? ''));
    $session = strtolower(trim((string) ($input['test_session'] ?? '')));
    if (strlen($key) !== 40 || $selected === '' || mb_strlen($selected) > 500 || !preg_match('/^[a-f0-9]{32}$/i', $session)) {
        kal_json_out(400, ['success' => false, 'error' => 'Invalid word_key, selected_meaning, or test_session.']);
    }

    $pdo->beginTransaction();
    try {
        $stmt = $pdo->prepare(
            'SELECT * FROM `kalimaat_progress` WHERE `user_id` = :u AND `word_key` = :k FOR UPDATE'
        );
        $stmt->execute([':u' => $userId, ':k' => $key]);
        $row = $stmt->fetch();

        if (!$row) {
            $pdo->rollBack();
            kal_json_out(404, ['success' => false, 'error' => 'Word not found.']);
        }
        if ((string) $row['status'] === 'MASTERED') {
            $pdo->rollBack();
            kal_json_out(409, [
                'success' => false,
                'code' => 'MASTERED',
                'error' => 'This word is already mastered.',
                'word' => kal_word_payload([], $row),
            ]);
        }
        if ((int) $row['repeat_count'] <= 0 || !in_array((string) $row['status'], ['LOCKED', 'READY'], true)) {
            $pdo->rollBack();
            kal_json_out(409, [
                'success' => false,
                'code' => 'NOT_STARTED',
                'error' => 'This word has not been started yet.',
                'word' => kal_word_payload([], $row),
            ]);
        }

        $correctMeaning = (string) $row['meaning'];
        $correct = kal_norm_key($selected) === kal_norm_key($correctMeaning);
        $attempts = (int) $row['test_attempts'] + 1;

        // Only READY words count toward mastery, and only the first correct
        // answer in a test session counts. This enforces "three correct answers
        // across separate sessions" even if the same option is clicked again.
        $step = kal_test_mastery_step($row, $correct, $session);
        $wasReady = $step['was_ready'];
        $counted = $step['counted'];
        $correctCount = $step['correct_count'];
        $mastered = $step['mastered'];
        $status = $mastered ? 'MASTERED' : (string) $row['status'];

        $stmt = $pdo->prepare(
            "UPDATE `kalimaat_progress`
             SET `test_attempts` = :attempts,
                 `test_correct` = :correct_count,
                 `last_test_session` = :session,
                 `last_tested_at` = NOW(),
                 `status` = :status,
                 `mastered_at` = :mastered_at
             WHERE `id` = :id AND `user_id` = :u"
        );
        $stmt->execute([
            ':attempts' => $attempts,
            ':correct_count' => $correctCount,
            ':session' => $counted ? $session : ($row['last_test_session'] ?? null),
            ':status' => $status,
            ':mastered_at' => $mastered ? date('Y-m-d H:i:s') : ($row['mastered_at'] ?? null),
            ':id' => (int) $row['id'],
            ':u' => $userId,
        ]);

        $stmt = $pdo->prepare('SELECT * FROM `kalimaat_progress` WHERE `id` = :id LIMIT 1');
        $stmt->execute([':id' => (int) $row['id']]);
        $fresh = $stmt->fetch() ?: $row;
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }

    kal_json_out(200, [
        'success' => true,
        'correct' => $correct,
        'counted' => $counted,
        'was_ready' => $wasReady,
        'correct_meaning' => $correctMeaning,
        'mastered' => $mastered,
        'mastery_correct' => KALIMAAT_TEST_MASTERY_CORRECT,
        'word' => kal_word_payload([], $fresh),
        'stats' => kal_user_stats($pdo, $userId),
    ]);
} catch (Throwable $e) {
    error_log('[Kalimaat test_answer] ' . $e->getMessage());
    kal_json_out(500, ['success' => false, 'error' => 'Server error. Please try again.']);
}
