<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Migration v22
 *
 *   - Creates `strong_pages` table to track pages that pass on the first
 *     recording for 3 consecutive cycles in Rabt or Muraja'ah.
 *
 * Safe to run repeatedly (idempotent).
 *
 * CLI: php config/migrate_v22.php
 */

if (!isset($pdo) || !($pdo instanceof PDO)) {
    require_once __DIR__ . '/database.php';
}

if (!function_exists('rh_migrate_v22')) {
    /**
     * @return array<string,int>
     */
    function rh_migrate_v22(PDO $pdo, ?callable $log = null): array
    {
        $log = $log ?: static function (string $message): void {};
        $stats = [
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

        if (!$tableExists($pdo, 'strong_pages')) {
            try {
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
                        KEY `idx_strong_user_starred` (`user_id`, `is_starred`),
                        CONSTRAINT `fk_strong_pages_user`
                            FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
                            ON DELETE CASCADE ON UPDATE CASCADE
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
                );
                $stats['tables_created']++;
                $log('  + created table `strong_pages`');
            } catch (Throwable $t) {
                try {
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
                    $stats['tables_created']++;
                    $log('  + created table `strong_pages` (unconstrained)');
                } catch (Throwable $t2) {
                    $log('  ! error creating `strong_pages`: ' . $t2->getMessage());
                }
            }
        }

        return $stats;
    }
}

if (PHP_SAPI === 'cli' && isset($_SERVER['SCRIPT_FILENAME']) && realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    echo "Running Rafeequl Hifz migration v22...\n";
    $stats = rh_migrate_v22($pdo, static function (string $line): void {
        echo $line . "\n";
    });
    echo "Done. Tables created: {$stats['tables_created']}.\n";
}
