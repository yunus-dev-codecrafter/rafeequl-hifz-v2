<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Ramadan Mode Helpers
 *
 * When Ramadan Mode is ON:
 *   - Active: Muraja'ah, Attention, Kalimaat, Prayer, Tafreet (+ Planned Absence), Flashcards, and general views.
 *   - Locked: Hifz Jadid, Tikrar Ams, Rabt.
 *   - Turning ON permanently graduates Rabt, Tikrar Ams, and any started Hifz Jadid into Muraja'ah.
 *   - Turning OFF lets Rabt gradually rebuild from new Hifz/Tikrar up to 10 pages before graduating again.
 */

if (!function_exists('rh_ramadan_ensure_schema')) {
    function rh_ramadan_ensure_schema(PDO $pdo): void
    {
        static $done = false;
        if ($done) {
            return;
        }
        $done = true;

        try {
            $col1 = $pdo->query("SHOW COLUMNS FROM `users` LIKE 'ramadan_mode'")->fetch();
            if (!is_array($col1)) {
                $pdo->exec("ALTER TABLE `users` ADD COLUMN `ramadan_mode` TINYINT(1) NOT NULL DEFAULT 0 AFTER `rabt_base_pages`");
            }
            $col2 = $pdo->query("SHOW COLUMNS FROM `users` LIKE 'ramadan_mode_since'")->fetch();
            if (!is_array($col2)) {
                $pdo->exec("ALTER TABLE `users` ADD COLUMN `ramadan_mode_since` DATE NULL DEFAULT NULL AFTER `ramadan_mode`");
            }
        } catch (Throwable $t) {
            // Non-fatal: columns may already exist or user lacks ALTER privilege
        }
    }
}

if (!function_exists('rh_ramadan_is_enabled')) {
    /**
     * @return array{enabled: bool, since: ?string}
     */
    function rh_ramadan_state(PDO $pdo, int $userId): array
    {
        rh_ramadan_ensure_schema($pdo);
        try {
            $stmt = $pdo->prepare('SELECT COALESCE(`ramadan_mode`, 0) AS `ramadan_mode`, `ramadan_mode_since` FROM `users` WHERE `id` = :u');
            $stmt->execute([':u' => $userId]);
            $row = $stmt->fetch();
            if ($row) {
                return [
                    'enabled' => ((int) $row['ramadan_mode']) === 1,
                    'since'   => $row['ramadan_mode_since'] ? (string) $row['ramadan_mode_since'] : null,
                ];
            }
        } catch (Throwable $t) {
        }
        return ['enabled' => false, 'since' => null];
    }

    function rh_ramadan_is_enabled(PDO $pdo, int $userId): bool
    {
        return rh_ramadan_state($pdo, $userId)['enabled'];
    }
}

if (!function_exists('rh_ramadan_locked_error')) {
    function rh_ramadan_locked_error(string $taskType = ''): array
    {
        return [
            'success'  => false,
            'code'     => 'RAMADAN_MODE_LOCKED',
            'task_type' => $taskType,
            'error'    => 'هذا النشاط مقفل أثناء وضع رمضان. المراجعة والعناية الخاصة والكلمات والصلاة والبطاقات فقط مفعّلة.',
            'error_en' => 'This activity is locked during Ramadan Mode. Only Muraja\'ah, Attention, Kalimaat, Prayer, and Flashcards are active.',
        ];
    }
}

if (!defined('RH_RAMADAN_MAX_BREAKS')) {
    define('RH_RAMADAN_MAX_BREAKS', 6);
    define('RH_RAMADAN_BREAK_SECONDS', 45 * 60); // 45 minutes
}

if (!function_exists('rh_ramadan_ensure_break_schema')) {
    function rh_ramadan_ensure_break_schema(PDO $pdo): void
    {
        static $done = false;
        if ($done) {
            return;
        }
        $done = true;

        try {
            $col1 = $pdo->query("SHOW COLUMNS FROM `daily_task_logs` LIKE 'ramadan_break_until'")->fetch();
            if (!is_array($col1)) {
                $pdo->exec("ALTER TABLE `daily_task_logs` ADD COLUMN `ramadan_break_until` DATETIME NULL DEFAULT NULL");
            }
            $col2 = $pdo->query("SHOW COLUMNS FROM `daily_task_logs` LIKE 'ramadan_breaks_used'")->fetch();
            if (!is_array($col2)) {
                $pdo->exec("ALTER TABLE `daily_task_logs` ADD COLUMN `ramadan_breaks_used` INT UNSIGNED NOT NULL DEFAULT 0");
            }
            $col3 = $pdo->query("SHOW COLUMNS FROM `daily_task_logs` LIKE 'ramadan_break_v2'")->fetch();
            if (!is_array($col3)) {
                $pdo->exec("ALTER TABLE `daily_task_logs` ADD COLUMN `ramadan_break_v2` TINYINT(1) NOT NULL DEFAULT 1");
                $pdo->exec("UPDATE `daily_task_logs` SET `ramadan_break_until` = NULL, `ramadan_breaks_used` = 0 WHERE `ramadan_break_until` IS NOT NULL OR `ramadan_breaks_used` > 0");
            }
            $col4 = $pdo->query("SHOW COLUMNS FROM `daily_task_logs` LIKE 'ramadan_breaks_disabled_date'")->fetch();
            if (!is_array($col4)) {
                $pdo->exec("ALTER TABLE `daily_task_logs` ADD COLUMN `ramadan_breaks_disabled_date` DATE NULL DEFAULT NULL");
            }
        } catch (Throwable $t) {
            // Non-fatal
        }
    }
}

if (!function_exists('rh_ramadan_break_thresholds')) {
    /**
     * Split $totalNeeded pages into ($numBreaks + 1) balanced blocks and return
     * the cumulative completed-page counts at which each break starts.
     *
     * @return int[]
     */
    function rh_ramadan_break_thresholds(int $totalNeeded, int $maxBreaks = RH_RAMADAN_MAX_BREAKS): array
    {
        // Divide the day's Muraja'ah into 6 divisions (5 breaks between divisions).
        // If fewer than 12 non-attention pages remain, cap divisions so each block
        // has at least 3 pages and never stops after every 1 page.
        if ($totalNeeded < 6 || $maxBreaks <= 0) {
            return [];
        }
        $divisions = $totalNeeded >= 12 ? 6 : (int) floor($totalNeeded / 3);
        $numBreaks = min($maxBreaks, max(0, $divisions - 1));
        if ($numBreaks <= 0) {
            return [];
        }
        $blocks = $numBreaks + 1;
        $base = (int) floor($totalNeeded / $blocks);
        $rem = $totalNeeded % $blocks;

        $thresholds = [];
        $cum = 0;
        for ($i = 0; $i < $numBreaks; $i++) {
            $cum += $base + ($i < $rem ? 1 : 0);
            $thresholds[] = $cum;
        }
        return $thresholds;
    }
}

if (!function_exists('rh_ramadan_breaks_disabled')) {
    function rh_ramadan_breaks_disabled(?array $taskRow): bool
    {
        if (!$taskRow || empty($taskRow['ramadan_breaks_disabled_date'])) {
            return false;
        }
        if (function_exists('rh_today')) {
            $today = rh_today();
        } else {
            $offset = (int) (defined('RH_DAY_CUTOFF_HOUR') ? RH_DAY_CUTOFF_HOUR : 6) * 3600;
            $today = date('Y-m-d', time() - $offset);
        }
        return (string) $taskRow['ramadan_breaks_disabled_date'] === $today;
    }
}

if (!function_exists('rh_ramadan_build_break_payload')) {
    function rh_ramadan_build_break_payload(?array $taskRow, int $totalNeeded, int $totalDone): array
    {
        $thresholds = rh_ramadan_break_thresholds($totalNeeded, RH_RAMADAN_MAX_BREAKS);
        $breaksUsed = $taskRow ? (int) ($taskRow['ramadan_breaks_used'] ?? 0) : 0;
        $breaksDisabled = rh_ramadan_breaks_disabled($taskRow);
        $untilRaw = ($taskRow && !empty($taskRow['ramadan_break_until'])) ? (string) $taskRow['ramadan_break_until'] : null;
        $untilTs = $untilRaw ? strtotime($untilRaw) : false;
        $now = time();
        $inBreak = !$breaksDisabled && ($untilTs !== false && $untilTs > $now);

        // Self-heal stale breaks from the old 1-page-per-break threshold
        $reachedCount = 0;
        foreach ($thresholds as $th) {
            if ($totalDone >= $th) {
                $reachedCount++;
            }
        }
        if ($breaksUsed > $reachedCount) {
            $inBreak = false;
            $breaksUsed = $reachedCount;
        }
        if ($breaksDisabled) {
            $inBreak = false;
        }

        $nextBreakAt = null;
        if (!$breaksDisabled) {
            foreach ($thresholds as $idx => $th) {
                if ($idx >= $breaksUsed && $totalDone < $th) {
                    $nextBreakAt = $th;
                    break;
                }
            }
        }

        return [
            'in_break'                  => $inBreak,
            'break_until'               => $inBreak ? date('c', $untilTs) : null,
            'break_remaining_seconds'   => $inBreak ? max(0, $untilTs - $now) : 0,
            'breaks_used'               => $breaksUsed,
            'breaks_disabled'           => $breaksDisabled,
            'total_breaks'              => count($thresholds),
            'break_duration_minutes'    => (int) (RH_RAMADAN_BREAK_SECONDS / 60),
            'thresholds'                => $thresholds,
            'next_break_at_completed'   => $nextBreakAt,
        ];
    }
}
