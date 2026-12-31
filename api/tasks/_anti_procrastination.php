<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Anti-Procrastination Machine (Timing & Slot Lock Engine)
 *
 * Rules:
 *   - Logical day starts at 06:00 AM.
 *   - Any task with a deadline locks 30 minutes after target (grace period).
 *   - Muraja'ah is divided into 3 prayer slots:
 *       * Fajr:          target 09:00 AM, locks at 09:30 AM
 *       * Zuhr (Dhuhr):  target 05:30 PM (17:30), locks at 06:00 PM (18:00)
 *       * Asr:           target 05:30 PM (17:30), locks at 06:00 PM (18:00)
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
     * Maps a Muraja'ah page to one of the 3 prayer slots:
     * 'fajr', 'dhuhr', 'asr'
     */
    function rh_apm_get_prayer_slot(int $startPage, int $endPage, int $page): string
    {
        if ($endPage < $startPage) {
            return 'fajr';
        }
        $totalPages = $endPage - $startPage + 1;
        $base = (int) floor($totalPages / 3);
        $remainder = $totalPages % 3;

        $cursor = $startPage;
        $slots = ['fajr', 'dhuhr', 'asr'];

        foreach ($slots as $index => $slotKey) {
            $size = $base + ($index < $remainder ? 1 : 0);
            $slotEnd = $size > 0 ? $cursor + $size - 1 : $cursor - 1;

            if ($page >= $cursor && $page <= $slotEnd) {
                return $slotKey;
            }
            $cursor += $size;
        }

        return 'asr';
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
        ?string $clientTimeIso = null,
        bool $ramadanMode = false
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

        // 2. Muraja'ah:
        //    - In Ramadan Mode: no Fajr/Dhuhr/Asr spread; hard lock at 4:00 PM (600m since 6:00 AM), no grace period.
        //    - Normal Mode: divided into Fajr (9:30 AM), Dhuhr & Asr (6:00 PM).
        if ($taskType === 'MURAJAAH') {
            if ($ramadanMode) {
                if ($minutes >= 600) {
                    return [
                        'locked'     => true,
                        'code'       => 'RAMADAN_MURAJAAH_LOCKED',
                        'lock_time'  => '4:00 PM',
                        'message_ar' => 'انتهى وقت المراجعة في وضع رمضان وأُغلقت في الساعة 4:00 م تماماً (بدون فترة سماح). نراك غداً عند 6:00 ص!',
                        'message_en' => 'Ramadan Mode Murajaah closed strictly at 4:00 PM (no grace period). See you tomorrow at 6:00 AM!',
                    ];
                }
                return null;
            }

            if ($page === null || $startPage === null || $endPage === null) {
                // Whole task locks at 6:00 PM (720m since 6:00 AM)
                if ($minutes >= 720) {
                    return [
                        'locked'     => true,
                        'code'       => 'MURAJAAH_ALL_LOCKED',
                        'lock_time'  => '6:00 PM',
                        'message_ar' => 'انتهت جميع جلسات المراجعة لليوم وأُغلقت في 6:00 م لمحاربة التسويف.',
                        'message_en' => 'All Murajaah sessions for today expired and locked at 6:00 PM to eliminate procrastination.',
                    ];
                }
                return null;
            }

            $slot = rh_apm_get_prayer_slot($startPage, $endPage, $page);

            switch ($slot) {
                case 'fajr':
                    // Target 9:00 AM (180m), Lock 9:30 AM (210m)
                    if ($minutes >= 210) {
                        return [
                            'locked'     => true,
                            'code'       => 'FAJR_SESSION_LOCKED',
                            'lock_time'  => '9:30 AM',
                            'message_ar' => "انتهت نافذة جلسة الفجر (ص {$page}) وأُغلقت في الساعة 9:30 ص لمحاربة التسويف. يمكنك متابعة الجلسات التالية المفتوحة.",
                            'message_en' => "The Fajr session window (p. {$page}) locked at 9:30 AM to combat procrastination. You can continue with later open prayer sessions.",
                        ];
                    }
                    break;

                case 'dhuhr':
                    // Target 5:30 PM (690m), Lock 6:00 PM (720m)
                    if ($minutes >= 720) {
                        return [
                            'locked'     => true,
                            'code'       => 'DHUHR_SESSION_LOCKED',
                            'lock_time'  => '6:00 PM',
                            'message_ar' => "انتهت نافذة جلسة الظهر (ص {$page}) وأُغلقت في الساعة 6:00 م لمحاربة التسويف. استعد لورد الغد عند 6:00 ص!",
                            'message_en' => "The Dhuhr session window (p. {$page}) locked at 6:00 PM to combat procrastination. Prepare for tomorrow's tasks at 6:00 AM!",
                        ];
                    }
                    break;

                case 'asr':
                    // Target 5:30 PM (690m), Lock 6:00 PM (720m)
                    if ($minutes >= 720) {
                        return [
                            'locked'     => true,
                            'code'       => 'ASR_SESSION_LOCKED',
                            'lock_time'  => '6:00 PM',
                            'message_ar' => "انتهت نافذة جلسة العصر (ص {$page}) وأُغلقت في الساعة 6:00 م لمحاربة التسويف. استعد لورد الغد عند 6:00 ص!",
                            'message_en' => "The Asr session window (p. {$page}) locked at 6:00 PM to combat procrastination. Prepare for tomorrow's tasks at 6:00 AM!",
                        ];
                    }
                    break;
            }
        }

        // HIFZ_JADID and TIKRAR_AMS have no intraday locks.
        return null;
    }
}
