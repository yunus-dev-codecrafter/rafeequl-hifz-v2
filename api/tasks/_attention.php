<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Compulsory Daily Special Attention Helpers
 *
 * When a student has active pages in `special_attention_pages`, Special Attention
 * becomes a compulsory daily task: completing at least 1 page on that app day
 * satisfies the daily requirement, while the student may still complete more pages
 * if they wish.
 */

if (!function_exists('rh_attention_ensure_schema')) {
    function rh_attention_ensure_schema(PDO $pdo): void
    {
        static $ensured = false;
        if ($ensured) {
            return;
        }
        $ensured = true;

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS `special_attention_pages` (
                `id` INT NOT NULL AUTO_INCREMENT,
                `user_id` INT NOT NULL,
                `page_number` INT NOT NULL,
                `source_task` ENUM('RABT', 'MURAJAAH') NOT NULL,
                `status` ENUM('PENDING', 'IN_PROGRESS', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
                `attempts_count` INT NOT NULL DEFAULT 3,
                `hifz_progress` JSON NULL,
                `escalated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                `completed_at` DATETIME NULL,
                PRIMARY KEY (`id`),
                KEY `idx_sa_user_status` (`user_id`, `status`),
                KEY `idx_sa_user_page` (`user_id`, `page_number`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
        );

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS `special_attention_daily` (
                `id` INT NOT NULL AUTO_INCREMENT,
                `user_id` INT NOT NULL,
                `task_date` DATE NOT NULL,
                `completed_count` INT NOT NULL DEFAULT 0,
                `is_completed` TINYINT(1) NOT NULL DEFAULT 0,
                `last_rollover_date` DATE NULL,
                `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                PRIMARY KEY (`id`),
                UNIQUE KEY `uniq_sad_user_date` (`user_id`, `task_date`),
                KEY `idx_sad_user_pending` (`user_id`, `is_completed`, `task_date`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
        );
    }
}

if (!function_exists('rh_attention_pending_count')) {
    function rh_attention_pending_count(PDO $pdo, int $userId): int
    {
        try {
            $stmt = $pdo->prepare(
                "SELECT COUNT(*) FROM `special_attention_pages`
                 WHERE `user_id` = :u AND `status` != 'COMPLETED'"
            );
            $stmt->execute([':u' => $userId]);
            return (int) $stmt->fetchColumn();
        } catch (Throwable $t) {
            return 0;
        }
    }
}

if (!function_exists('rh_attention_locked_pages')) {
    /**
     * Page numbers currently locked inside Special Attention (not yet mastered).
     * While a page is in this list it must not be recited/audited again inside
     * Rabt or Muraja'ah, and it must not count against the day's required pages.
     *
     * @return int[]
     */
    function rh_attention_locked_pages(PDO $pdo, int $userId): array
    {
        try {
            $stmt = $pdo->prepare(
                "SELECT `page_number` FROM `special_attention_pages`
                 WHERE `user_id` = :u AND `status` != 'COMPLETED'"
            );
            $stmt->execute([':u' => $userId]);
            $pages = array_values(array_unique(array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN))));
            sort($pages);
            return $pages;
        } catch (Throwable $t) {
            return [];
        }
    }
}

if (!function_exists('rh_attention_locked_set')) {
    /**
     * @return array<int,bool> page number => true
     */
    function rh_attention_locked_set(PDO $pdo, int $userId): array
    {
        $set = [];
        foreach (rh_attention_locked_pages($pdo, $userId) as $page) {
            $set[(int) $page] = true;
        }
        return $set;
    }
}

if (!function_exists('rh_attention_range_pages')) {
    /**
     * Locked attention pages that fall inside an inclusive page range.
     *
     * @param array<int,bool> $lockedSet
     * @return int[]
     */
    function rh_attention_range_pages(array $lockedSet, int $start, int $end): array
    {
        $pages = [];
        for ($p = $start; $p <= $end; $p++) {
            if (!empty($lockedSet[$p])) {
                $pages[] = $p;
            }
        }
        return $pages;
    }
}

if (!function_exists('rh_attention_payload_is_complete')) {
    /**
     * Check whether a Special Attention progress payload satisfies graduation.
     * Supports the hybrid protocol (targeted repair + 5-run consolidation ladder +
     * boundary bridge check) as well as legacy completed payloads.
     *
     * @param mixed $prog
     */
    function rh_attention_payload_is_complete($prog): bool
    {
        if (!is_array($prog)) {
            return false;
        }

        if (array_key_exists('attn_reps', $prog)) {
            $reps = (int) ($prog['attn_reps'] ?? 0);
            $bridgeDone = !empty($prog['attn_bridge_done']);
            $flaggedDone = !empty($prog['complete'])
                || (($prog['substage'] ?? '') === 'complete')
                || !empty($prog['whole_page_completed']);
            if ($reps < 5 || !$bridgeDone || !$flaggedDone) {
                return false;
            }
            if (!empty($prog['verses']) && is_array($prog['verses'])) {
                foreach ($prog['verses'] as $v) {
                    if ((int) $v < 1) {
                        return false;
                    }
                }
            }
            return true;
        }

        return !empty($prog['whole_page_completed'])
            || !empty($prog['page_completed'])
            || !empty($prog['complete'])
            || (($prog['substage'] ?? '') === 'complete')
            || (function_exists('rh_hifz_is_complete') && rh_hifz_is_complete($prog));
    }
}

if (!function_exists('rh_attention_pages_completed_on_date')) {
    /**
     * Count distinct Special Attention pages marked COMPLETED during logical app day $appDate
     * (06:00 AM on $appDate up to 06:00 AM on the following day).
     */
    function rh_attention_pages_completed_on_date(PDO $pdo, int $userId, string $appDate): int
    {
        try {
            $stmt = $pdo->prepare(
                "SELECT `completed_at` FROM `special_attention_pages`
                 WHERE `user_id` = :u AND `status` = 'COMPLETED' AND `completed_at` IS NOT NULL"
            );
            $stmt->execute([':u' => $userId]);
            $count = 0;
            foreach ($stmt->fetchAll(PDO::FETCH_COLUMN) as $tsStr) {
                $ts = strtotime((string) $tsStr);
                if ($ts !== false && function_exists('rh_today') && rh_today($ts) === $appDate) {
                    $count++;
                }
            }
            return $count;
        } catch (Throwable $t) {
            return 0;
        }
    }
}

if (!function_exists('rh_attention_ensure_daily_row')) {
    function rh_attention_ensure_daily_row(PDO $pdo, int $userId, string $appDate, bool $onlyIfCompleted = false): ?array
    {
        try {
            $actualDone = rh_attention_pages_completed_on_date($pdo, $userId, $appDate);

            $stmt = $pdo->prepare(
                'SELECT * FROM `special_attention_daily`
                 WHERE `user_id` = :u AND `task_date` = :d
                 LIMIT 1'
            );
            $stmt->execute([':u' => $userId, ':d' => $appDate]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC);
            if ($row) {
                if ($actualDone > 0 && ((int) $row['is_completed'] === 0 || (int) $row['completed_count'] < $actualDone)) {
                    $newCount = max((int) $row['completed_count'], $actualDone);
                    $pdo->prepare(
                        'UPDATE `special_attention_daily`
                         SET `completed_count` = :c, `is_completed` = 1
                         WHERE `id` = :id'
                    )->execute([':c' => $newCount, ':id' => (int) $row['id']]);
                    $row['completed_count'] = $newCount;
                    $row['is_completed'] = 1;
                }
                return $row;
            }

            if ($onlyIfCompleted && $actualDone <= 0) {
                return null;
            }

            if ($actualDone <= 0 && rh_attention_pending_count($pdo, $userId) <= 0) {
                return null;
            }

            $ins = $pdo->prepare(
                'INSERT IGNORE INTO `special_attention_daily`
                    (`user_id`, `task_date`, `completed_count`, `is_completed`)
                 VALUES (:u, :d, :c, :done)'
            );
            $ins->execute([
                ':u'    => $userId,
                ':d'    => $appDate,
                ':c'    => $actualDone,
                ':done' => $actualDone > 0 ? 1 : 0,
            ]);

            $stmt->execute([':u' => $userId, ':d' => $appDate]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC);
            return $row ?: null;
        } catch (Throwable $t) {
            return null;
        }
    }
}

if (!function_exists('rh_attention_find_locked_date')) {
    function rh_attention_find_locked_date(PDO $pdo, int $userId, string $today): ?string
    {
        try {
            $stmt = $pdo->prepare(
                'SELECT `task_date` FROM `special_attention_daily`
                 WHERE `user_id` = :u AND `task_date` < :d AND `is_completed` = 0
                 ORDER BY `task_date` ASC, `id` ASC
                 LIMIT 1'
            );
            $stmt->execute([':u' => $userId, ':d' => $today]);
            $val = $stmt->fetchColumn();
            return ($val !== false && $val !== null) ? (string) $val : null;
        } catch (Throwable $t) {
            return null;
        }
    }
}

if (!function_exists('rh_attention_find_catchup_date')) {
    function rh_attention_find_catchup_date(PDO $pdo, int $userId, string $today): ?string
    {
        try {
            $stmt = $pdo->prepare(
                'SELECT `task_date` FROM `special_attention_daily`
                 WHERE `user_id` = :u AND `task_date` < :d AND `last_rollover_date` = :d2
                 ORDER BY `task_date` DESC, `id` DESC
                 LIMIT 1'
            );
            $stmt->execute([':u' => $userId, ':d' => $today, ':d2' => $today]);
            $val = $stmt->fetchColumn();
            return ($val !== false && $val !== null) ? (string) $val : null;
        } catch (Throwable $t) {
            return null;
        }
    }
}

if (!function_exists('rh_attention_is_satisfied_for_date')) {
    function rh_attention_is_satisfied_for_date(PDO $pdo, int $userId, string $appDate): bool
    {
        try {
            $stmt = $pdo->prepare(
                'SELECT `is_completed` FROM `special_attention_daily`
                 WHERE `user_id` = :u AND `task_date` = :d
                 LIMIT 1'
            );
            $stmt->execute([':u' => $userId, ':d' => $appDate]);
            $val = $stmt->fetchColumn();
            if ($val === false || $val === null) {
                return true;
            }
            return ((int) $val) === 1;
        } catch (Throwable $t) {
            return true;
        }
    }
}

if (!function_exists('rh_attention_mark_page_completed')) {
    function rh_attention_mark_page_completed(PDO $pdo, int $userId, string $today): string
    {
        // Complete the earliest pending locked day first; otherwise today's row.
        $stmt = $pdo->prepare(
            'SELECT `id`, `task_date` FROM `special_attention_daily`
             WHERE `user_id` = :u AND `task_date` <= :t AND `is_completed` = 0
             ORDER BY `task_date` ASC, `id` ASC
             LIMIT 1'
        );
        $stmt->execute([':u' => $userId, ':t' => $today]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        if ($row) {
            $targetDate = (string) $row['task_date'];
            $isRollover = $targetDate < $today;
            $sql = 'UPDATE `special_attention_daily`
                    SET `completed_count` = `completed_count` + 1,
                        `is_completed` = 1'
                . ($isRollover ? ', `last_rollover_date` = :roll' : '')
                . ' WHERE `id` = :id';
            $upd = $pdo->prepare($sql);
            $params = [':id' => (int) $row['id']];
            if ($isRollover) {
                $params[':roll'] = $today;
            }
            $upd->execute($params);
            return $targetDate;
        }

        // If today's row (or catch-up target) already exists & is_completed=1, increment optional extra pages
        $todayStmt = $pdo->prepare(
            'SELECT `id` FROM `special_attention_daily`
             WHERE `user_id` = :u AND `task_date` = :t
             LIMIT 1'
        );
        $todayStmt->execute([':u' => $userId, ':t' => $today]);
        $todayId = $todayStmt->fetchColumn();
        if ($todayId !== false && $todayId !== null) {
            $pdo->prepare(
                'UPDATE `special_attention_daily`
                 SET `completed_count` = `completed_count` + 1, `is_completed` = 1
                 WHERE `id` = :id'
            )->execute([':id' => (int) $todayId]);
            return $today;
        }

        $pdo->prepare(
            'INSERT INTO `special_attention_daily`
                (`user_id`, `task_date`, `completed_count`, `is_completed`)
             VALUES (:u, :t, 1, 1)'
        )->execute([':u' => $userId, ':t' => $today]);

        return $today;
    }
}

if (!function_exists('rh_attention_daily_summary')) {
    function rh_attention_daily_summary(PDO $pdo, int $userId, string $activeDate): array
    {
        $pendingCount = rh_attention_pending_count($pdo, $userId);
        $actualDone = rh_attention_pages_completed_on_date($pdo, $userId, $activeDate);
        $completedCount = $actualDone;
        $hasRow = false;
        $isCompleted = $actualDone > 0 || $pendingCount === 0;

        try {
            $stmt = $pdo->prepare(
                'SELECT `id`, `completed_count`, `is_completed` FROM `special_attention_daily`
                 WHERE `user_id` = :u AND `task_date` = :d
                 LIMIT 1'
            );
            $stmt->execute([':u' => $userId, ':d' => $activeDate]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC);
            if ($row) {
                $hasRow = true;
                $rowCount = (int) $row['completed_count'];
                $rowDone = ((int) $row['is_completed']) === 1;
                if ($actualDone > 0 && (!$rowDone || $rowCount < $actualDone)) {
                    $completedCount = max($rowCount, $actualDone);
                    $isCompleted = true;
                    $pdo->prepare(
                        'UPDATE `special_attention_daily`
                         SET `completed_count` = :c, `is_completed` = 1
                         WHERE `id` = :id'
                    )->execute([':c' => $completedCount, ':id' => (int) $row['id']]);
                } else {
                    $completedCount = max($rowCount, $actualDone);
                    $isCompleted = $rowDone || $actualDone > 0;
                }
            } elseif ($actualDone > 0 || $pendingCount > 0) {
                // Ensure today's daily row exists and reflects any completed page today
                $created = rh_attention_ensure_daily_row($pdo, $userId, $activeDate);
                if ($created) {
                    $hasRow = true;
                    $completedCount = max((int) $created['completed_count'], $actualDone);
                    $isCompleted = ((int) $created['is_completed']) === 1 || $actualDone > 0;
                }
            }
        } catch (Throwable $t) {}

        $isActive = $hasRow || $pendingCount > 0 || $completedCount > 0;
        return [
            'is_active'       => $isActive,
            'is_compulsory'   => true,
            'is_completed'    => $isCompleted,
            'completed_today' => $completedCount,
            'required_today'  => $isActive ? 1 : 0,
            'pending_count'   => $pendingCount,
            'task_date'       => $activeDate,
        ];
    }
}
