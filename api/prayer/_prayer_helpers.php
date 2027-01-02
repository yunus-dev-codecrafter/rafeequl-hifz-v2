<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Shared Prayer Recitation Helpers
 */

/**
 * Ensure database schema and required columns are up to date.
 */
if (!function_exists('json_out')) {
    function json_out(int $code, array $payload): void
    {
        http_response_code($code);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode($payload, JSON_UNESCAPED_UNICODE);
        exit;
    }
}

function rh_prayer_ensure_schema(PDO $pdo): void
{
    static $ensured = false;
    if ($ensured) {
        return;
    }
    $ensured = true;

    try {
        require_once __DIR__ . '/../../config/migrate_v18.php';
        if (function_exists('rh_migrate_v18')) {
            rh_migrate_v18($pdo);
        }
    } catch (Throwable $t) {
        error_log('[Prayer Schema Ensure Error] ' . $t->getMessage());
    }
}

/**
 * Load Uthmani verse texts for [startAyah..endAyah] in surah.
 * @return array<array{surah:int, ayah:int, text:string}>
 */
function rh_prayer_load_verses(int $surah, int $startAyah, int $endAyah): array
{
    static $quran = null;
    if ($quran === null) {
        $file = __DIR__ . '/../../web/data/quran-uthmani.json';
        if (is_file($file)) {
            $raw = @file_get_contents($file);
            $quran = $raw ? json_decode($raw, true) : [];
        } else {
            $quran = [];
        }
        if (!is_array($quran)) {
            $quran = [];
        }
    }

    $out = [];
    $surahList = $quran[(string) $surah] ?? [];
    for ($a = $startAyah; $a <= $endAyah; $a++) {
        $text = $surahList[$a - 1] ?? '';
        $out[] = [
            'surah' => $surah,
            'ayah'  => $a,
            'text'  => $text,
        ];
    }
    return $out;
}

/**
 * Load Arabic & English surah names.
 */
function rh_prayer_load_labels(): array
{
    static $labels = null;
    if ($labels === null) {
        $file = __DIR__ . '/../../api/data/labels.php';
        if (is_file($file)) {
            $loaded = require $file;
            if (is_array($loaded)) {
                $labels = $loaded;
            } elseif (isset($GLOBALS['labels']) && is_array($GLOBALS['labels'])) {
                $labels = $GLOBALS['labels'];
            } else {
                $labels = ['surahs' => []];
            }
        } else {
            $labels = ['surahs' => []];
        }
    }
    return $labels;
}

/**
 * Build ordered list of all memorized verses for a user.
 * @return array{verses: array<array{surah:int, ayah:int, page:int}>, keySet: array<string,bool>, maxPage: int}
 */
function rh_prayer_get_all_memorized_verses(PDO $pdo, int $userId): array
{
    rh_prayer_ensure_schema($pdo);

    $uStmt = $pdo->prepare('SELECT `user_type`, `current_hifz_page` FROM `users` WHERE `id` = :id');
    $uStmt->execute([':id' => $userId]);
    $userRow = $uStmt->fetch();

    $utype = (string) ($userRow['user_type'] ?? 'NEW');
    $maxPage = ($utype === 'COMPLETE') ? 604 : max(1, (int) ($userRow['current_hifz_page'] ?? 1));

    $pageMapFile = __DIR__ . '/../../web/js/madinah_page_verses.json';
    $pageMap = is_file($pageMapFile) ? json_decode((string) @file_get_contents($pageMapFile), true) : [];
    if (!is_array($pageMap)) $pageMap = [];

    $allVerses = [];
    $keySet = [];
    $cappedPage = min($maxPage, count($pageMap));

    for ($p = 0; $p < $cappedPage; $p++) {
        $sections = $pageMap[$p];
        if (!is_array($sections)) continue;
        $pageNumber = $p + 1;
        foreach ($sections as $sec) {
            $s = (int) $sec[0];
            $startA = (int) $sec[1];
            $endA = (int) $sec[2];
            for ($a = $startA; $a <= $endA; $a++) {
                $k = "{$s}:{$a}";
                if (!isset($keySet[$k])) {
                    $keySet[$k] = true;
                    $allVerses[] = [
                        'surah' => $s,
                        'ayah'  => $a,
                        'page'  => $pageNumber,
                    ];
                }
            }
        }
    }

    if (empty($allVerses)) {
        for ($a = 1; $a <= 7; $a++) {
            $allVerses[] = ['surah' => 1, 'ayah' => $a, 'page' => 1];
            $keySet["1:{$a}"] = true;
        }
    }

    return [
        'verses'  => $allVerses,
        'keySet'  => $keySet,
        'maxPage' => $maxPage,
    ];
}

/**
 * Compute cycle statistics for a user and cycle.
 */
function rh_prayer_get_cycle_stats(PDO $pdo, int $userId, int $cycleNumber): array
{
    rh_prayer_ensure_schema($pdo);

    $mem = rh_prayer_get_all_memorized_verses($pdo, $userId);
    $totalVerses = count($mem['verses']);
    $memorizedKeySet = $mem['keySet'];

    $mStmt = $pdo->prepare(
        "SELECT `surah_number`, `start_ayah`, `end_ayah` 
         FROM `prayer_recitations` 
         WHERE `user_id` = :u AND `status` = 'MASTERED' AND `cycle_number` = :c"
    );
    $mStmt->execute([':u' => $userId, ':c' => $cycleNumber]);
    $rows = $mStmt->fetchAll();

    $masteredKeys = [];
    foreach ($rows as $r) {
        $s = (int) $r['surah_number'];
        $sa = (int) $r['start_ayah'];
        $ea = (int) $r['end_ayah'];
        for ($a = $sa; $a <= $ea; $a++) {
            $k = "{$s}:{$a}";
            if (isset($memorizedKeySet[$k])) {
                $masteredKeys[$k] = true;
            }
        }
    }
    $masteredCount = count($masteredKeys);
    $percent = ($totalVerses > 0) ? min(100, (int) round(($masteredCount / $totalVerses) * 100)) : 0;

    return [
        'cycle_number'           => $cycleNumber,
        'total_memorized_verses' => $totalVerses,
        'mastered_verses'        => $masteredCount,
        'remaining_verses'       => max(0, $totalVerses - $masteredCount),
        'percent'                => $percent,
        'cycle_completed'        => ($masteredCount >= $totalVerses && $totalVerses > 0),
    ];
}

/* ==========================================================================
   Prayer V2 Helpers (Attention 20-Rak'ah, Khatmah Nafl, Running Late)
   ========================================================================== */

if (!function_exists('rh_prayer_v2_ensure_schema')) {
    function rh_prayer_v2_ensure_schema(PDO $pdo): void
    {
        static $v2Ensured = false;
        if ($v2Ensured) {
            return;
        }
        $v2Ensured = true;

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS `prayer_attention_state` (
                `user_id` INT NOT NULL,
                `page_number` INT NULL,
                `quiz_passed` TINYINT(1) NOT NULL DEFAULT 0,
                `rakah_count` INT NOT NULL DEFAULT 0,
                `audit_passed` TINYINT(1) NOT NULL DEFAULT 0,
                `started_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                PRIMARY KEY (`user_id`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
        );

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS `prayer_khatmah_state` (
                `user_id` INT NOT NULL,
                `current_page` INT NOT NULL DEFAULT 2,
                `khatmah_count` INT NOT NULL DEFAULT 0,
                `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                PRIMARY KEY (`user_id`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
        );

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS `prayer_late_pages` (
                `id` INT NOT NULL AUTO_INCREMENT,
                `user_id` INT NOT NULL,
                `page_number` INT NOT NULL,
                `source_task` ENUM('RABT', 'MURAJAAH') NOT NULL,
                `task_id` INT NULL,
                `task_date` DATE NOT NULL,
                `cycle_key` VARCHAR(64) NOT NULL DEFAULT '',
                `status` ENUM('PENDING', 'COMPLETED', 'TAFREET_EXPIRED') NOT NULL DEFAULT 'PENDING',
                `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                `completed_at` DATETIME NULL,
                PRIMARY KEY (`id`),
                KEY `idx_plp_user_status` (`user_id`, `status`),
                KEY `idx_plp_user_date` (`user_id`, `task_date`),
                KEY `idx_plp_user_cycle` (`user_id`, `cycle_key`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
        );
    }
}

if (!function_exists('rh_prayer_load_page_verses')) {
    /**
     * Load all verses on a given Madinah Mushaf page (1..604).
     * @return array<array{page:int, surah:int, ayah:int, surah_name_ar:string, surah_name_en:string, text:string, key:string}>
     */
    function rh_prayer_load_page_verses(int $page): array
    {
        if ($page < 1 || $page > 604) {
            return [];
        }
        static $pageMap = null;
        if ($pageMap === null) {
            $pageMapFile = __DIR__ . '/../../web/js/madinah_page_verses.json';
            $pageMap = is_file($pageMapFile) ? json_decode((string) @file_get_contents($pageMapFile), true) : [];
            if (!is_array($pageMap)) $pageMap = [];
        }
        $sections = $pageMap[$page - 1] ?? [];
        if (!is_array($sections) || empty($sections)) {
            return [];
        }

        $labels = rh_prayer_load_labels();
        $surahsMeta = $labels['surahs'] ?? [];
        $out = [];

        foreach ($sections as $sec) {
            $s = (int) ($sec[0] ?? 0);
            $sa = (int) ($sec[1] ?? 0);
            $ea = (int) ($sec[2] ?? 0);
            if ($s < 1 || $sa < 1 || $ea < $sa) continue;
            $meta = $surahsMeta[(string) $s] ?? ($surahsMeta[$s] ?? []);
            $nameAr = (string) ($meta['ar'] ?? $meta['name_ar'] ?? ("سورة {$s}"));
            $nameEn = (string) ($meta['en'] ?? $meta['name_en'] ?? ("Surah {$s}"));
            $verses = rh_prayer_load_verses($s, $sa, $ea);
            foreach ($verses as $v) {
                $out[] = [
                    'page'          => $page,
                    'surah'         => (int) $v['surah'],
                    'ayah'          => (int) $v['ayah'],
                    'surah_name_ar' => $nameAr,
                    'surah_name_en' => $nameEn,
                    'text'          => (string) $v['text'],
                    'key'           => $v['surah'] . ':' . $v['ayah'],
                ];
            }
        }
        return $out;
    }
}

if (!function_exists('rh_prayer_current_cycle_key')) {
    /**
     * Compute a stable identifier for the user's current Muraja'ah cycle round.
     */
    function rh_prayer_current_cycle_key(PDO $pdo, int $userId, string $today): string
    {
        try {
            $stmt = $pdo->prepare(
                "SELECT `start_page`, `task_date`
                 FROM `daily_task_logs`
                 WHERE `user_id` = :u AND `task_type` = 'MURAJAAH' AND `is_completed` = 1
                 ORDER BY `task_date` DESC, `id` DESC
                 LIMIT 30"
            );
            $stmt->execute([':u' => $userId]);
            $rows = $stmt->fetchAll();
            $earliest = null;
            foreach ($rows as $r) {
                $earliest = (string) $r['task_date'];
                if ((int) $r['start_page'] === 1) {
                    break;
                }
            }
            return $earliest ? ('cycle_' . $earliest) : ('cycle_' . $today);
        } catch (Throwable $t) {
            return 'cycle_' . $today;
        }
    }
}

if (!function_exists('rh_prayer_late_locked_set')) {
    /**
     * Page numbers currently moved to Running Late Prayer (PENDING).
     * While PENDING for a given task_date, they are excluded from Rabt/Muraja'ah's
     * remaining required pages for that day.
     *
     * @return array<int,bool>
     */
    function rh_prayer_late_locked_set(PDO $pdo, int $userId, ?string $taskDate = null): array
    {
        rh_prayer_v2_ensure_schema($pdo);
        try {
            $sql = "SELECT `page_number` FROM `prayer_late_pages` WHERE `user_id` = :u AND `status` = 'PENDING'";
            $params = [':u' => $userId];
            if ($taskDate !== null && $taskDate !== '') {
                $sql .= " AND `task_date` = :d";
                $params[':d'] = $taskDate;
            }
            $stmt = $pdo->prepare($sql);
            $stmt->execute($params);
            $set = [];
            foreach ($stmt->fetchAll(PDO::FETCH_COLUMN) as $p) {
                $set[(int) $p] = true;
            }
            return $set;
        } catch (Throwable $t) {
            return [];
        }
    }
}

if (!function_exists('rh_prayer_expire_late_pages_on_cycle_end')) {
    /**
     * Called when a Muraja'ah cycle ends or rolls over.
     * Any PENDING late pages from that finished cycle are marked TAFREET_EXPIRED
     * and add a يوم تفريط penalty to the user.
     */
    function rh_prayer_expire_late_pages_on_cycle_end(PDO $pdo, int $userId): int
    {
        rh_prayer_v2_ensure_schema($pdo);
        try {
            $stmt = $pdo->prepare(
                "SELECT COUNT(*) FROM `prayer_late_pages`
                 WHERE `user_id` = :u AND `status` = 'PENDING'"
            );
            $stmt->execute([':u' => $userId]);
            $pendingCount = (int) $stmt->fetchColumn();
            if ($pendingCount <= 0) {
                return 0;
            }

            $pdo->prepare(
                "UPDATE `prayer_late_pages`
                 SET `status` = 'TAFREET_EXPIRED'
                 WHERE `user_id` = :u AND `status` = 'PENDING'"
            )->execute([':u' => $userId]);

            $pdo->prepare(
                "UPDATE `users`
                 SET `tafreet_count` = `tafreet_count` + 1,
                     `clean_streak_days` = 0
                 WHERE `id` = :u"
            )->execute([':u' => $userId]);

            return $pendingCount;
        } catch (Throwable $t) {
            return 0;
        }
    }
}
