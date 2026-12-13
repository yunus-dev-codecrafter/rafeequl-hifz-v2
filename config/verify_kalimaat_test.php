<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - kalimaat test verification (CLI only).
 *
 * Checks the random-draw pool and the session-based mastery rule. Runs inside a
 * single transaction and always rolls back, so it keeps no users or progress
 * rows.
 *
 *   php config/verify_kalimaat_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require __DIR__ . '/database.php';
require_once __DIR__ . '/../api/kalimaat/_catalog.php';

function kv_assert(bool $condition, string $message, array &$failures): void
{
    if ($condition) {
        echo '  ✓ ' . $message . PHP_EOL;
        return;
    }
    $failures[] = $message;
    echo '  ✗ ' . $message . PHP_EOL;
}

$failures = [];
$userId = 0;

echo 'Kalimaat test verification' . PHP_EOL;

try {
    $columns = [];
    foreach ($pdo->query('SHOW COLUMNS FROM `kalimaat_progress`') as $row) {
        $columns[strtolower((string) $row['Field'])] = true;
    }
    kv_assert(isset($columns['last_test_session']), 'column exists: kalimaat_progress.last_test_session', $failures);
    kv_assert(isset($columns['last_tested_at']), 'column exists: kalimaat_progress.last_tested_at', $failures);
    kv_assert(isset($columns['test_correct']), 'column exists: kalimaat_progress.test_correct', $failures);

    if ($failures) {
        echo PHP_EOL . 'Schema is missing a required column. Run the migrations first.' . PHP_EOL;
        exit(1);
    }

    $pdo->beginTransaction();

    $email = 'kalimaat-verify-' . bin2hex(random_bytes(6)) . '@example.invalid';
    $stmt = $pdo->prepare(
        "INSERT INTO `users` (`name`, `email`, `password_hash`, `user_type`, `current_hifz_page`)
         VALUES ('Kalimaat Verify', :email, :hash, 'NEW', 604)"
    );
    $stmt->execute([
        ':email' => $email,
        ':hash' => password_hash('verify-only', PASSWORD_DEFAULT),
    ]);
    $userId = (int) $pdo->lastInsertId();

    $keyReady = str_repeat('a', 40);
    $keyLocked = str_repeat('b', 40);
    $keyMastered = str_repeat('c', 40);
    $keyZero = str_repeat('d', 40);

    $stmt = $pdo->prepare(
        "INSERT INTO `kalimaat_progress`
            (`user_id`, `word_key`, `word_text`, `meaning`, `surah_number`,
             `ayah_number`, `page_number`, `repeat_count`, `status`,
             `last_repeated_at`, `test_correct`)
         VALUES
            (:u, :k, :t, :m, 1, 1, :page, :reps, :st, NOW(), :correct)"
    );

    $rows = [
        [$keyReady, 'جاهزة', 'كلمة جاهزة', 500, 'READY', 1],
        [$keyLocked, 'مثبتة', 'كلمة تدريب', 120, 'LOCKED', 0],
        [$keyMastered, 'متقنة', 'كلمة متقنة', 500, 'MASTERED', 3],
        [$keyZero, 'صفر', 'كلمة بلا تكرار', 0, 'LOCKED', 0],
    ];
    foreach ($rows as $index => $row) {
        $stmt->execute([
            ':u' => $userId,
            ':k' => $row[0],
            ':t' => $row[1],
            ':m' => $row[2],
            ':page' => $index + 1,
            ':reps' => $row[3],
            ':st' => $row[4],
            ':correct' => $row[5],
        ]);
    }

    $zone = ['start' => 1, 'end' => 604, 'type' => 'NEW', 'current' => 604];
    $pool = kal_test_pool_counts($pdo, $userId, $zone);
    kv_assert($pool['eligible'] === 2, 'pool includes LOCKED + READY started words only', $failures);
    kv_assert($pool['ready'] === 1, 'pool reports READY words separately', $failures);

    // Random draw must always come from the pool: never a MASTERED word and
    // never a word with zero repetitions.
    $onlyPool = true;
    for ($i = 0; $i < 60; $i++) {
        $draw = kal_test_random_word($pdo, $userId, $zone);
        if ($draw === null || !in_array((string) $draw['word_key'], [$keyReady, $keyLocked], true)) {
            $onlyPool = false;
            break;
        }
    }
    kv_assert($onlyPool, 'random draw always returns a studied non-mastered word', $failures);

    // Session-based mastery: only READY words count, once per session.
    $ready = ['status' => 'READY', 'test_correct' => 0, 'last_test_session' => null];
    $step = kal_test_mastery_step($ready, true, 's1');
    kv_assert($step['counted'] && $step['correct_count'] === 1 && !$step['mastered'], 'first correct answer in a session counts (1/3)', $failures);

    $ready['test_correct'] = $step['correct_count'];
    $ready['last_test_session'] = 's1';
    $step = kal_test_mastery_step($ready, true, 's1');
    kv_assert(!$step['counted'] && $step['correct_count'] === 1, 'a second correct answer in the same session does not count', $failures);

    $step = kal_test_mastery_step($ready, true, 's2');
    kv_assert($step['counted'] && $step['correct_count'] === 2 && !$step['mastered'], 'first correct answer in a new session counts (2/3)', $failures);

    $ready['test_correct'] = $step['correct_count'];
    $ready['last_test_session'] = 's2';
    $step = kal_test_mastery_step($ready, true, 's3');
    kv_assert($step['counted'] && $step['correct_count'] === 3 && $step['mastered'], 'third session correct answer masters the word (3/3)', $failures);

    $locked = ['status' => 'LOCKED', 'test_correct' => 0, 'last_test_session' => null];
    $step = kal_test_mastery_step($locked, true, 's1');
    kv_assert(!$step['counted'] && !$step['mastered'], 'a LOCKED practice word never counts toward mastery', $failures);

    $step = kal_test_mastery_step($ready, false, 's4');
    kv_assert(!$step['counted'] && !$step['mastered'], 'a wrong answer never counts toward mastery', $failures);
} catch (Throwable $e) {
    $failures[] = $e->getMessage();
    echo '  ✗ ' . $e->getMessage() . PHP_EOL;
} finally {
    if ($pdo->inTransaction()) {
        $pdo->rollBack();
        echo 'Rolled back verification data.' . PHP_EOL;
    }
}

if ($failures) {
    echo PHP_EOL . 'FAILED: ' . count($failures) . ' check(s).' . PHP_EOL;
    exit(1);
}

echo PHP_EOL . 'OK: all kalimaat test checks passed.' . PHP_EOL;
exit(0);
