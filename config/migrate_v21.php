<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Migration v21
 *
 *   - Adds `ramadan_mode` (TINYINT(1) NOT NULL DEFAULT 0) and
 *     `ramadan_mode_since` (DATE NULL) to `users`.
 *
 * Safe to run repeatedly (idempotent).
 *
 * CLI: php config/migrate_v21.php
 */

if (!isset($pdo) || !($pdo instanceof PDO)) {
    require_once __DIR__ . '/database.php';
}

if (!function_exists('rh_migrate_v21')) {
    /**
     * @return array<string,int>
     */
    function rh_migrate_v21(PDO $pdo, ?callable $log = null): array
    {
        $log = $log ?: static function (string $message): void {};
        $stats = [
            'columns_added' => 0,
        ];

        try {
            $col1 = $pdo->query("SHOW COLUMNS FROM `users` LIKE 'ramadan_mode'")->fetch();
            if (!is_array($col1)) {
                $pdo->exec("ALTER TABLE `users` ADD COLUMN `ramadan_mode` TINYINT(1) NOT NULL DEFAULT 0 AFTER `rabt_base_pages`");
                $stats['columns_added']++;
                $log('  + users.ramadan_mode');
            }
        } catch (Throwable $t) {
            $log('  ! error adding users.ramadan_mode: ' . $t->getMessage());
        }

        try {
            $col2 = $pdo->query("SHOW COLUMNS FROM `users` LIKE 'ramadan_mode_since'")->fetch();
            if (!is_array($col2)) {
                $pdo->exec("ALTER TABLE `users` ADD COLUMN `ramadan_mode_since` DATE NULL DEFAULT NULL AFTER `ramadan_mode`");
                $stats['columns_added']++;
                $log('  + users.ramadan_mode_since');
            }
        } catch (Throwable $t) {
            $log('  ! error adding users.ramadan_mode_since: ' . $t->getMessage());
        }

        return $stats;
    }
}

if (PHP_SAPI === 'cli' && isset($_SERVER['SCRIPT_FILENAME']) && realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    echo "Running Rafeequl Hifz migration v21...\n";
    $stats = rh_migrate_v21($pdo, static function (string $line): void {
        echo $line . "\n";
    });
    echo "Done. Columns added: {$stats['columns_added']}.\n";
}
