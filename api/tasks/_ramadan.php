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
