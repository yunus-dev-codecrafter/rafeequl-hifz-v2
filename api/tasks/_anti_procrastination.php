<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Anti-Procrastination Machine (Timing & Slot Lock Engine)
 *
 * Rules:
 *   - Logical day starts at 06:00 AM.
 *   - Any task with a deadline locks 30 minutes after target (grace period).
 *   - Muraja'ah is divided into 5 prayer slots:
 *       * Fajr:          target 07:00 AM, locks at 07:30 AM
 *       * Zuhr (Dhuhr):  target 02:00 PM (14:00), locks at 02:30 PM (14:30)
 *       * Asr:           target 05:00 PM (17:00), locks at 05:30 PM (17:30)
 *       * Maghrib & Isha: target 10:00 PM (22:00), locks at 10:30 PM (22:30)
 *   - Rabt:
 *       * Complete Rabt: target 11:30 AM (11:30), locks at 12:00 PM (12:00)
 *   - Hifz Jadid & Tikrar Ams:
 *       * Free with no intraday limit; available until 06:00 AM next day.
 */

if (!defined('RH_APM_LOADED')) {
    define('RH_APM_LOADED', true);

    /**
     * Compute minutes elapsed since 06:00 AM of the current logical day.
     * Returns a number between 0 and 1439.
     */
    function rh_apm_minutes_since_6am(?string $clientTimeIso = null): int
    {
        if ($clientTimeIso !== null && trim($clientTimeIso) !== '') {
            try {
                $trimmed = trim($clientTimeIso);
                $dt = new DateTime($trimmed);
                // JS Date.toISOString() always emits UTC ('...Z'); convert UTC 'Z'
                // timestamps into the app timezone so 05:17Z becomes 06:17 local.
                if (strcasecmp(substr($trimmed, -1), 'Z') === 0) {
                    $dt->setTimezone(new DateTimeZone(date_default_timezone_get()));
                }
                $h = (int) $dt->format('G'); // 0 to 23
                $m = (int) $dt->format('i'); // 0 to 59
            } catch (Throwable $t) {
                $h = (int) date('G');
                $m = (int) date('i');
            }
        } else {
            $h = (int) date('G');
            $m = (int) date('i');
        }

        if ($h >= 6) {
            return ($h - 6) * 60 + $m;
        }
        return ($h + 18) * 60 + $m;
    }

    /**
     * Maps a Muraja'ah page to one of the 5 prayer slots:
     * 'fajr', 'dhuhr', 'asr', 'maghrib', 'isha'
     */
    function rh_apm_get_prayer_slot(int $startPage, int $endPage, int $page): string
    {
        if ($endPage < $startPage) {
            return 'fajr';
        }
        $totalPages = $endPage - $startPage + 1;
        $base = (int) floor($totalPages / 5);
        $remainder = $totalPages % 5;

        $cursor = $startPage;
        $slots = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];

        foreach ($slots as $index => $slotKey) {
            $size = $base + ($index < $remainder ? 1 : 0);
            $slotEnd = $size > 0 ? $cursor + $size - 1 : $cursor - 1;

            if ($page >= $cursor && $page <= $slotEnd) {
                return $slotKey;
            }
            $cursor += $size;
        }

        return 'isha';
    }

    /**
     * Check if a specific task or page is currently locked by the Anti-Procrastination Machine.
     * Returns null if allowed, or an array with details if locked.
     *
     * @return array{locked: true, code: string, message_ar: string, message_en: string, lock_time: string}|null
     */
    function rh_apm_check_lock(
        string $taskType,
        ?int $page = null,
        ?int $startPage = null,
        ?int $endPage = null,
        ?string $clientTimeIso = null
    ): ?array {
        $minutes = rh_apm_minutes_since_6am($clientTimeIso);

        // 1. Rabt complete task: target 11:30 AM (330m), lock 12:00 PM (360m)
        if ($taskType === 'RABT') {
            if ($minutes >= 360) {
                return [
                    'locked'     => true,
                    'code'       => 'RABT_LOCKED',
                    'lock_time'  => '12:00 PM',
                    'message_ar' => 'انتهت نافذة وقت مهمة الربط لليوم وأُغلقت في الساعة 12:00 م (مع فترة السماح) لمحاربة التسويف. نراك غداً عند 6:00 ص!',
                    'message_en' => 'The Rabt task window has expired and locked at 12:00 PM (including grace period) to eliminate procrastination. See you tomorrow at 6:00 AM!',
                ];
            }
            return null;
        }

        // 2. Muraja'ah prayer slots
        if ($taskType === 'MURAJAAH') {
            if ($page === null || $startPage === null || $endPage === null) {
                // If checking the whole task after 10:30 PM
                if ($minutes >= 990) {
                    return [
                        'locked'     => true,
                        'code'       => 'MURAJAAH_ALL_LOCKED',
                        'lock_time'  => '10:30 PM',
                        'message_ar' => 'انتهت جميع جلسات المراجعة لليوم وأُغلقت في 10:30 م لمحاربة التسويف.',
                        'message_en' => 'All Murajaah sessions for today expired and locked at 10:30 PM to eliminate procrastination.',
                    ];
                }
                return null;
            }

            $slot = rh_apm_get_prayer_slot($startPage, $endPage, $page);

            switch ($slot) {
                case 'fajr':
                    // Target 7:00 AM (60m), Lock 7:30 AM (90m)
                    if ($minutes >= 90) {
                        return [
                            'locked'     => true,
                            'code'       => 'FAJR_SESSION_LOCKED',
                            'lock_time'  => '7:30 AM',
                            'message_ar' => "انتهت نافذة جلسة الفجر (ص {$page}) وأُغلقت في الساعة 7:30 ص لمحاربة التسويف. يمكنك متابعة الجلسات التالية المفتوحة.",
                            'message_en' => "The Fajr session window (p. {$page}) locked at 7:30 AM to combat procrastination. You can continue with later open prayer sessions.",
                        ];
                    }
                    break;

                case 'dhuhr':
                    // Target 2:00 PM (480m), Lock 2:30 PM (510m)
                    if ($minutes >= 510) {
                        return [
                            'locked'     => true,
                            'code'       => 'DHUHR_SESSION_LOCKED',
                            'lock_time'  => '2:30 PM',
                            'message_ar' => "انتهت نافذة جلسة الظهر (ص {$page}) وأُغلقت في الساعة 2:30 م لمحاربة التسويف. يمكنك متابعة الجلسات التالية المفتوحة.",
                            'message_en' => "The Dhuhr session window (p. {$page}) locked at 2:30 PM to combat procrastination. You can continue with later open prayer sessions.",
                        ];
                    }
                    break;

                case 'asr':
                    // Target 5:00 PM (660m), Lock 5:30 PM (690m)
                    if ($minutes >= 690) {
                        return [
                            'locked'     => true,
                            'code'       => 'ASR_SESSION_LOCKED',
                            'lock_time'  => '5:30 PM',
                            'message_ar' => "انتهت نافذة جلسة العصر (ص {$page}) وأُغلقت في الساعة 5:30 م لمحاربة التسويف. يمكنك متابعة الجلسات التالية المفتوحة.",
                            'message_en' => "The Asr session window (p. {$page}) locked at 5:30 PM to combat procrastination. You can continue with later open prayer sessions.",
                        ];
                    }
                    break;

                case 'maghrib':
                case 'isha':
                    // Target 10:00 PM (960m), Lock 10:30 PM (990m)
                    if ($minutes >= 990) {
                        return [
                            'locked'     => true,
                            'code'       => 'EVENING_SESSION_LOCKED',
                            'lock_time'  => '10:30 PM',
                            'message_ar' => "انتهت نافذة جلسات المساء (المغرب والعشاء) وأُغلقت في 10:30 م لمحاربة التسويف. استعد لورد الغد عند 6:00 ص!",
                            'message_en' => "The evening prayer sessions (Maghrib & Isha) locked at 10:30 PM to combat procrastination. Prepare for tomorrow's tasks at 6:00 AM!",
                        ];
                    }
                    break;
            }
        }

        // HIFZ_JADID and TIKRAR_AMS have no intraday locks.
        return null;
    }
}
