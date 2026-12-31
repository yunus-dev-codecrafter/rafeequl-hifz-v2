<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Strong Hifz (Starred Pages) Helpers
 *
 * Rules:
 *   - Applies to RABT and MURAJAAH (including Ramadan Mode).
 *   - Passing a page on the first recording (recording_attempts === 1) increments
 *     `consecutive_passes`. At 3 consecutive passes, the page earns a star (`is_starred = 1`).
 *   - Re-recording (recording_attempts >= 2) resets `consecutive_passes` to 0
 *     (but does NOT remove an already-earned star).
 *   - Escalating a page to Special Attention resets `consecutive_passes` to 0 AND
 *     removes the star (`is_starred = 0`).
 *   - Starred pages do not require recording (user can still record optionally).
 *   - Staying away from the Qur'an for >= 30 days expires earned stars.
 *   - Preserved across account resets (`auth/reset.php`).
 */

if (!defined('RH_STRONG_TARGET_PASSES')) {
    define('RH_STRONG_TARGET_PASSES', 3);
}
if (!defined('RH_STRONG_INACTIVITY_DAYS')) {
    define('RH_STRONG_INACTIVITY_DAYS', 30);
}

if (!function_exists('rh_strong_ensure_schema')) {
    function rh_strong_ensure_schema(PDO $pdo): void
    {
        static $done = false;
        if ($done) {
            return;
        }
        $done = true;

        try {
            $exists = (bool) $pdo->query("SHOW TABLES LIKE 'strong_pages'")->fetchColumn();
            if (!$exists) {
                $pdo->exec(
                    "CREATE TABLE IF NOT EXISTS `strong_pages` (
                        `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                        `user_id` INT NOT NULL,
                        `page_number` SMALLINT UNSIGNED NOT NULL,
                        `consecutive_passes` TINYINT UNSIGNED NOT NULL DEFAULT 0,
                        `is_starred` TINYINT(1) NOT NULL DEFAULT 0,
                        `starred_at` DATETIME NULL DEFAULT NULL,
                        `last_passed_at` DATE NULL DEFAULT NULL,
                        `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                        UNIQUE KEY `uq_strong_user_page` (`user_id`, `page_number`),
                        KEY `idx_strong_user_starred` (`user_id`, `is_starred`)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
                );
            }
        } catch (Throwable $t) {
            // Non-fatal
        }
    }
}

if (!function_exists('rh_strong_get_range_map')) {
    /**
     * Load strong-page metadata for a user within [start, end] (or all if null).
     * Automatically expires stars if the user has been inactive >= 30 days.
     *
     * @return array<string, array{consecutive_passes:int, is_starred:bool}>
     */
    function rh_strong_get_range_map(PDO $pdo, int $userId, string $today, ?int $start = null, ?int $end = null): array
    {
        rh_strong_ensure_schema($pdo);
        $map = [];
        try {
            // Expire stars only if the user stayed away from the Qur'an for >= 30 days
            $lastActive = null;
            $actStmt = $pdo->prepare(
                "SELECT MAX(`task_date`) FROM `daily_task_logs`
                 WHERE `user_id` = :u AND `is_completed` = 1"
            );
            $actStmt->execute([':u' => $userId]);
            $lastActive = $actStmt->fetchColumn();
            if ($lastActive) {
                $daysAway = (int) floor((strtotime($today) - strtotime((string) $lastActive)) / 86400);
                if ($daysAway >= RH_STRONG_INACTIVITY_DAYS) {
                    $pdo->prepare(
                        'UPDATE `strong_pages`
                         SET `is_starred` = 0, `consecutive_passes` = 0, `starred_at` = NULL
                         WHERE `user_id` = :u AND (`is_starred` = 1 OR `consecutive_passes` > 0)'
                    )->execute([':u' => $userId]);
                }
            }

            if ($start !== null && $end !== null) {
                $stmt = $pdo->prepare(
                    'SELECT `page_number`, `consecutive_passes`, `is_starred`
                     FROM `strong_pages`
                     WHERE `user_id` = :u AND `page_number` BETWEEN :s AND :e
                       AND (`consecutive_passes` > 0 OR `is_starred` = 1)'
                );
                $stmt->execute([':u' => $userId, ':s' => $start, ':e' => $end]);
            } else {
                $stmt = $pdo->prepare(
                    'SELECT `page_number`, `consecutive_passes`, `is_starred`
                     FROM `strong_pages`
                     WHERE `user_id` = :u
                       AND (`consecutive_passes` > 0 OR `is_starred` = 1)'
                );
                $stmt->execute([':u' => $userId]);
            }

            foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $p = (string) (int) $row['page_number'];
                $map[$p] = [
                    'consecutive_passes' => (int) $row['consecutive_passes'],
                    'is_starred'         => ((int) $row['is_starred']) === 1,
                ];
            }
        } catch (Throwable $t) {
        }
        return $map;
    }
}

if (!function_exists('rh_strong_record_completion')) {
    /**
     * Record a page completion in RABT or MURAJAAH.
     *
     * @param int $recordingAttempts 1 = passed on 1st recording, >=2 = re-recorded, 0 = completed without recording
     * @return array{consecutive_passes:int, is_starred:bool, just_starred:bool}
     */
    function rh_strong_record_completion(PDO $pdo, int $userId, int $page, int $recordingAttempts, string $today): array
    {
        rh_strong_ensure_schema($pdo);
        $result = ['consecutive_passes' => 0, 'is_starred' => false, 'just_starred' => false];
        if ($page < 1 || $page > 604) {
            return $result;
        }

        try {
            $stmt = $pdo->prepare(
                'SELECT `id`, `consecutive_passes`, `is_starred`
                 FROM `strong_pages`
                 WHERE `user_id` = :u AND `page_number` = :p
                 LIMIT 1'
            );
            $stmt->execute([':u' => $userId, ':p' => $page]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC);

            $prevPasses = $row ? (int) $row['consecutive_passes'] : 0;
            $wasStarred = $row ? (((int) $row['is_starred']) === 1) : false;

            if ($recordingAttempts === 1) {
                $newPasses = min(RH_STRONG_TARGET_PASSES, $prevPasses + 1);
                $isStarred = $wasStarred || ($newPasses >= RH_STRONG_TARGET_PASSES);
                $justStarred = !$wasStarred && $isStarred;

                if ($row) {
                    $pdo->prepare(
                        'UPDATE `strong_pages`
                         SET `consecutive_passes` = :cp,
                             `is_starred` = :st,
                             `starred_at` = CASE WHEN :st2 = 1 AND `starred_at` IS NULL THEN NOW() ELSE `starred_at` END,
                             `last_passed_at` = :dt
                         WHERE `id` = :id'
                    )->execute([
                        ':cp'  => $newPasses,
                        ':st'  => $isStarred ? 1 : 0,
                        ':st2' => $isStarred ? 1 : 0,
                        ':dt'  => $today,
                        ':id'  => (int) $row['id'],
                    ]);
                } else {
                    $pdo->prepare(
                        'INSERT INTO `strong_pages`
                            (`user_id`, `page_number`, `consecutive_passes`, `is_starred`, `starred_at`, `last_passed_at`)
                         VALUES (:u, :p, :cp, :st, :sat, :dt)'
                    )->execute([
                        ':u'   => $userId,
                        ':p'   => $page,
                        ':cp'  => $newPasses,
                        ':st'  => $isStarred ? 1 : 0,
                        ':sat' => $isStarred ? date('Y-m-d H:i:s') : null,
                        ':dt'  => $today,
                    ]);
                }
                return [
                    'consecutive_passes' => $newPasses,
                    'is_starred'         => $isStarred,
                    'just_starred'       => $justStarred,
                ];
            }

            if ($recordingAttempts >= 2) {
                // Failed 1st recording: reset streak to 0, but keep an already-earned star.
                if ($row) {
                    $pdo->prepare(
                        'UPDATE `strong_pages` SET `consecutive_passes` = 0 WHERE `id` = :id'
                    )->execute([':id' => (int) $row['id']]);
                }
                return [
                    'consecutive_passes' => 0,
                    'is_starred'         => $wasStarred,
                    'just_starred'       => false,
                ];
            }

            // recordingAttempts === 0 (completed without recording, e.g. starred fast-pass)
            if ($row && $wasStarred) {
                $pdo->prepare('UPDATE `strong_pages` SET `last_passed_at` = :dt WHERE `id` = :id')
                    ->execute([':dt' => $today, ':id' => (int) $row['id']]);
            }
            return [
                'consecutive_passes' => $prevPasses,
                'is_starred'         => $wasStarred,
                'just_starred'       => false,
            ];
        } catch (Throwable $t) {
            return $result;
        }
    }
}

if (!function_exists('rh_strong_clear_page')) {
    /**
     * Remove star and reset streak when a page is escalated to Special Attention.
     */
    function rh_strong_clear_page(PDO $pdo, int $userId, int $page): void
    {
        rh_strong_ensure_schema($pdo);
        try {
            $pdo->prepare(
                'UPDATE `strong_pages`
                 SET `consecutive_passes` = 0, `is_starred` = 0, `starred_at` = NULL
                 WHERE `user_id` = :u AND `page_number` = :p'
            )->execute([':u' => $userId, ':p' => $page]);
        } catch (Throwable $t) {
        }
    }
}
