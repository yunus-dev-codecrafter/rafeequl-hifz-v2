<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Penalty (يوم تفريط) and Planned Absence Engine
 *
 * Rules:
 *   1. A missed day without an authorized planned absence counts as 1 يوم تفريط.
 *   2. Warnings are issued at 10, 20, and 24 missed days.
 *   3. At 25 missed days, the student's account is permanently deleted.
 *   4. A student can schedule up to 30 days of planned absence.
 *   5. During planned absence, Hifz Jadid & Tikrar Ams are paused, while Rabt & Muraja'ah continue.
 *   6. A clean streak of RH_CLEAN_STREAK_TARGET consecutive days redeems (erases) one strike.
 */

/**
 * Number of consecutive clean days required to redeem one يوم تفريط strike.
 * 7 = one full week of consistency. Single source of truth for the whole system.
 */
if (!defined('RH_CLEAN_STREAK_TARGET')) {
    define('RH_CLEAN_STREAK_TARGET', 7);
}

/**
 * Clamp a stored streak value into the valid 0..(TARGET-1) range.
 * Needed because the target may be lowered on an existing database (e.g. 10 -> 7),
 * where stored values above the new cap would otherwise cause an instant free redemption.
 */
if (!function_exists('rh_clamp_clean_streak')) {
    function rh_clamp_clean_streak(int $stored): int
    {
        return max(0, min($stored, RH_CLEAN_STREAK_TARGET - 1));
    }
}

if (!function_exists('rh_today')) {
    function rh_today(?int $timestamp = null): string
    {
        $ts = $timestamp ?? time();
        $offset = (int) (defined('RH_DAY_CUTOFF_HOUR') ? RH_DAY_CUTOFF_HOUR : 6) * 3600;
        return date('Y-m-d', $ts - $offset);
    }
}

if (!function_exists('rh_is_absence_day')) {
    function rh_is_absence_day(PDO $pdo, int $userId, string $date): bool
    {
        try {
            $stmt = $pdo->prepare('SELECT COUNT(*) FROM `user_absences` WHERE `user_id` = :u AND `absence_date` = :d');
            $stmt->execute([':u' => $userId, ':d' => $date]);
            return ((int) $stmt->fetchColumn()) > 0;
        } catch (Throwable $t) {
            return false;
        }
    }
}

if (!function_exists('rh_get_user_absences')) {
    /**
     * @return array{absences: array<string>, total: int, remaining: int, max: int}
     */
    function rh_get_user_absences(PDO $pdo, int $userId): array
    {
        $max = 30;
        $dates = [];
        try {
            $stmt = $pdo->prepare(
                'SELECT `absence_date`, `notes` FROM `user_absences`
                 WHERE `user_id` = :u
                 ORDER BY `absence_date` ASC'
            );
            $stmt->execute([':u' => $userId]);
            $rows = $stmt->fetchAll();
            foreach ($rows as $r) {
                $dates[] = (string) $r['absence_date'];
            }
        } catch (Throwable $t) {
            $dates = [];
        }

        $total = count($dates);
        return [
            'absences'  => $dates,
            'total'     => $total,
            'remaining' => max(0, $max - $total),
            'max'       => $max,
        ];
    }
}

if (!function_exists('rh_add_user_absence')) {
    /**
     * @return array{success: bool, error?: string}
     */
    function rh_add_user_absence(PDO $pdo, int $userId, string $date, ?string $notes = null): array
    {
        $today = function_exists('rh_today') ? rh_today() : date('Y-m-d');
        if ($date < $today) {
            return ['success' => false, 'error' => 'لا يمكن تسجيل غياب لتاريخ مضى.'];
        }

        $info = rh_get_user_absences($pdo, $userId);
        if ($info['remaining'] <= 0 && !in_array($date, $info['absences'], true)) {
            return ['success' => false, 'error' => 'لقد بلغت الحد الأقصى لأيام الغياب المسموح بها (٣٠ يوماً).'];
        }

        try {
            $stmt = $pdo->prepare(
                'INSERT IGNORE INTO `user_absences` (`user_id`, `absence_date`, `notes`)
                 VALUES (:u, :d, :n)'
            );
            $stmt->execute([
                ':u' => $userId,
                ':d' => $date,
                ':n' => $notes,
            ]);
            return ['success' => true];
        } catch (Throwable $t) {
            return ['success' => false, 'error' => 'تعذر حفظ يوم الغياب: ' . $t->getMessage()];
        }
    }
}

if (!function_exists('rh_remove_user_absence')) {
    function rh_remove_user_absence(PDO $pdo, int $userId, string $date): bool
    {
        try {
            $stmt = $pdo->prepare('DELETE FROM `user_absences` WHERE `user_id` = :u AND `absence_date` = :d');
            $stmt->execute([':u' => $userId, ':d' => $date]);
            return $stmt->rowCount() > 0;
        } catch (Throwable $t) {
            return false;
        }
    }
}

if (!function_exists('rh_tafreet_ensure_schema')) {
    function rh_tafreet_ensure_schema(PDO $pdo): void
    {
        static $ensured = false;
        if ($ensured) {
            return;
        }
        $ensured = true;

        try {
            require_once __DIR__ . '/../../config/migrate_v19.php';
            if (function_exists('rh_migrate_v19')) {
                rh_migrate_v19($pdo);
            }
        } catch (Throwable $t) {
            error_log('[Tafreet Schema Ensure Error] ' . $t->getMessage());
        }
    }
}

if (!function_exists('rh_process_tafreet_recovery')) {
    /**
     * Record a completed day towards the clean streak and redeem a Tafreet strike if eligible.
     *
     * Rules:
     *   - Every clean completed task day adds 1 to clean_streak_days.
     *   - When clean_streak_days reaches RH_CLEAN_STREAK_TARGET (7):
     *       * If user has any Tafreet strikes (tafreet_count > 0), the oldest strike is erased from tafreet_logs!
     *       * tafreet_count decreases by 1, and total_tafreet_redeemed increments by 1.
     *       * clean_streak_days drops by the target amount to begin the next redemption cycle.
     *   - Incurring a Tafreet strike immediately breaks the streak (resets to 0).
     *
     * @return array{
     *   clean_streak: int,
     *   clean_streak_target: int,
     *   total_redeemed: int,
     *   just_redeemed: bool,
     *   redeemed_missed_date: ?string,
     *   tafreet_count: int
     * }
     */
    function rh_process_tafreet_recovery(PDO $pdo, int $userId, string $completedDate): array
    {
        rh_tafreet_ensure_schema($pdo);

        $default = [
            'clean_streak'         => 0,
            'clean_streak_target'  => RH_CLEAN_STREAK_TARGET,
            'total_redeemed'       => 0,
            'just_redeemed'        => false,
            'redeemed_missed_date' => null,
            'tafreet_count'        => 0,
        ];

        try {
            $stmt = $pdo->prepare(
                'SELECT `tafreet_count`,
                        COALESCE(`clean_streak_days`, 0) AS `clean_streak_days`,
                        COALESCE(`total_tafreet_redeemed`, 0) AS `total_tafreet_redeemed`,
                        `last_streak_completed_date`
                 FROM `users` WHERE `id` = :u'
            );
            $stmt->execute([':u' => $userId]);
            $user = $stmt->fetch();
            if (!$user) {
                return $default;
            }

            $currentStreak = rh_clamp_clean_streak((int) $user['clean_streak_days']);
            $totalRedeemed = (int) $user['total_tafreet_redeemed'];
            $lastStreakDate = $user['last_streak_completed_date'] ? (string) $user['last_streak_completed_date'] : null;

            // Recalculate true active tafreet count from tafreet_logs
            $cntStmt = $pdo->prepare('SELECT COUNT(*) FROM `tafreet_logs` WHERE `user_id` = :u');
            $cntStmt->execute([':u' => $userId]);
            $currentTafreetCount = (int) $cntStmt->fetchColumn();

            // Prevent double-crediting the same day
            if ($lastStreakDate === $completedDate) {
                return [
                    'clean_streak'         => $currentStreak,
                    'clean_streak_target'  => RH_CLEAN_STREAK_TARGET,
                    'total_redeemed'       => $totalRedeemed,
                    'just_redeemed'        => false,
                    'redeemed_missed_date' => null,
                    'tafreet_count'        => $currentTafreetCount,
                ];
            }

            // Increment clean streak
            $newStreak = $currentStreak + 1;
            $justRedeemed = false;
            $redeemedDate = null;

            if ($newStreak >= RH_CLEAN_STREAK_TARGET) {
                // A full clean streak was achieved!
                if ($currentTafreetCount > 0) {
                    // Erase the oldest Tafreet strike
                    $oldestStmt = $pdo->prepare(
                        'SELECT `id`, `missed_date` FROM `tafreet_logs`
                         WHERE `user_id` = :u
                         ORDER BY `missed_date` ASC, `id` ASC LIMIT 1'
                    );
                    $oldestStmt->execute([':u' => $userId]);
                    $oldest = $oldestStmt->fetch();

                    if ($oldest) {
                        $strikeId = (int) $oldest['id'];
                        $redeemedDate = (string) $oldest['missed_date'];

                        // Delete strike from active log
                        $del = $pdo->prepare('DELETE FROM `tafreet_logs` WHERE `id` = :id AND `user_id` = :u');
                        $del->execute([':id' => $strikeId, ':u' => $userId]);

                        // Record in redemption history
                        try {
                            $insRed = $pdo->prepare(
                                'INSERT INTO `tafreet_redemptions` (`user_id`, `redeemed_missed_date`, `streak_achieved`)
                                 VALUES (:u, :d, :tgt)'
                            );
                            $insRed->execute([':u' => $userId, ':d' => $redeemedDate, ':tgt' => RH_CLEAN_STREAK_TARGET]);
                        } catch (Throwable $t) {}

                        $currentTafreetCount = max(0, $currentTafreetCount - 1);
                        $totalRedeemed++;
                        $justRedeemed = true;
                        $newStreak = max(0, $newStreak - RH_CLEAN_STREAK_TARGET);
                    }
                } else {
                    // User already has 0 strikes; reset for next cycle of excellence
                    $newStreak = 0;
                }
            }

            // Persist updated streak & counts
            $upd = $pdo->prepare(
                'UPDATE `users`
                 SET `clean_streak_days` = :cs,
                     `total_tafreet_redeemed` = :tr,
                     `last_streak_completed_date` = :ld,
                     `tafreet_count` = :tc
                 WHERE `id` = :u'
            );
            $upd->execute([
                ':cs' => $newStreak,
                ':tr' => $totalRedeemed,
                ':ld' => $completedDate,
                ':tc' => $currentTafreetCount,
                ':u'  => $userId,
            ]);

            return [
                'clean_streak'         => $newStreak,
                'clean_streak_target'  => RH_CLEAN_STREAK_TARGET,
                'total_redeemed'       => $totalRedeemed,
                'just_redeemed'        => $justRedeemed,
                'redeemed_missed_date' => $redeemedDate,
                'tafreet_count'        => $currentTafreetCount,
            ];
        } catch (Throwable $t) {
            error_log('[Tafreet Recovery Error] ' . $t->getMessage());
            return $default;
        }
    }
}

if (!function_exists('rh_evaluate_tafreet')) {
    /**
     * Audit past missed calendar days and apply penalties.
     *
     * @return array{
     *   deleted: bool,
     *   tafreet_count: int,
     *   warning_level: string,
     *   new_penalties: int,
     *   max: int,
     *   clean_streak: int,
     *   clean_streak_target: int,
     *   total_redeemed: int,
     *   just_redeemed: bool,
     *   redeemed_missed_date: ?string
     * }
     */
    function rh_evaluate_tafreet(PDO $pdo, int $userId, string $today): array
    {
        rh_tafreet_ensure_schema($pdo);
        require_once __DIR__ . '/_rollover.php';
        require_once __DIR__ . '/_attention.php';
        require_once __DIR__ . '/_ramadan.php';
        rh_attention_ensure_schema($pdo);
        rh_ramadan_ensure_schema($pdo);

        $defaultResult = [
            'deleted'              => false,
            'tafreet_count'        => 0,
            'warning_level'        => 'NONE',
            'new_penalties'        => 0,
            'max'                  => 25,
            'clean_streak'         => 0,
            'clean_streak_target'  => RH_CLEAN_STREAK_TARGET,
            'total_redeemed'       => 0,
            'just_redeemed'        => false,
            'redeemed_missed_date' => null,
        ];

        try {
            $stmt = $pdo->prepare(
                'SELECT `id`, `tafreet_count`, `last_tafreet_check_date`, `created_at`,
                        `user_type`,
                        COALESCE(`last_tikrar_page`, 0) AS `last_tikrar_page`,
                        COALESCE(`clean_streak_days`, 0) AS `clean_streak_days`,
                        COALESCE(`total_tafreet_redeemed`, 0) AS `total_tafreet_redeemed`,
                        `last_streak_completed_date`,
                        COALESCE(`ramadan_mode`, 0) AS `ramadan_mode`,
                        `ramadan_mode_since`
                 FROM `users` WHERE `id` = :u'
            );
            $stmt->execute([':u' => $userId]);
            $user = $stmt->fetch();
            if (!$user) {
                return $defaultResult;
            }

            $ramadanMode = ((int) ($user['ramadan_mode'] ?? 0)) === 1;
            $ramadanModeSince = !empty($user['ramadan_mode_since']) ? (string) $user['ramadan_mode_since'] : null;
            $hasMurajaahPool = ((string) ($user['user_type'] ?? '') === 'COMPLETE') || ((int) ($user['last_tikrar_page'] ?? 0) >= 1);

            $currentStreak = rh_clamp_clean_streak((int) $user['clean_streak_days']);
            $totalRedeemed = (int) $user['total_tafreet_redeemed'];
            $justRedeemed  = false;
            $redeemedDate  = null;

            $userCreatedAt = $user['created_at'] ? (string) $user['created_at'] : null;
            $userRegDate   = $userCreatedAt ? rh_today(strtotime($userCreatedAt)) : null;

            // Heal any previous false-positive strikes:
            // 1) Days where all core tasks were completed on time (e.g. auxiliary task confusion)
            // 2) Catch-up days where an earlier locked day was completed
            try {
                $hasRolloverHeal = function_exists('rh_task_has_rollover') && rh_task_has_rollover($pdo);
                $rollExprHeal = $hasRolloverHeal ? 'MAX(COALESCE(`last_rollover_date`, `task_date`))' : 'MAX(`task_date`)';
                $lateCondHeal = $hasRolloverHeal ? '(`is_completed` = 0 OR (`last_rollover_date` IS NOT NULL AND `last_rollover_date` > `task_date`))' : '`is_completed` = 0';

                $healCoreTypes = $ramadanMode
                    ? "('MURAJAAH')"
                    : "('HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH')";

                $failedDatesMap = [];
                $failStmt = $pdo->prepare(
                    "SELECT DISTINCT `task_date` FROM `daily_task_logs`
                     WHERE `user_id` = :u
                       AND `task_type` IN {$healCoreTypes}
                       AND $lateCondHeal"
                );
                $failStmt->execute([':u' => $userId]);
                foreach ($failStmt->fetchAll(PDO::FETCH_COLUMN) as $fd) {
                    $failedDatesMap[(string) $fd] = true;
                }

                $catchUpStmt = $pdo->prepare(
                    "SELECT `task_date`,
                            COUNT(*) AS `total_core`,
                            SUM(CASE WHEN `is_completed` = 1 THEN 1 ELSE 0 END) AS `completed_core`,
                            {$rollExprHeal} AS `latest_completion_date`
                     FROM `daily_task_logs`
                     WHERE `user_id` = :u
                       AND `task_type` IN {$healCoreTypes}
                     GROUP BY `task_date`
                     HAVING `total_core` > 0
                        AND `total_core` = `completed_core`"
                );
                $catchUpStmt->execute([':u' => $userId]);
                $completedGroups = $catchUpStmt->fetchAll();

                $datesToHeal = [];
                foreach ($completedGroups as $g) {
                    $origDate = (string) $g['task_date'];
                    if (!rh_attention_is_satisfied_for_date($pdo, $userId, $origDate)) {
                        continue;
                    }
                    $doneDate = (string) $g['latest_completion_date'];
                    if ($doneDate <= $origDate && empty($failedDatesMap[$origDate])) {
                        // Completed on time: origDate should have no strike
                        $datesToHeal[] = $origDate;
                    } elseif ($doneDate > $origDate && empty($failedDatesMap[$doneDate])) {
                        // Completed as a catch-up on $doneDate:
                        // $origDate keeps its strike (was legitimately missed),
                        // but $doneDate was the active catch-up day and must NOT have a strike
                        // unless $doneDate had incomplete/late core tasks of its own.
                        $datesToHeal[] = $doneDate;
                    }
                }

                if (!empty($datesToHeal)) {
                    $datesToHeal = array_values(array_unique($datesToHeal));
                    $inPlaceholders = implode(',', array_fill(0, count($datesToHeal), '?'));
                    $delHeal = $pdo->prepare(
                        "DELETE FROM `tafreet_logs` WHERE `user_id` = ? AND `missed_date` IN ($inPlaceholders)"
                    );
                    $delParams = array_merge([$userId], $datesToHeal);
                    $delHeal->execute($delParams);
                }
            } catch (Throwable $t) {
                error_log('[Tafreet Catchup Heal Error] ' . $t->getMessage());
            }

            // Also heal any false-positive strikes on planned absence days
            try {
                $healAbsence = $pdo->prepare(
                    "DELETE FROM `tafreet_logs`
                     WHERE `user_id` = :u
                       AND `missed_date` IN (
                           SELECT `absence_date` FROM `user_absences` WHERE `user_id` = :u2
                       )"
                );
                $healAbsence->execute([':u' => $userId, ':u2' => $userId]);
            } catch (Throwable $t) {}

            // Recalculate true current count from tafreet_logs
            $cntStmt = $pdo->prepare('SELECT COUNT(*) FROM `tafreet_logs` WHERE `user_id` = :u');
            $cntStmt->execute([':u' => $userId]);
            $currentCount = (int) $cntStmt->fetchColumn();

            $lastCheck = $user['last_tafreet_check_date'] ? (string) $user['last_tafreet_check_date'] : null;

            // First audit for this user: initialize baseline to yesterday so we don't retroactively penalize
            if ($lastCheck === null) {
                $yesterday = date('Y-m-d', strtotime('-1 day', strtotime($today)));
                $baseline = ($userRegDate && $userRegDate > $yesterday) ? $userRegDate : $yesterday;
                $stmt = $pdo->prepare('UPDATE `users` SET `last_tafreet_check_date` = :d, `tafreet_count` = :cnt WHERE `id` = :u');
                $stmt->execute([':d' => $baseline, ':cnt' => $currentCount, ':u' => $userId]);
                $lastCheck = $baseline;
            }

            $yesterday = date('Y-m-d', strtotime('-1 day', strtotime($today)));
            if ($lastCheck >= $yesterday) {
                // Keep tafreet_count in users table synchronized with actual count
                if ($currentCount !== (int) ($user['tafreet_count'] ?? 0)) {
                    $updSync = $pdo->prepare('UPDATE `users` SET `tafreet_count` = :cnt WHERE `id` = :u');
                    $updSync->execute([':cnt' => $currentCount, ':u' => $userId]);
                }

                // Already checked up to yesterday
                return [
                    'deleted'              => false,
                    'tafreet_count'        => $currentCount,
                    'warning_level'        => rh_get_warning_level($currentCount),
                    'new_penalties'        => 0,
                    'max'                  => 25,
                    'clean_streak'         => $currentStreak,
                    'clean_streak_target'  => RH_CLEAN_STREAK_TARGET,
                    'total_redeemed'       => $totalRedeemed,
                    'just_redeemed'        => false,
                    'redeemed_missed_date' => null,
                ];
            }

            // Iterate over all unchecked calendar days up to yesterday
            $newPenalties = 0;
            $cursorTime = strtotime('+1 day', strtotime($lastCheck));
            $endTime = strtotime($yesterday);

            // Cap iteration to max 60 days to prevent excessive loops if account was dormant
            $maxDaysCheck = 60;
            $daysIterated = 0;

            while ($cursorTime <= $endTime && $daysIterated < $maxDaysCheck) {
                $daysIterated++;
                $checkDate = date('Y-m-d', $cursorTime);

                // 0. Do not penalize days before user registration
                if ($userRegDate !== null && $checkDate < $userRegDate) {
                    $cursorTime = strtotime('+1 day', $cursorTime);
                    continue;
                }

                // 1. Check if user had a planned absence on this day
                if (rh_is_absence_day($pdo, $userId, $checkDate)) {
                    $cursorTime = strtotime('+1 day', $cursorTime);
                    continue; // Planned absence is exempt
                }

                // 2. Check task completion on this day
                // Core recitation tasks (HIFZ_JADID, TIKRAR_AMS, RABT, MURAJAAH)
                // plus active compulsory Special Attention daily requirement determine day completion.
                // A task completed AFTER its logical day ($last_rollover_date > $checkDate) counts as missed!
                $isRamadanDay = $ramadanMode && ($ramadanModeSince === null || $checkDate >= $ramadanModeSince);
                $coreTypesForDate = $isRamadanDay
                    ? "('MURAJAAH')"
                    : "('HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH')";

                $hasRolloverCol = function_exists('rh_task_has_rollover') && rh_task_has_rollover($pdo);
                $rollCol = $hasRolloverCol ? ', `last_rollover_date`' : ', NULL AS `last_rollover_date`';
                $tStmt = $pdo->prepare(
                    "SELECT `task_type`, `is_completed`, `completed_pages`, COALESCE(`repetition_count`, 0) AS `repetition_count`{$rollCol}
                     FROM `daily_task_logs`
                     WHERE `user_id` = :u AND `task_date` = :d
                       AND `task_type` IN {$coreTypesForDate}"
                );
                $tStmt->execute([':u' => $userId, ':d' => $checkDate]);
                $tasksOnDate = $tStmt->fetchAll();

                $attnRowOnDate = null;
                try {
                    $saDayStmt = $pdo->prepare(
                        'SELECT `is_completed`, `completed_count`, `last_rollover_date` FROM `special_attention_daily`
                         WHERE `user_id` = :u AND `task_date` = :d LIMIT 1'
                    );
                    $saDayStmt->execute([':u' => $userId, ':d' => $checkDate]);
                    $attnRowOnDate = $saDayStmt->fetch() ?: null;
                } catch (Throwable $t) {}

                $attnCompletedOnTime = true;
                if ($attnRowOnDate) {
                    $attnCompletedOnTime = ((int) $attnRowOnDate['is_completed'] === 1)
                        && (empty($attnRowOnDate['last_rollover_date']) || (string) $attnRowOnDate['last_rollover_date'] <= $checkDate);
                }

                $dayCompleted = false;
                $anyProgressOnDate = false;
                $allCompletedLateToday = false;
                if (!empty($tasksOnDate)) {
                    // Group by task_type: every active core task assigned on this date must be completed ON TIME
                    $byType = [];
                    $allDoneEver = true;
                    $maxRollover = $checkDate;
                    foreach ($tasksOnDate as $tRow) {
                        $type = (string) $tRow['task_type'];
                        $isRowDone = ((int) $tRow['is_completed'] === 1);
                        $rowRollover = !empty($tRow['last_rollover_date']) ? (string) $tRow['last_rollover_date'] : $checkDate;
                        if ($rowRollover > $maxRollover) {
                            $maxRollover = $rowRollover;
                        }
                        if (!$isRowDone) {
                            $allDoneEver = false;
                        }
                        $completedOnTime = $isRowDone && ($rowRollover <= $checkDate);
                        if (!isset($byType[$type])) {
                            $byType[$type] = $completedOnTime;
                        } else {
                            $byType[$type] = $byType[$type] && $completedOnTime;
                        }
                        if ($isRowDone || (int) $tRow['repetition_count'] > 0 || (!empty($tRow['completed_pages']) && $tRow['completed_pages'] !== '[]')) {
                            $anyProgressOnDate = true;
                        }
                    }
                    $allCompleted = true;
                    foreach ($byType as $done) {
                        if (!$done) {
                            $allCompleted = false;
                            break;
                        }
                    }
                    if ($allCompleted && $attnRowOnDate && !$attnCompletedOnTime) {
                        $allCompleted = false;
                    }
                    $dayCompleted = $allCompleted;

                    $attnDoneToday = !$attnRowOnDate || ((int) $attnRowOnDate['is_completed'] === 1 && (empty($attnRowOnDate['last_rollover_date']) || (string) $attnRowOnDate['last_rollover_date'] <= $today));
                    if (!$dayCompleted && $allDoneEver && $attnDoneToday && $maxRollover === $today) {
                        $allCompletedLateToday = true;
                    }
                } elseif ($attnRowOnDate) {
                    if ($isRamadanDay && $hasMurajaahPool) {
                        // In Ramadan Mode, both daily Muraja'ah and Attention are required when a Muraja'ah pool exists.
                        $dayCompleted = false;
                    } else {
                        $dayCompleted = $attnCompletedOnTime;
                    }
                    if ((int) $attnRowOnDate['completed_count'] > 0) {
                        $anyProgressOnDate = true;
                    }
                    if (!$dayCompleted && (int) $attnRowOnDate['is_completed'] === 1 && (string) ($attnRowOnDate['last_rollover_date'] ?? '') === $today) {
                        $allCompletedLateToday = true;
                    }
                }

                if (!$dayCompleted && empty($tasksOnDate) && (!$attnRowOnDate || $attnCompletedOnTime)) {
                    // Check if an earlier locked day's tasks were completed on this $checkDate
                    $rollExprCu = $hasRolloverCol ? 'MAX(COALESCE(`last_rollover_date`, `task_date`))' : 'MAX(`task_date`)';
                    $catchUpCheck = $pdo->prepare(
                        "SELECT `task_date`,
                                COUNT(*) AS `total_core`,
                                SUM(CASE WHEN `is_completed` = 1 THEN 1 ELSE 0 END) AS `completed_core`,
                                {$rollExprCu} AS `latest_completion_date`
                         FROM `daily_task_logs`
                         WHERE `user_id` = :u
                           AND `task_date` < :cd
                           AND `task_type` IN {$coreTypesForDate}
                         GROUP BY `task_date`
                         HAVING `total_core` > 0
                            AND `total_core` = `completed_core`
                            AND `latest_completion_date` = :cd2
                         LIMIT 1"
                    );
                    $catchUpCheck->execute([':u' => $userId, ':cd' => $checkDate, ':cd2' => $checkDate]);
                    $cuRow = $catchUpCheck->fetch();
                    if ($cuRow && rh_attention_is_satisfied_for_date($pdo, $userId, (string) $cuRow['task_date'])) {
                        // $checkDate was a successful catch-up day! The user completed their locked day on this date.
                        $dayCompleted = true;
                    } else {
                        // Also allow catch-up on $checkDate if special_attention_daily rolled over onto $checkDate
                        try {
                            $saCuStmt = $pdo->prepare(
                                'SELECT `task_date` FROM `special_attention_daily`
                                 WHERE `user_id` = :u AND `task_date` < :cd AND `is_completed` = 1 AND `last_rollover_date` = :cd2
                                 LIMIT 1'
                            );
                            $saCuStmt->execute([':u' => $userId, ':cd' => $checkDate, ':cd2' => $checkDate]);
                            if ($saCuStmt->fetchColumn() !== false) {
                                $dayCompleted = true;
                            }
                        } catch (Throwable $t) {}
                    }
                }

                if ($dayCompleted) {
                    // This past day was successfully completed without Tafreet: credit towards clean recovery streak!
                    $recov = rh_process_tafreet_recovery($pdo, $userId, $checkDate);
                    $currentStreak = $recov['clean_streak'];
                    $totalRedeemed = $recov['total_redeemed'];
                    if ($recov['just_redeemed']) {
                        $justRedeemed = true;
                        $redeemedDate = $recov['redeemed_missed_date'];
                        $currentCount = $recov['tafreet_count'];
                    }
                } else {
                    // Day was missed: break clean streak and record penalty.
                    // If an out-of-order late catch-up already completed $checkDate on $today
                    // before this audit ran, break the prior streak and keep only 1 for today's catch-up.
                    $lastStreakDateUser = !empty($user['last_streak_completed_date']) ? (string) $user['last_streak_completed_date'] : null;
                    if ($checkDate === $yesterday && $allCompletedLateToday && $lastStreakDateUser === $today) {
                        $currentStreak = 1;
                    } else {
                        $currentStreak = 0;
                    }
                    try {
                        $pdo->prepare('UPDATE `users` SET `clean_streak_days` = :cs WHERE `id` = :u')
                            ->execute([':cs' => $currentStreak, ':u' => $userId]);
                    } catch (Throwable $t) {}

                    $pendingLockCheck = $pdo->prepare(
                        "SELECT COUNT(*) FROM `daily_task_logs`
                         WHERE `user_id` = :u AND `task_date` < :cd
                           AND `task_type` IN {$coreTypesForDate}
                           AND `is_completed` = 0"
                    );
                    $pendingLockCheck->execute([':u' => $userId, ':cd' => $checkDate]);
                    $isLockedPending = ((int) $pendingLockCheck->fetchColumn()) > 0;

                    $reason = empty($tasksOnDate) && !$isLockedPending ? 'NO_ACTIVITY' : 'INCOMPLETE_TASKS';

                    $ins = $pdo->prepare(
                        'INSERT IGNORE INTO `tafreet_logs` (`user_id`, `missed_date`, `reason`)
                         VALUES (:u, :d, :r)'
                    );
                    $ins->execute([
                        ':u' => $userId,
                        ':d' => $checkDate,
                        ':r' => $reason,
                    ]);

                    if ($ins->rowCount() > 0) {
                        $newPenalties++;
                        $currentCount++;
                    }
                }

                $cursorTime = strtotime('+1 day', $cursorTime);
            }

            // Update user record
            $upd = $pdo->prepare(
                'UPDATE `users`
                 SET `tafreet_count` = :cnt, `last_tafreet_check_date` = :d
                 WHERE `id` = :u'
            );
            $upd->execute([
                ':cnt' => $currentCount,
                ':d'   => $yesterday,
                ':u'   => $userId,
            ]);

            // Check permanent deletion threshold (25 strikes)
            if ($currentCount >= 25) {
                // Permanently delete user account and all cascaded data
                $del = $pdo->prepare('DELETE FROM `users` WHERE `id` = :u');
                $del->execute([':u' => $userId]);

                return [
                    'deleted'       => true,
                    'tafreet_count' => $currentCount,
                    'warning_level' => 'DELETED',
                    'new_penalties' => $newPenalties,
                    'max'           => 25,
                ];
            }

            return [
                'deleted'              => false,
                'tafreet_count'        => $currentCount,
                'warning_level'        => rh_get_warning_level($currentCount),
                'new_penalties'        => $newPenalties,
                'max'                  => 25,
                'clean_streak'         => $currentStreak,
                'clean_streak_target'  => RH_CLEAN_STREAK_TARGET,
                'total_redeemed'       => $totalRedeemed,
                'just_redeemed'        => $justRedeemed,
                'redeemed_missed_date' => $redeemedDate,
            ];
        } catch (Throwable $t) {
            error_log('[Tafreet Audit Error] ' . $t->getMessage());
            return $defaultResult;
        }
    }
}

if (!function_exists('rh_get_warning_level')) {
    function rh_get_warning_level(int $count): string
    {
        if ($count >= 24) {
            return 'FINAL_24';
        }
        if ($count >= 20) {
            return 'URGENT_20';
        }
        if ($count >= 10) {
            return 'WARNING_10';
        }
        return 'NONE';
    }
}
