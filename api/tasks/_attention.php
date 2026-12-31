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
     * Ladder-only protocol: the page is mastered after 5 off-head consolidation
     * runs (targeted repair + boundary bridge stages were removed). Legacy
     * completed payloads are still accepted.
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
            $flaggedDone = !empty($prog['complete'])
                || (($prog['substage'] ?? '') === 'complete')
                || !empty($prog['whole_page_completed']);
            if ($reps < 5 || !$flaggedDone) {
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

if (!function_exists('rh_attention_completed_pages_on_date')) {
    /**
     * List distinct Special Attention page numbers marked COMPLETED during logical
     * app day $appDate (06:00 AM on $appDate up to 06:00 AM on the following day).
     *
     * @return int[]
     */
    function rh_attention_completed_pages_on_date(PDO $pdo, int $userId, string $appDate): array
    {
        try {
            $stmt = $pdo->prepare(
                "SELECT `page_number`, `completed_at` FROM `special_attention_pages`
                 WHERE `user_id` = :u AND `status` = 'COMPLETED' AND `completed_at` IS NOT NULL"
            );
            $stmt->execute([':u' => $userId]);
            $pages = [];
            foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $ts = strtotime((string) ($row['completed_at'] ?? ''));
                if ($ts !== false && function_exists('rh_today') && rh_today($ts) === $appDate) {
                    $pages[(int) $row['page_number']] = true;
                }
            }
            $list = array_keys($pages);
            sort($list);
            return $list;
        } catch (Throwable $t) {
            return [];
        }
    }
}

if (!function_exists('rh_attention_pages_completed_on_date')) {
    /**
     * Count distinct Special Attention pages marked COMPLETED during logical app day $appDate
     * (06:00 AM on $appDate up to 06:00 AM on the following day).
     */
    function rh_attention_pages_completed_on_date(PDO $pdo, int $userId, string $appDate): int
    {
        return count(rh_attention_completed_pages_on_date($pdo, $userId, $appDate));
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
    function rh_attention_mark_page_completed(PDO $pdo, int $userId, string $today, int $requiredPerDay = 1): string
    {
        $requiredPerDay = max(1, $requiredPerDay);
        $pendingAfter = rh_attention_pending_count($pdo, $userId);

        // Complete the earliest pending locked day first; otherwise today's row.
        $stmt = $pdo->prepare(
            'SELECT `id`, `task_date`, `completed_count` FROM `special_attention_daily`
             WHERE `user_id` = :u AND `task_date` <= :t AND `is_completed` = 0
             ORDER BY `task_date` ASC, `id` ASC
             LIMIT 1'
        );
        $stmt->execute([':u' => $userId, ':t' => $today]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        if ($row) {
            $targetDate = (string) $row['task_date'];
            $isRollover = $targetDate < $today;
            $newCount = ((int) $row['completed_count']) + 1;
            $doneNow = ($newCount >= $requiredPerDay || $pendingAfter === 0) ? 1 : 0;
            $sql = 'UPDATE `special_attention_daily`
                    SET `completed_count` = `completed_count` + 1,
                        `is_completed` = :done'
                . ($isRollover ? ', `last_rollover_date` = :roll' : '')
                . ' WHERE `id` = :id';
            $upd = $pdo->prepare($sql);
            $params = [':done' => $doneNow, ':id' => (int) $row['id']];
            if ($isRollover) {
                $params[':roll'] = $today;
            }
            $upd->execute($params);
            return $targetDate;
        }

        // If today's row (or catch-up target) already exists & is_completed=1, increment optional extra pages
        $todayStmt = $pdo->prepare(
            'SELECT `id`, `completed_count` FROM `special_attention_daily`
             WHERE `user_id` = :u AND `task_date` = :t
             LIMIT 1'
        );
        $todayStmt->execute([':u' => $userId, ':t' => $today]);
        $todayRow = $todayStmt->fetch(PDO::FETCH_ASSOC);
        if ($todayRow) {
            $newCount = ((int) $todayRow['completed_count']) + 1;
            $doneNow = ($newCount >= $requiredPerDay || $pendingAfter === 0) ? 1 : 0;
            $pdo->prepare(
                'UPDATE `special_attention_daily`
                 SET `completed_count` = `completed_count` + 1, `is_completed` = :done
                 WHERE `id` = :id'
            )->execute([':done' => $doneNow, ':id' => (int) $todayRow['id']]);
            return $today;
        }

        $doneNow = (1 >= $requiredPerDay || $pendingAfter === 0) ? 1 : 0;
        $pdo->prepare(
            'INSERT INTO `special_attention_daily`
                (`user_id`, `task_date`, `completed_count`, `is_completed`)
             VALUES (:u, :t, 1, :done)'
        )->execute([':u' => $userId, ':t' => $today, ':done' => $doneNow]);

        return $today;
    }
}

if (!function_exists('rh_attention_daily_summary')) {
    function rh_attention_daily_summary(PDO $pdo, int $userId, string $activeDate, int $requiredPerDay = 1): array
    {
        $requiredPerDay = max(1, $requiredPerDay);
        $pendingCount = rh_attention_pending_count($pdo, $userId);
        $actualDone = rh_attention_pages_completed_on_date($pdo, $userId, $activeDate);
        $completedCount = $actualDone;
        $hasRow = false;
        $isCompleted = ($actualDone >= $requiredPerDay) || $pendingCount === 0;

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
                $completedCount = max($rowCount, $actualDone);
                $shouldBeDone = ($completedCount >= $requiredPerDay) || ($pendingCount === 0);
                if ($shouldBeDone && !$rowDone) {
                    $isCompleted = true;
                    $pdo->prepare(
                        'UPDATE `special_attention_daily`
                         SET `completed_count` = :c, `is_completed` = 1
                         WHERE `id` = :id'
                    )->execute([':c' => $completedCount, ':id' => (int) $row['id']]);
                } elseif ($rowCount < $actualDone) {
                    $isCompleted = $shouldBeDone;
                    $pdo->prepare(
                        'UPDATE `special_attention_daily`
                         SET `completed_count` = :c, `is_completed` = :d
                         WHERE `id` = :id'
                    )->execute([':c' => $completedCount, ':d' => $shouldBeDone ? 1 : 0, ':id' => (int) $row['id']]);
                } else {
                    $isCompleted = $shouldBeDone;
                }
            } elseif ($actualDone > 0 || $pendingCount > 0) {
                // Ensure today's daily row exists and reflects any completed page today
                $created = rh_attention_ensure_daily_row($pdo, $userId, $activeDate);
                if ($created) {
                    $hasRow = true;
                    $completedCount = max((int) $created['completed_count'], $actualDone);
                    $isCompleted = ($completedCount >= $requiredPerDay) || ($pendingCount === 0);
                }
            }
        } catch (Throwable $t) {}

        $isActive = $hasRow || $pendingCount > 0 || $completedCount > 0;
        return [
            'is_active'       => $isActive,
            'is_compulsory'   => true,
            'is_completed'    => $isCompleted,
            'completed_today' => $completedCount,
            'required_today'  => $isActive ? $requiredPerDay : 0,
            'pending_count'   => $pendingCount,
            'task_date'       => $activeDate,
        ];
    }
}

if (!function_exists('rh_attention_recompute_task_completion')) {
    /**
     * Determine whether all required (non-attention) pages in [$start, $end] are present in $completedList.
     *
     * @param int[] $completedList
     * @param array<int,bool>|null $attentionLockedSet
     */
    function rh_attention_recompute_task_completion(
        PDO $pdo,
        int $userId,
        int $start,
        int $end,
        array $completedList,
        ?array $attentionLockedSet = null
    ): bool {
        if ($end < $start) {
            return true;
        }
        $lockedSet = $attentionLockedSet ?? rh_attention_locked_set($pdo, $userId);
        $attentionInRange = rh_attention_range_pages($lockedSet, $start, $end);
        $requiredPages = max(0, ($end - $start + 1) - count($attentionInRange));
        $effectiveDone = 0;
        foreach (array_unique(array_map('intval', $completedList)) as $cp) {
            if ($cp >= $start && $cp <= $end && empty($lockedSet[$cp])) {
                $effectiveDone++;
            }
        }
        return $requiredPages <= 0 || $effectiveDone >= $requiredPages;
    }
}

if (!function_exists('rh_attention_sync_page_to_daily_tasks')) {
    /**
     * Mark a newly mastered Special Attention page as completed in any active
     * RABT or MURAJAAH daily_task_logs rows whose range contains it, bypassing
     * Anti-Procrastination slot locks so returning pages never cause Tafreet.
     *
     * @return string[] Distinct task_date values of rows updated to is_completed = 1.
     */
    function rh_attention_sync_page_to_daily_tasks(PDO $pdo, int $userId, int $pageNumber, string $today): array
    {
        $completedDates = [];
        try {
            $hasRollover = function_exists('rh_task_has_rollover') && rh_task_has_rollover($pdo);
            $select = function_exists('rh_task_log_select')
                ? rh_task_log_select($pdo)
                : '`id`, `task_date`, `task_type`, `start_page`, `end_page`, `is_completed`, `completed_pages`';

            $dateCond = "((`is_completed` = 0 AND `task_date` <= :today) OR `task_date` = :today2"
                . ($hasRollover ? " OR `last_rollover_date` = :today3" : "")
                . ")";

            $sql = "SELECT {$select}
                    FROM `daily_task_logs`
                    WHERE `user_id` = :u
                      AND `task_type` IN ('RABT', 'MURAJAAH')
                      AND `start_page` <= :p
                      AND `end_page` >= :p2
                      AND {$dateCond}
                    ORDER BY `task_date` ASC, `id` ASC";

            $params = [
                ':u'      => $userId,
                ':p'      => $pageNumber,
                ':p2'     => $pageNumber,
                ':today'  => $today,
                ':today2' => $today,
            ];
            if ($hasRollover) {
                $params[':today3'] = $today;
            }

            $stmt = $pdo->prepare($sql);
            $stmt->execute($params);
            $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
            if (empty($rows)) {
                return [];
            }

            $attentionLockedSet = rh_attention_locked_set($pdo, $userId);

            foreach ($rows as $row) {
                $start = (int) ($row['start_page'] ?? 0);
                $end = (int) ($row['end_page'] ?? 0);
                if ($start < 1 || $end < $start) {
                    continue;
                }

                $wasCompleted = ((int) ($row['is_completed'] ?? 0)) === 1;
                $completedList = [];
                if (!empty($row['completed_pages'])) {
                    $dec = json_decode((string) $row['completed_pages'], true);
                    if (is_array($dec)) {
                        $completedList = array_map('intval', $dec);
                    }
                } elseif ($wasCompleted) {
                    $completedList = range($start, $end);
                }

                $alreadyInList = in_array($pageNumber, $completedList, true);
                if (!$alreadyInList) {
                    $completedList[] = $pageNumber;
                }
                $completedList = array_values(array_unique(array_map('intval', $completedList)));
                sort($completedList);

                $isNowDone = $wasCompleted
                    || rh_attention_recompute_task_completion($pdo, $userId, $start, $end, $completedList, $attentionLockedSet);

                $rowDate = (string) ($row['task_date'] ?? $today);
                $shouldSetRollover = $hasRollover && !$wasCompleted && $rowDate < $today;
                $rolloverSql = $shouldSetRollover ? ', `last_rollover_date` = :roll' : '';

                $upd = $pdo->prepare(
                    'UPDATE `daily_task_logs`
                     SET `completed_pages` = :cp, `is_completed` = :c' . $rolloverSql . '
                     WHERE `id` = :id'
                );
                $updParams = [
                    ':cp' => json_encode($completedList),
                    ':c'  => $isNowDone ? 1 : 0,
                    ':id' => (int) $row['id'],
                ];
                if ($shouldSetRollover) {
                    $updParams[':roll'] = $today;
                }
                $upd->execute($updParams);

                if ($isNowDone && !$wasCompleted) {
                    $completedDates[] = $rowDate;
                }
            }
        } catch (Throwable $t) {
            error_log('[rh_attention_sync_page_to_daily_tasks] ' . $t->getMessage());
        }

        return array_values(array_unique($completedDates));
    }
}
