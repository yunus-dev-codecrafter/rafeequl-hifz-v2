<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Migration v19
 *
 *   - Adds Tafreet recovery streak tracking to `users` table:
 *       * `clean_streak_days`: INT NOT NULL DEFAULT 0
 *       * `total_tafreet_redeemed`: INT NOT NULL DEFAULT 0
 *       * `last_streak_completed_date`: DATE NULL
 *   - Creates `tafreet_redemptions` table to record history of redeemed/erased missed days
 *     when completing 10 consecutive clean task days.
 *
 * Safe to run repeatedly (idempotent).
 *
 * CLI: php config/migrate_v19.php
 */

if (!isset($pdo) || !($pdo instanceof PDO)) {
    require_once __DIR__ . '/database.php';
}

if (!function_exists('rh_migrate_v19')) {
    /**
     * @return array<string,int>
     */
    function rh_migrate_v19(PDO $pdo, ?callable $log = null): array
    {
        $log = $log ?: static function (string $message): void {};
        $stats = [
            'columns_added'  => 0,
            'tables_created' => 0,
        ];

        $tableExists = static function (PDO $pdo, string $table): bool {
            try {
                $stmt = $pdo->query('SHOW TABLES LIKE ' . $pdo->quote($table));
                return (bool) ($stmt && $stmt->fetchColumn());
            } catch (Throwable $t) {
                return false;
            }
        };

        // 1. users table columns
        $userCols = [
            'clean_streak_days' => "ALTER TABLE `users` ADD COLUMN `clean_streak_days` INT NOT NULL DEFAULT 0 AFTER `last_tafreet_check_date`",
            'total_tafreet_redeemed' => "ALTER TABLE `users` ADD COLUMN `total_tafreet_redeemed` INT NOT NULL DEFAULT 0 AFTER `clean_streak_days`",
            'last_streak_completed_date' => "ALTER TABLE `users` ADD COLUMN `last_streak_completed_date` DATE NULL AFTER `total_tafreet_redeemed`",
        ];

        foreach ($userCols as $col => $sql) {
            try {
                $column = $pdo->query("SHOW COLUMNS FROM `users` LIKE '{$col}'")->fetch();
                if (!is_array($column)) {
                    $pdo->exec($sql);
                    $stats['columns_added']++;
                    $log("  + users.{$col}");
                }
            } catch (Throwable $t) {
                $log("  ! error adding users.{$col}: " . $t->getMessage());
            }
        }

        // 2. tafreet_redemptions table
        if (!$tableExists($pdo, 'tafreet_redemptions')) {
            try {
                $pdo->exec(
                    "CREATE TABLE IF NOT EXISTS `tafreet_redemptions` (
                        `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                        `user_id` INT NOT NULL,
                        `redeemed_missed_date` DATE NOT NULL,
                        `streak_achieved` INT NOT NULL DEFAULT 10,
                        `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        KEY `idx_tr_user` (`user_id`),
                        CONSTRAINT `fk_tafreet_redemptions_user`
                            FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
                            ON DELETE CASCADE ON UPDATE CASCADE
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
                );
                $stats['tables_created']++;
                $log('  + created table `tafreet_redemptions`');
            } catch (Throwable $t) {
                // If foreign key constraint failed, try without named constraint
                try {
                    $pdo->exec(
                        "CREATE TABLE IF NOT EXISTS `tafreet_redemptions` (
                            `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                            `user_id` INT NOT NULL,
                            `redeemed_missed_date` DATE NOT NULL,
                            `streak_achieved` INT NOT NULL DEFAULT 10,
                            `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                            KEY `idx_tr_user` (`user_id`)
                        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
                    );
                    $stats['tables_created']++;
                    $log('  + created table `tafreet_redemptions` (unconstrained)');
                } catch (Throwable $t2) {
                    $log('  ! error creating `tafreet_redemptions`: ' . $t2->getMessage());
                }
            }
        } else {
            $log('  ~ table `tafreet_redemptions` already exists');
        }

        return $stats;
    }
}

if (php_sapi_name() === 'cli' && realpath($argv[0] ?? '') === __FILE__) {
    echo "Running migration v19...\n";
    $log = static function (string $msg): void {
        echo $msg . "\n";
    };
    try {
        $stats = rh_migrate_v19($pdo, $log);
        echo "Migration v19 finished: " . json_encode($stats) . "\n";
    } catch (Throwable $t) {
        fwrite(STDERR, "Migration v19 failed: " . $t->getMessage() . "\n");
        exit(1);
    }
}
