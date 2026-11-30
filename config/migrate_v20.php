<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Migration v20
 *
 *   - Creates `special_attention_pages` table for tracking pages that require
 *     special re-memorization attention due to repeated mistakes (3 failed recordings)
 *     in Rabt or Muraja'ah.
 *   - Adds `escalated_pages` JSON column to `daily_task_logs` to record pages
 *     deferred to Special Attention during a daily task.
 *
 * Safe to run repeatedly (idempotent).
 *
 * CLI: php config/migrate_v20.php
 */

if (!isset($pdo) || !($pdo instanceof PDO)) {
    require_once __DIR__ . '/database.php';
}

if (!function_exists('rh_migrate_v20')) {
    /**
     * @return array<string,int>
     */
    function rh_migrate_v20(PDO $pdo, ?callable $log = null): array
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

        // 1. daily_task_logs.escalated_pages column
        try {
            $column = $pdo->query("SHOW COLUMNS FROM `daily_task_logs` LIKE 'escalated_pages'")->fetch();
            if (!is_array($column)) {
                $pdo->exec("ALTER TABLE `daily_task_logs` ADD COLUMN `escalated_pages` JSON NULL AFTER `completed_pages`");
                $stats['columns_added']++;
                $log('  + daily_task_logs.escalated_pages');
            }
        } catch (Throwable $t) {
            $log('  ! error adding daily_task_logs.escalated_pages: ' . $t->getMessage());
        }

        // 2. special_attention_pages table
        if (!$tableExists($pdo, 'special_attention_pages')) {
            try {
                $pdo->exec(
                    "CREATE TABLE IF NOT EXISTS `special_attention_pages` (
                        `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                        `user_id` INT NOT NULL,
                        `page_number` SMALLINT UNSIGNED NOT NULL,
                        `source_task` ENUM('RABT', 'MURAJAAH') NOT NULL DEFAULT 'MURAJAAH',
                        `status` ENUM('PENDING', 'IN_PROGRESS', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
                        `attempts_count` INT UNSIGNED NOT NULL DEFAULT 3,
                        `hifz_progress` LONGTEXT NULL,
                        `escalated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        `completed_at` TIMESTAMP NULL DEFAULT NULL,
                        KEY `idx_sap_user_status` (`user_id`, `status`),
                        KEY `idx_sap_user_page` (`user_id`, `page_number`),
                        CONSTRAINT `fk_sap_user`
                            FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
                            ON DELETE CASCADE ON UPDATE CASCADE
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
                );
                $stats['tables_created']++;
                $log('  + created table `special_attention_pages`');
            } catch (Throwable $t) {
                // If foreign key constraint failed, try without named constraint
                try {
                    $pdo->exec(
                        "CREATE TABLE IF NOT EXISTS `special_attention_pages` (
                            `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                            `user_id` INT NOT NULL,
                            `page_number` SMALLINT UNSIGNED NOT NULL,
                            `source_task` ENUM('RABT', 'MURAJAAH') NOT NULL DEFAULT 'MURAJAAH',
                            `status` ENUM('PENDING', 'IN_PROGRESS', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
                            `attempts_count` INT UNSIGNED NOT NULL DEFAULT 3,
                            `hifz_progress` LONGTEXT NULL,
                            `escalated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                            `completed_at` TIMESTAMP NULL DEFAULT NULL,
                            KEY `idx_sap_user_status` (`user_id`, `status`),
                            KEY `idx_sap_user_page` (`user_id`, `page_number`)
                        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
                    );
                    $stats['tables_created']++;
                    $log('  + created table `special_attention_pages` (unconstrained)');
                } catch (Throwable $t2) {
                    $log('  ! error creating `special_attention_pages`: ' . $t2->getMessage());
                }
            }
        }

        return $stats;
    }
}

// Direct CLI invocation
if (PHP_SAPI === 'cli' && isset($argv[0]) && realpath($argv[0]) === __FILE__) {
    echo "Running Rafeequl Hifz Migration v20...\n";
    $log = static function (string $msg): void {
        echo $msg . "\n";
    };
    $stats = rh_migrate_v20($pdo, $log);
    echo "Migration v20 finished:\n";
    echo "  - Tables created: {$stats['tables_created']}\n";
    echo "  - Columns added:  {$stats['columns_added']}\n";
}
