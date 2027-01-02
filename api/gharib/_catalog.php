<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Shared helpers for Gharib al-Quran by Ibn Qutaybah (غريب القرآن لابن قتيبة).
 *
 * Sequential study from Al-Fatiha to An-Nas:
 *   - Entry gate requires 25 repetitions per session.
 *   - Each word has a target of 500 repetitions before entering READY -> 3-session mastery test.
 *   - Mastered words are divided into a 30-day daily audio review cycle (Muraja'ah-style).
 */

const GHARIB_TARGET = 500;
const GHARIB_ENTRY_MIN = 25;
const GHARIB_TEST_MASTERY_CORRECT = 3;
const GHARIB_CYCLE_DAYS = 30;

function gh_json_out(int $code, array $payload): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('Pragma: no-cache');
    header('Expires: 0');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE);
    exit;
}

function gh_today(?int $timestamp = null): string
{
    $ts = $timestamp ?? time();
    $offset = (int) (defined('RH_DAY_CUTOFF_HOUR') ? RH_DAY_CUTOFF_HOUR : 6) * 3600;
    return date('Y-m-d', $ts - $offset);
}

function gh_read_input(): array
{
    $input = $_GET;
    $raw = file_get_contents('php://input');
    if (is_string($raw) && $raw !== '') {
        $json = json_decode($raw, true);
        if (!is_array($json)) {
            gh_json_out(400, ['success' => false, 'error' => 'Invalid JSON payload.']);
        }
        $input = array_merge($input, $json);
    } elseif (!empty($_POST)) {
        $input = array_merge($input, $_POST);
    }
    return $input;
}

function gh_require_post(): array
{
    if (strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET')) !== 'POST') {
        gh_json_out(405, ['success' => false, 'error' => 'Method not allowed. Use POST.']);
    }
    return gh_read_input();
}

function gh_ensure_schema(PDO $pdo): void
{
    static $done = false;
    if ($done) return;
    $done = true;

    try {
        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS `gharib_progress` (
                `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                `user_id` INT UNSIGNED NOT NULL,
                `word_key` CHAR(40) NOT NULL,
                `order_index` INT UNSIGNED NOT NULL,
                `word_text` VARCHAR(255) NOT NULL,
                `meaning` TEXT NOT NULL,
                `surah_number` TINYINT UNSIGNED NOT NULL,
                `ayah_number` SMALLINT UNSIGNED NOT NULL,
                `page_number` SMALLINT UNSIGNED NOT NULL,
                `repeat_count` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                `status` ENUM('LOCKED','READY','MASTERED') NOT NULL DEFAULT 'LOCKED',
                `test_correct_count` TINYINT UNSIGNED NOT NULL DEFAULT 0,
                `test_sessions` VARCHAR(255) NULL DEFAULT NULL,
                `locked_at` DATETIME NULL DEFAULT NULL,
                `last_repeated_at` DATETIME NULL DEFAULT NULL,
                `mastered_at` DATETIME NULL DEFAULT NULL,
                PRIMARY KEY (`id`),
                UNIQUE KEY `uniq_user_word` (`user_id`, `word_key`),
                KEY `idx_user_status` (`user_id`, `status`),
                KEY `idx_user_order` (`user_id`, `order_index`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
        );
        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS `gharib_daily_logs` (
                `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                `user_id` INT UNSIGNED NOT NULL,
                `task_date` DATE NOT NULL,
                `cycle_day` TINYINT UNSIGNED NOT NULL DEFAULT 1,
                `total_words` INT UNSIGNED NOT NULL DEFAULT 0,
                `completed_count` INT UNSIGNED NOT NULL DEFAULT 0,
                `completed_keys` LONGTEXT NULL DEFAULT NULL,
                `is_completed` TINYINT(1) NOT NULL DEFAULT 0,
                `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                PRIMARY KEY (`id`),
                UNIQUE KEY `uniq_user_date` (`user_id`, `task_date`),
                KEY `idx_user_done` (`user_id`, `is_completed`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
        );
    } catch (Throwable $e) {
        error_log('[Gharib schema] ' . $e->getMessage());
    }
}

/** @return array{meta: array<string,mixed>, words: array<int,array<string,mixed>>} */
function gh_catalog(): array
{
    static $cat = null;
    if (is_array($cat)) return $cat;

    $file = __DIR__ . '/../../web/data/gharib/catalog.json';
    if (!is_readable($file)) {
        throw new RuntimeException('Gharib al-Quran catalog is not installed.');
    }
    $decoded = json_decode((string) file_get_contents($file), true);
    if (!is_array($decoded) || !isset($decoded['words']) || !is_array($decoded['words'])) {
        throw new RuntimeException('Gharib al-Quran catalog is invalid.');
    }
    $cat = [
        'meta'  => is_array($decoded['meta'] ?? null) ? $decoded['meta'] : [],
        'words' => $decoded['words'],
    ];
    return $cat;
}

/** @return array<int,array<string,mixed>> */
function gh_words(): array
{
    return gh_catalog()['words'];
}

function gh_find_word(string $key): ?array
{
    if (strlen($key) !== 40) return null;
    foreach (gh_words() as $w) {
        if (hash_equals((string) ($w['key'] ?? ''), $key)) {
            return $w;
        }
    }
    return null;
}

/** @return array<string,array<string,mixed>> */
function gh_progress_map(PDO $pdo, int $userId): array
{
    $stmt = $pdo->prepare('SELECT * FROM `gharib_progress` WHERE `user_id` = :u');
    $stmt->execute([':u' => $userId]);
    $map = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $map[(string) $row['word_key']] = $row;
    }
    return $map;
}

function gh_locked_row(PDO $pdo, int $userId): ?array
{
    $stmt = $pdo->prepare(
        "SELECT * FROM `gharib_progress`
         WHERE `user_id` = :u AND `status` = 'LOCKED'
         ORDER BY `order_index` ASC, `id` ASC
         LIMIT 1"
    );
    $stmt->execute([':u' => $userId]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    return $row ?: null;
}

function gh_word_payload(array $word, ?array $progress): array
{
    $src = $progress ?: $word;
    $count = $progress ? (int) $progress['repeat_count'] : 0;
    $status = $progress ? (string) $progress['status'] : 'UNSTARTED';
    $testCorrect = $progress ? (int) ($progress['test_correct_count'] ?? 0) : 0;
    $key = (string) ($progress['word_key'] ?? $word['key'] ?? '');

    return [
        'key'                => $key,
        'order_index'        => (int) ($progress['order_index'] ?? $word['order_index'] ?? 0),
        'surah'              => (int) ($progress['surah_number'] ?? $word['surah'] ?? 0),
        'ayah'               => (int) ($progress['ayah_number'] ?? $word['ayah'] ?? 0),
        'page'               => (int) ($progress['page_number'] ?? $word['page'] ?? 0),
        'text'               => (string) ($progress['word_text'] ?? $word['text'] ?? ''),
        'meaning'            => (string) ($progress['meaning'] ?? $word['meaning'] ?? ''),
        'book'               => 'غريب القرآن لابن قتيبة',
        'repeat_count'       => $count,
        'target'             => GHARIB_TARGET,
        'status'             => $status,
        'test_correct_count' => $testCorrect,
        'test_target'        => GHARIB_TEST_MASTERY_CORRECT,
    ];
}

/** Pick the next sequential word from Al-Fatiha to An-Nas. */
function gh_pick_next_sequential_word(PDO $pdo, int $userId): ?array
{
    $progress = gh_progress_map($pdo, $userId);
    foreach (gh_words() as $word) {
        if (!isset($progress[(string) $word['key']])) {
            return $word;
        }
    }
    return null;
}

function gh_ensure_locked(PDO $pdo, int $userId): ?array
{
    gh_ensure_schema($pdo);
    $pdo->beginTransaction();
    try {
        $stmt = $pdo->prepare('SELECT `id` FROM `users` WHERE `id` = :u FOR UPDATE');
        $stmt->execute([':u' => $userId]);

        $locked = gh_locked_row($pdo, $userId);
        if ($locked) {
            $pdo->commit();
            return $locked;
        }

        $word = gh_pick_next_sequential_word($pdo, $userId);
        if (!$word) {
            $pdo->commit();
            return null;
        }

        $stmt = $pdo->prepare(
            "INSERT INTO `gharib_progress`
                (`user_id`, `word_key`, `order_index`, `word_text`, `meaning`,
                 `surah_number`, `ayah_number`, `page_number`, `repeat_count`,
                 `status`, `locked_at`)
             VALUES
                (:u, :k, :ord, :t, :m, :s, :a, :p, 0, 'LOCKED', NOW())
             ON DUPLICATE KEY UPDATE `id` = `id`"
        );
        $stmt->execute([
            ':u'   => $userId,
            ':k'   => (string) $word['key'],
            ':ord' => (int) $word['order_index'],
            ':t'   => (string) $word['text'],
            ':m'   => (string) $word['meaning'],
            ':s'   => (int) $word['surah'],
            ':a'   => (int) $word['ayah'],
            ':p'   => (int) $word['page'],
        ]);

        $locked = gh_locked_row($pdo, $userId);
        $pdo->commit();
        return $locked;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
}

function gh_user_stats(PDO $pdo, int $userId): array
{
    $stmt = $pdo->prepare(
        "SELECT
            COUNT(*) AS `total_words`,
            SUM(CASE WHEN `status` = 'LOCKED' THEN 1 ELSE 0 END) AS `locked_words`,
            SUM(CASE WHEN `status` = 'READY' THEN 1 ELSE 0 END) AS `ready_words`,
            SUM(CASE WHEN `status` = 'MASTERED' THEN 1 ELSE 0 END) AS `mastered_words`,
            COALESCE(SUM(`repeat_count`), 0) AS `total_repetitions`
         FROM `gharib_progress`
         WHERE `user_id` = :u"
    );
    $stmt->execute([':u' => $userId]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC) ?: [];
    $catalogTotal = count(gh_words());
    return [
        'total_words'       => (int) ($row['total_words'] ?? 0),
        'locked_words'      => (int) ($row['locked_words'] ?? 0),
        'ready_words'       => (int) ($row['ready_words'] ?? 0),
        'mastered_words'    => (int) ($row['mastered_words'] ?? 0),
        'total_repetitions' => (int) ($row['total_repetitions'] ?? 0),
        'catalog_total'     => $catalogTotal,
    ];
}

function gh_norm_key(string $text): string
{
    $s = preg_replace('/[\x{0610}-\x{061A}\x{064B}-\x{065F}\x{0670}\x{06D6}-\x{06ED}\x{0640}]/u', '', $text);
    $s = str_replace(['أ', 'إ', 'آ', 'ٱ'], 'ا', (string) $s);
    $s = str_replace(['ى', 'ة'], ['ي', 'ه'], $s);
    $s = preg_replace('/[\x{060C}\x{061B}\x{061F}\x{066A}-\x{066D}\x{06D4}]/u', ' ', $s);
    $s = preg_replace('/\s+/u', ' ', trim((string) $s));
    return (string) $s;
}

function gh_test_pool_counts(PDO $pdo, int $userId): array
{
    $stmt = $pdo->prepare(
        "SELECT
            COUNT(*) AS `eligible`,
            SUM(CASE WHEN `status` = 'READY' THEN 1 ELSE 0 END) AS `ready`
         FROM `gharib_progress`
         WHERE `user_id` = :u AND `status` IN ('READY', 'MASTERED')"
    );
    $stmt->execute([':u' => $userId]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC) ?: [];
    return [
        'eligible' => (int) ($row['eligible'] ?? 0),
        'ready'    => (int) ($row['ready'] ?? 0),
    ];
}

function gh_test_random_word(PDO $pdo, int $userId, array $exclude = []): ?array
{
    $exclude = array_values(array_filter(array_map('strval', $exclude), fn($k) => strlen($k) === 40));
    $stmt = $pdo->prepare(
        "SELECT * FROM `gharib_progress`
         WHERE `user_id` = :u AND `status` IN ('READY', 'MASTERED')"
    );
    $stmt->execute([':u' => $userId]);
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
    if (!$rows) return null;

    $unasked = [];
    if ($exclude) {
        $exSet = array_flip($exclude);
        foreach ($rows as $r) {
            if (!isset($exSet[(string) $r['word_key']])) {
                $unasked[] = $r;
            }
        }
    } else {
        $unasked = $rows;
    }

    $pool = $unasked ?: $rows;
    return $pool[random_int(0, count($pool) - 1)];
}

function gh_test_options(array $word, string $correct, int $count = 4): array
{
    $options = [$correct];
    $seen = [gh_norm_key($correct) => true];
    $catalog = gh_words();
    $n = count($catalog);
    $attempts = 0;

    while (count($options) < $count && $attempts < 200 && $n > 0) {
        $attempts++;
        $cand = $catalog[random_int(0, $n - 1)];
        $m = trim((string) ($cand['meaning'] ?? ''));
        if ($m === '') continue;
        $nk = gh_norm_key($m);
        if ($nk === '' || isset($seen[$nk])) continue;
        $seen[$nk] = true;
        $options[] = $m;
    }
    shuffle($options);
    return $options;
}

function gh_test_question_payload(array $row): array
{
    $meaning = (string) $row['meaning'];
    $key = (string) $row['word_key'];
    return [
        'key'                => $key,
        'order_index'        => (int) $row['order_index'],
        'surah'              => (int) $row['surah_number'],
        'ayah'               => (int) $row['ayah_number'],
        'page'               => (int) $row['page_number'],
        'text'               => (string) $row['word_text'],
        'book'               => 'غريب القرآن لابن قتيبة',
        'status'             => (string) $row['status'],
        'test_correct_count' => (int) ($row['test_correct_count'] ?? 0),
        'test_target'        => GHARIB_TEST_MASTERY_CORRECT,
        'options'            => gh_test_options($row, $meaning, 4),
    ];
}

function gh_test_mastery_step(array $row, bool $correct, string $session): array
{
    $sessions = [];
    if (!empty($row['test_sessions'])) {
        $dec = json_decode((string) $row['test_sessions'], true);
        if (is_array($dec)) {
            $sessions = array_values(array_filter(array_map('strval', $dec)));
        }
    }

    if (!$correct) {
        return [
            'status'          => 'READY',
            'correct_count'   => 0,
            'sessions'        => [],
            'already_counted' => false,
            'just_mastered'   => false,
        ];
    }

    if ((string) $row['status'] === 'MASTERED') {
        return [
            'status'          => 'MASTERED',
            'correct_count'   => max(GHARIB_TEST_MASTERY_CORRECT, (int) ($row['test_correct_count'] ?? 0)),
            'sessions'        => $sessions,
            'already_counted' => false,
            'just_mastered'   => false,
        ];
    }

    if ($session !== '' && in_array($session, $sessions, true)) {
        return [
            'status'          => 'READY',
            'correct_count'   => count($sessions),
            'sessions'        => $sessions,
            'already_counted' => true,
            'just_mastered'   => false,
        ];
    }

    if ($session !== '') {
        $sessions[] = $session;
    }
    $count = $session !== '' ? count($sessions) : ((int) ($row['test_correct_count'] ?? 0) + 1);
    $justMastered = $count >= GHARIB_TEST_MASTERY_CORRECT;

    return [
        'status'          => $justMastered ? 'MASTERED' : 'READY',
        'correct_count'   => $count,
        'sessions'        => $sessions,
        'already_counted' => false,
        'just_mastered'   => $justMastered,
    ];
}

/**
 * Compute today's 30-day Muraja'ah-style review slice of MASTERED words.
 */
function gh_daily_review_state(PDO $pdo, int $userId, ?string $today = null): array
{
    gh_ensure_schema($pdo);
    $today = $today ?: gh_today();

    $mStmt = $pdo->prepare(
        "SELECT * FROM `gharib_progress`
         WHERE `user_id` = :u AND `status` = 'MASTERED'
         ORDER BY `order_index` ASC, `id` ASC"
    );
    $mStmt->execute([':u' => $userId]);
    $masteredRows = $mStmt->fetchAll(PDO::FETCH_ASSOC);
    $totalMastered = count($masteredRows);

    if ($totalMastered === 0) {
        return [
            'active'          => false,
            'task_date'       => $today,
            'cycle_day'       => 1,
            'cycle_days'      => GHARIB_CYCLE_DAYS,
            'total_mastered'  => 0,
            'total_words'     => 0,
            'completed_count' => 0,
            'completed_keys'  => [],
            'is_completed'    => true,
            'words'           => [],
        ];
    }

    // Check if today already has a daily log row
    $dStmt = $pdo->prepare(
        'SELECT * FROM `gharib_daily_logs` WHERE `user_id` = :u AND `task_date` = :d LIMIT 1'
    );
    $dStmt->execute([':u' => $userId, ':d' => $today]);
    $dailyRow = $dStmt->fetch(PDO::FETCH_ASSOC);

    if ($dailyRow) {
        $cycleDay = max(1, min(GHARIB_CYCLE_DAYS, (int) $dailyRow['cycle_day']));
    } else {
        // Count how many prior days were completed to advance 1..30
        $cStmt = $pdo->prepare(
            'SELECT COUNT(*) FROM `gharib_daily_logs` WHERE `user_id` = :u AND `task_date` < :d AND `is_completed` = 1'
        );
        $cStmt->execute([':u' => $userId, ':d' => $today]);
        $completedDays = (int) $cStmt->fetchColumn();
        $cycleDay = ($completedDays % GHARIB_CYCLE_DAYS) + 1;
    }

    // Divide totalMastered into 30 balanced buckets; if < 30, wrap around so every day has 1 word
    if ($totalMastered < GHARIB_CYCLE_DAYS) {
        $idx = ($cycleDay - 1) % $totalMastered;
        $sliceRows = [$masteredRows[$idx]];
    } else {
        $base = (int) floor($totalMastered / GHARIB_CYCLE_DAYS);
        $rem = $totalMastered % GHARIB_CYCLE_DAYS;
        $offset = 0;
        for ($d = 1; $d < $cycleDay; $d++) {
            $offset += $base + ($d <= $rem ? 1 : 0);
        }
        $size = $base + ($cycleDay <= $rem ? 1 : 0);
        $sliceRows = array_slice($masteredRows, $offset, $size);
    }

    $sliceWords = array_map(fn($r) => gh_word_payload([], $r), $sliceRows);
    $sliceKeys = array_map(fn($w) => $w['key'], $sliceWords);
    $sliceKeySet = array_flip($sliceKeys);

    $completedKeys = [];
    if ($dailyRow && !empty($dailyRow['completed_keys'])) {
        $dec = json_decode((string) $dailyRow['completed_keys'], true);
        if (is_array($dec)) {
            foreach ($dec as $k) {
                $ks = (string) $k;
                if (isset($sliceKeySet[$ks])) {
                    $completedKeys[] = $ks;
                }
            }
        }
    }
    $completedKeys = array_values(array_unique($completedKeys));
    $totalSlice = count($sliceWords);
    $completedCount = count($completedKeys);
    $isCompleted = $totalSlice > 0 && $completedCount >= $totalSlice;

    if (!$dailyRow) {
        $pdo->prepare(
            'INSERT IGNORE INTO `gharib_daily_logs`
                (`user_id`, `task_date`, `cycle_day`, `total_words`, `completed_count`, `completed_keys`, `is_completed`)
             VALUES (:u, :d, :cd, :tw, 0, :ck, 0)'
        )->execute([
            ':u'  => $userId,
            ':d'  => $today,
            ':cd' => $cycleDay,
            ':tw' => $totalSlice,
            ':ck' => json_encode([]),
        ]);
    } else {
        // Keep total_words / completed_count synced if new words were mastered today
        if ((int) $dailyRow['total_words'] !== $totalSlice || (int) $dailyRow['completed_count'] !== $completedCount || ((int) $dailyRow['is_completed'] === 1) !== $isCompleted) {
            $pdo->prepare(
                'UPDATE `gharib_daily_logs`
                 SET `total_words` = :tw, `completed_count` = :cc, `completed_keys` = :ck, `is_completed` = :done
                 WHERE `id` = :id'
            )->execute([
                ':tw'   => $totalSlice,
                ':cc'   => $completedCount,
                ':ck'   => json_encode($completedKeys),
                ':done' => $isCompleted ? 1 : 0,
                ':id'   => (int) $dailyRow['id'],
            ]);
        }
    }

    return [
        'active'          => true,
        'task_date'       => $today,
        'cycle_day'       => $cycleDay,
        'cycle_days'      => GHARIB_CYCLE_DAYS,
        'total_mastered'  => $totalMastered,
        'total_words'     => $totalSlice,
        'completed_count' => $completedCount,
        'completed_keys'  => $completedKeys,
        'is_completed'    => $isCompleted,
        'words'           => $sliceWords,
    ];
}
