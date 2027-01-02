<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Daily Task Generation Engine
 * Generates / fetches today's active task list for a user.
 * Accepts GET or POST; user_id from session or request.
 */

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/_rollover.php';
require_once __DIR__ . '/_hifz.php';
require_once __DIR__ . '/_tafreet.php';
require_once __DIR__ . '/_attention.php';
require_once __DIR__ . '/../prayer/_prayer_helpers.php';
require_once __DIR__ . '/_ramadan.php';
require_once __DIR__ . '/../gharib/_catalog.php';
require_once __DIR__ . '/_strong.php';

const TASK_TITLES = [
    'HIFZ_JADID' => ['ar' => 'الحفظ الجديد',     'en' => 'New Memorization'],
    'TIKRAR_AMS' => ['ar' => 'تكرار حفظ الأمس',   'en' => "Yesterday's Repetition"],
    'RABT'       => ['ar' => 'الربط',            'en' => 'Rabt (Linking)'],
    'MURAJAAH'   => ['ar' => 'المراجعة',         'en' => "Muraja'ah (Review)"],
    'MISTAKES'   => ['ar' => 'المعالجة',         'en' => 'Remediation'],
];

function json_out(int $code, array $payload): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('Pragma: no-cache');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE);
    exit;
}

// Schema changes are handled once by config/migrate_v8.php (and setup.php).
// Keeping DDL out of the request path prevents metadata-lock storms and 502s.
// The SELECT helper tolerates a pre-v7 database and reports zero rollovers.

/**
 * Find an existing log row for today's task:
 * 1) today's own row, 2) earliest pending row (rollover), else null.
 */
function findExistingTask(PDO $pdo, int $userId, string $type, string $today): ?array
{
    $select = rh_task_log_select($pdo);
    $base = 'SELECT ' . $select . '
             FROM `daily_task_logs`
             WHERE `user_id` = :u AND `task_type` = :t';

    // Prioritize active (uncompleted) task for today, then latest task for today.
    $stmt = $pdo->prepare($base . ' AND `task_date` = :d ORDER BY `is_completed` ASC, `id` DESC LIMIT 1');
    $stmt->execute([':u' => $userId, ':t' => $type, ':d' => $today]);
    $row = $stmt->fetch();
    if ($row) {
        return rh_apply_rollover($pdo, $row, $today);
    }

    // Rollover rule: reuse the earliest uncompleted range instead of advancing.
    // rh_apply_rollover() records each calendar day it has stayed unfinished.
    $stmt = $pdo->prepare($base . ' AND `task_date` <= :d AND `is_completed` = 0 ORDER BY `task_date` ASC, `id` ASC LIMIT 1');
    $stmt->execute([':u' => $userId, ':t' => $type, ':d' => $today]);
    $row = $stmt->fetch();
    return $row ? rh_apply_rollover($pdo, $row, $today) : null;
}

/**
 * Next sequential muraja'ah chunk inside [rangeStart, rangeEnd].
 * If $shouldRestart is true, restarts at rangeStart.
 * Otherwise, advances from the latest completed chunk or $nextStartOverride.
 * After the cycle finishes, rolls accumulated extra pages into murajaah and resets rabt_extra_pages to 0.
 */
function nextMurajaahChunk(PDO $pdo, int $userId, int $rangeStart, int $rangeEnd, int $target, bool $shouldRestart = false, ?int $nextStartOverride = null): ?array
{
    if ($rangeEnd < $rangeStart) {
        return null;
    }

    if ($shouldRestart) {
        $next = $rangeStart;
    } elseif ($nextStartOverride !== null) {
        $next = $nextStartOverride;
        if ($next > $rangeEnd) {
            $next = $rangeStart;
        }
    } else {
        $stmt = $pdo->prepare(
            "SELECT `end_page` FROM `daily_task_logs`
             WHERE `user_id` = :u AND `task_type` = 'MURAJAAH' AND `is_completed` = 1
             ORDER BY `task_date` DESC, `id` DESC
             LIMIT 1"
        );
        $stmt->execute([':u' => $userId]);
        $lastEnd = $stmt->fetchColumn();

        if ($lastEnd === false || $lastEnd === null || (int) $lastEnd < $rangeStart) {
            $next = $rangeStart;
        } else {
            $next = (int) $lastEnd + 1;
            if ($next > $rangeEnd) {
                $next = $rangeStart; // cycle complete -> restart!
            }
        }
    }

    return [$next, min($next + $target - 1, $rangeEnd)];
}

function insertTask(PDO $pdo, int $userId, string $type, array $bounds, string $date, int $reps = 0): array
{
    $initialCompleted = [];
    $isCompleted = 0;
    if ($type === 'RABT' || $type === 'MURAJAAH') {
        $masteredToday = rh_attention_completed_pages_on_date($pdo, $userId, $date);
        foreach ($masteredToday as $mp) {
            if ($mp >= $bounds[0] && $mp <= $bounds[1]) {
                $initialCompleted[] = $mp;
            }
        }
        if (!empty($initialCompleted)) {
            $isCompleted = rh_attention_recompute_task_completion($pdo, $userId, $bounds[0], $bounds[1], $initialCompleted) ? 1 : 0;
        }
    }

    $compJson = !empty($initialCompleted) ? json_encode($initialCompleted) : null;
    $hasRollover = rh_task_has_rollover($pdo);
    $extraColumns = $hasRollover ? ', `rollover_count`, `last_rollover_date`' : '';
    $extraValues  = $hasRollover ? ', 0, :rollover_date' : '';

    $stmt = $pdo->prepare(
        'INSERT INTO `daily_task_logs`
            (`user_id`, `task_date`, `task_type`, `start_page`, `end_page`, `completed_pages`, `repetition_count`, `is_completed`' . $extraColumns . ')
         VALUES (:u, :d, :t, :s, :e, :cp, :r, :c' . $extraValues . ')'
    );
    $params = [
        ':u'  => $userId,
        ':d'  => $date,
        ':t'  => $type,
        ':s'  => $bounds[0],
        ':e'  => $bounds[1],
        ':cp' => $compJson,
        ':r'  => $reps,
        ':c'  => $isCompleted,
    ];
    if ($hasRollover) {
        $params[':rollover_date'] = $date;
    }
    $stmt->execute($params);

    return [
        'id'                 => (int) $pdo->lastInsertId(),
        'task_date'          => $date,
        'task_type'          => $type,
        'start_page'         => $bounds[0],
        'end_page'           => $bounds[1],
        'completed_pages'    => $compJson,
        'repetition_count'   => $reps,
        'hifz_progress'      => null,
        'is_completed'       => $isCompleted,
        'rollover_count'     => 0,
        'last_rollover_date' => $date,
    ];
}

function formatTask(array $row, string $today, ?PDO $pdo = null, int $userId = 0): array
{
    $type = (string) $row['task_type'];
    $start = isset($row['start_page']) ? (int) $row['start_page'] : null;
    $end = isset($row['end_page']) ? (int) $row['end_page'] : null;
    $isCompleted = (bool) $row['is_completed'];
    $repetitionCount = isset($row['repetition_count']) ? (int) $row['repetition_count'] : 0;
    $hifzProgress = null;
    if ($type === 'HIFZ_JADID' && $start !== null) {
        $decodedHifz = rh_hifz_decode(isset($row['hifz_progress']) ? (string) $row['hifz_progress'] : null);
        // Legacy completed pages (40x flow) are converted for read-only display.
        $hifzProgress = rh_hifz_sanitize($decodedHifz, $start, true);
    }

    $completedPages = [];
    if (!empty($row['completed_pages'])) {
        $decoded = json_decode((string) $row['completed_pages'], true);
        if (is_array($decoded)) {
            $completedPages = array_values(array_map('intval', $decoded));
        }
    } elseif ($isCompleted && $start !== null && $end !== null) {
        if ($start === $end) {
            $completedPages = [$start];
        } else {
            $completedPages = range($start, $end);
        }
    }

    $escalatedPages = [];
    if (!empty($row['escalated_pages'])) {
        $decEsc = json_decode((string) $row['escalated_pages'], true);
        if (is_array($decEsc)) {
            $escalatedPages = array_values(array_map('intval', $decEsc));
        }
    }

    $totalPages = ($start !== null && $end !== null && $end >= $start) ? ($end - $start + 1) : 0;
    $completedCount = count($completedPages);
    $rolloverCount = 0;
    $carriedOver = false;

    if ($type === 'TIKRAR_AMS') {
        $targetReps = 10;
        $currentReps = $isCompleted ? 10 : min(10, $repetitionCount);
        $percent = (int) round(($currentReps / $targetReps) * 100);
        return [
            'id'                  => isset($row['id']) ? (int) $row['id'] : null,
            'task_type'           => $type,
            'title_ar'            => TASK_TITLES[$type]['ar'] ?? 'تكرار حفظ الأمس',
            'title_en'            => TASK_TITLES[$type]['en'] ?? "Yesterday's Repetition",
            'start_page'          => $start,
            'end_page'            => $end,
            'task_date'           => (string) $row['task_date'],
            'is_completed'        => $isCompleted,
            'completed_pages'     => $isCompleted && $start !== null ? [$start] : [],
            'completed_count'     => $isCompleted ? 1 : 0,
            'total_pages'         => 1,
            'repetition_count'    => $currentReps,
            'target_repetitions'  => $targetReps,
            'progress_percent'    => min(100, $percent),
            'carried_over'        => $carriedOver,
            'rollover_count'      => $rolloverCount,
            'last_rollover_date'  => $row['last_rollover_date'] ?? null,
        ];
    }

    $percent = $totalPages > 0 ? (int) round(($completedCount / $totalPages) * 100) : ($isCompleted ? 100 : 0);

    return [
        'id'               => isset($row['id']) ? (int) $row['id'] : null,
        'task_type'        => $type,
        'title_ar'         => TASK_TITLES[$type]['ar'] ?? $type,
        'title_en'         => TASK_TITLES[$type]['en'] ?? $type,
        'start_page'       => $start,
        'end_page'         => $end,
        'task_date'        => (string) $row['task_date'],
        'is_completed'     => $isCompleted,
        'completed_pages'  => $completedPages,
        'escalated_pages'  => $escalatedPages,
        'completed_count'  => $completedCount,
        'total_pages'      => $totalPages,
        'progress_percent' => min(100, $percent),
        'carried_over'     => $carriedOver,
        'rollover_count'   => $rolloverCount,
        'last_rollover_date' => $row['last_rollover_date'] ?? null,
        'hifz_progress'     => $hifzProgress,
        'hifz_target_reps'  => RH_HIFZ_TARGET_REPS,
        'hifz_pair_target_reps' => RH_HIFZ_PAIR_REPS,
    ];
}

// ---------------------------------------------------------------------------
// Method & input
// ---------------------------------------------------------------------------

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if (!in_array($method, ['GET', 'POST'], true)) {
    json_out(400, ['success' => false, 'error' => 'Method not allowed. Use GET or POST.']);
}

$input = $_GET;
if ($method === 'POST') {
    $raw = file_get_contents('php://input');
    if (is_string($raw) && $raw !== '') {
        $json = json_decode($raw, true);
        if (!is_array($json)) {
            json_out(400, ['success' => false, 'error' => 'Invalid JSON payload.']);
        }
        $input = array_merge($input, $json);
    } elseif (!empty($_POST)) {
        $input = array_merge($input, $_POST);
    }
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

require_once __DIR__ . '/../../config/auth.php';

if (!function_exists('rh_today')) {
    function rh_today(?int $timestamp = null): string
    {
        $ts = $timestamp ?? time();
        $offset = (int) (defined('RH_DAY_CUTOFF_HOUR') ? RH_DAY_CUTOFF_HOUR : 6) * 3600;
        return date('Y-m-d', $ts - $offset);
    }
}

// Session is authoritative. A client-supplied user_id is accepted only from an
// administrator (so the admin panel can act on other accounts).
$authUser = rh_require_login($pdo);
$userId   = rh_resolve_user_id($pdo, $authUser, $input['user_id'] ?? null);

try {
    // -----------------------------------------------------------------------
    // Penalty (يوم تفريط) Audit & Account Deletion Check
    // -----------------------------------------------------------------------
    $today = rh_today();
    $tafreetAudit = rh_evaluate_tafreet($pdo, $userId, $today);
    if ($tafreetAudit['deleted']) {
        if (session_status() === PHP_SESSION_ACTIVE) {
            session_destroy();
        }
        json_out(403, [
            'success' => false,
            'code'    => 'ACCOUNT_DELETED_TAFREET',
            'error'   => 'تم حذف حسابك نهائياً لتجاوزك الحد المسموح به لأيام التفريط (٢٥ يوماً).',
        ]);
    }

    $isAbsenceDay = rh_is_absence_day($pdo, $userId, $today);
    $absenceInfo  = rh_get_user_absences($pdo, $userId);

    // -----------------------------------------------------------------------
    // Load profile
    // -----------------------------------------------------------------------

    rh_ramadan_ensure_schema($pdo);
    rh_ramadan_ensure_break_schema($pdo);

    $stmt = $pdo->prepare(
        'SELECT `id`, `name`, `user_type`, `current_hifz_page`, `daily_murajaah_target_pages`,
                COALESCE(`murajaah_days`, 6) AS `murajaah_days`,
                COALESCE(`rabt_extra_pages`, 0) AS `rabt_extra_pages`,
                COALESCE(`rabt_base_pages`, 10) AS `rabt_base_pages`,
                COALESCE(`ramadan_mode`, 0) AS `ramadan_mode`,
                `ramadan_mode_since`,
                COALESCE(`last_tikrar_page`, 0) AS `last_tikrar_page`,
                COALESCE(`tafreet_count`, 0) AS `tafreet_count`
         FROM `users` WHERE `id` = :id'
    );
    $stmt->execute([':id' => $userId]);
    $user = $stmt->fetch();
    if (!$user) {
        json_out(401, ['success' => false, 'error' => 'Authentication required.']);
    }

    $current          = (int) $user['current_hifz_page'];
    $lastTikrar       = (int) ($user['last_tikrar_page'] ?? 0);
    $utype            = (string) $user['user_type'];
    $murDays          = max(1, min(10, (int) ($user['murajaah_days'] ?? 6)));
    $rabtExtra        = max(0, (int) ($user['rabt_extra_pages'] ?? 0));
    $rabtBase         = max(0, min(10, (int) ($user['rabt_base_pages'] ?? 10)));
    $ramadanMode      = ((int) ($user['ramadan_mode'] ?? 0)) === 1;
    $ramadanModeSince = !empty($user['ramadan_mode_since']) ? (string) $user['ramadan_mode_since'] : null;
    $tafreetCnt       = (int) ($user['tafreet_count'] ?? 0);

    $rabtWindow  = min(20, $rabtBase + $rabtExtra);

    // -----------------------------------------------------------------------
    // Muraja'ah Cycle Analysis (Day N + 1 transition at cycle completion)
    // -----------------------------------------------------------------------
    $mStmt = $pdo->prepare(
        "SELECT `id`, `start_page`, `end_page`, `task_date`
         FROM `daily_task_logs`
         WHERE `user_id` = :u AND `task_type` = 'MURAJAAH' AND `is_completed` = 1
         ORDER BY `task_date` DESC, `id` DESC
         LIMIT 50"
    );
    $mStmt->execute([':u' => $userId]);
    $completedMurTasks = $mStmt->fetchAll();

    $tasksInRound = 0;
    $lastCompletedEnd = 0;
    $roundEarliestDate = null;
    if (!empty($completedMurTasks)) {
        $lastCompletedEnd = (int) $completedMurTasks[0]['end_page'];
        foreach ($completedMurTasks as $mt) {
            $tasksInRound++;
            $roundEarliestDate = (string) $mt['task_date'];
            if ((int) $mt['start_page'] === 1) {
                break;
            }
        }
    }

    // Pool end of the just-finished (or active) Muraja'ah cycle before any rollover
    $prevPoolEnd = 0;
    if ($utype === 'COMPLETE') {
        $prevPoolEnd = 604;
    } else {
        $prevPoolEnd = max(0, $lastTikrar - $rabtWindow);
    }

    // A cycle completes only when all $murDays rounds are done OR all pages
    // in the current Muraja'ah pool have been reviewed (never prematurely on $rabtExtra).
    $cycleCompleted = false;
    if ($tasksInRound >= $murDays) {
        $cycleCompleted = true;
    } elseif ($prevPoolEnd > 0 && $lastCompletedEnd >= $prevPoolEnd) {
        $cycleCompleted = true;
    }

    // Active mistakes -> Task 5 (المعالجة), dynamic only (never persisted)
    $stmt = $pdo->prepare("SELECT COUNT(*) FROM `mistakes` WHERE `user_id` = :id AND `status` = 'ACTIVE'");
    $stmt->execute([':id' => $userId]);
    $activeMistakes = (int) $stmt->fetchColumn();

    // -----------------------------------------------------------------------
    // Strict Day-Lock Check (must run BEFORE any cycle rollover mutation or task generation)
    // -----------------------------------------------------------------------

    rh_attention_ensure_schema($pdo);
    $pdo->beginTransaction();
    $tasks = [];

    $coreTypesInClause = $ramadanMode
        ? "('MURAJAAH')"
        : "('HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH')";

    $lockStmt = $pdo->prepare(
        "SELECT `task_date` FROM `daily_task_logs`
         WHERE `user_id` = :u
           AND `task_date` < :today
           AND `task_type` IN {$coreTypesInClause}
           AND `is_completed` = 0
         ORDER BY `task_date` ASC, `id` ASC
         LIMIT 1"
    );
    $lockStmt->execute([':u' => $userId, ':today' => $today]);
    $lockedCoreDate = $lockStmt->fetchColumn();
    $lockedAttnDate = rh_attention_find_locked_date($pdo, $userId, $today);

    $lockedDate = null;
    if ($lockedCoreDate !== false && $lockedCoreDate !== null) {
        $lockedDate = (string) $lockedCoreDate;
    }
    if ($lockedAttnDate !== null && ($lockedDate === null || $lockedAttnDate < $lockedDate)) {
        $lockedDate = $lockedAttnDate;
    }

    $dayLocked = false;
    $realToday = $today;
    $activeDate = $today;
    $lockedAttnDate = $lockedAttnDate ?? null;
    $catchUpAttnDate = null;

    if ($lockedDate !== null) {
        $dayLocked = true;
        $activeDate = $lockedDate;
    } else {
        // Also check: did the user complete an unfinished previous day's task TODAY?
        // If so, their catch-up was completed today, so they see that completed day
        // until the next 6:00 AM cutoff.
        $catchUpStmt = $pdo->prepare(
            "SELECT `task_date` FROM `daily_task_logs`
             WHERE `user_id` = :u
               AND `task_date` < :today
               AND `task_type` IN {$coreTypesInClause}
               AND `last_rollover_date` = :today2
             ORDER BY `task_date` DESC, `id` DESC
             LIMIT 1"
        );
        $catchUpStmt->execute([':u' => $userId, ':today' => $today, ':today2' => $today]);
        $catchUpCoreDate = $catchUpStmt->fetchColumn();
        $catchUpAttnDate = rh_attention_find_catchup_date($pdo, $userId, $today);

        $catchUpDate = null;
        if ($catchUpCoreDate !== false && $catchUpCoreDate !== null) {
            // Prefer the date that actually holds the user's daily_task_logs rows
            $catchUpDate = (string) $catchUpCoreDate;
        } elseif ($catchUpAttnDate !== null) {
            $catchUpDate = $catchUpAttnDate;
        }

        if ($catchUpDate !== null) {
            $hasHifzCol = rh_task_has_hifz_progress($pdo);
            $progressCols = '`is_completed`, `completed_pages`, COALESCE(`repetition_count`, 0) AS `repetition_count`'
                . ($hasHifzCol ? ', `hifz_progress`' : '');
            $todayRowsStmt = $pdo->prepare(
                "SELECT `id`, $progressCols FROM `daily_task_logs`
                 WHERE `user_id` = :u AND `task_date` = :today
                   AND `task_type` IN {$coreTypesInClause}"
            );
            $todayRowsStmt->execute([':u' => $userId, ':today' => $today]);
            $todayRows = $todayRowsStmt->fetchAll(PDO::FETCH_ASSOC);

            $anyStartedToday = false;
            foreach ($todayRows as $tr) {
                if ((int) $tr['is_completed'] === 1 || (int) $tr['repetition_count'] > 0) {
                    $anyStartedToday = true;
                    break;
                }
                if (!empty($tr['completed_pages']) && $tr['completed_pages'] !== '[]') {
                    $anyStartedToday = true;
                    break;
                }
                if ($hasHifzCol && !empty($tr['hifz_progress'])) {
                    $anyStartedToday = true;
                    break;
                }
            }

            if (!$anyStartedToday) {
                // Heal any untouched rows accidentally inserted on a catch-up day
                // (e.g. from pre-fix TIKRAR_AMS->RABT insert) so the user keeps their
                // catch-up completion view until the 6:00 AM cutoff.
                if (!empty($todayRows)) {
                    $delToday = $pdo->prepare(
                        "DELETE FROM `daily_task_logs`
                         WHERE `user_id` = :u AND `task_date` = :today
                           AND `task_type` IN ('HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH')
                           AND `is_completed` = 0"
                    );
                    $delToday->execute([':u' => $userId, ':today' => $today]);
                    try {
                        $pdo->prepare(
                            'DELETE FROM `special_attention_daily`
                             WHERE `user_id` = :u AND `task_date` = :today
                               AND `is_completed` = 0 AND `completed_count` = 0'
                        )->execute([':u' => $userId, ':today' => $today]);
                    } catch (Throwable $t) {}
                }
                $dayLocked = true;
                $activeDate = $catchUpDate;
            }
        }
    }

    $existingMurajaah = findExistingTask($pdo, $userId, 'MURAJAAH', $today);

    // -----------------------------------------------------------------------
    // Cycle Rollover (ONLY once at the start of a new unlocked day when MURAJAAH restarts)
    // Graduates accumulated extra pages (rabt_extra_pages) to Muraja'ah while keeping
    // the newest rabt_base_pages (10) in Rabt for all cycle lengths (1..10 days).
    // Only shrinks rabt_base_pages if new memorization was genuinely paused for the entire round.
    // -----------------------------------------------------------------------
    if (!$dayLocked && !$ramadanMode && $cycleCompleted && $existingMurajaah === null && ($utype === 'EXISTING' || $utype === 'NEW')) {
        if ($rabtExtra > 0) {
            try {
                $pdo->prepare("UPDATE `users` SET `rabt_extra_pages` = 0 WHERE `id` = :u")
                    ->execute([':u' => $userId]);
            } catch (Throwable $e) {}
            $rabtExtra = 0;
        } elseif ($rabtBase > 0 && $roundEarliestDate !== null) {
            // Confirm new memorization actually paused across this round before shrinking base Rabt
            $tikStmt = $pdo->prepare(
                "SELECT COUNT(*) FROM `daily_task_logs`
                 WHERE `user_id` = :u AND `task_type` = 'TIKRAR_AMS'
                   AND `is_completed` = 1 AND `task_date` >= :since"
            );
            $tikStmt->execute([':u' => $userId, ':since' => $roundEarliestDate]);
            $tikrarInRound = (int) $tikStmt->fetchColumn();
            if ($tikrarInRound === 0) {
                $newRabtBase = max(0, $rabtBase - $murDays);
                try {
                    $pdo->prepare("UPDATE `users` SET `rabt_base_pages` = :base WHERE `id` = :u")
                        ->execute([':base' => $newRabtBase, ':u' => $userId]);
                } catch (Throwable $e) {}
                $rabtBase = $newRabtBase;
            }
        }
        // Any Running Late Prayer pages still unprayed at the end of the Muraja'ah cycle trigger Tafreet
        $expiredLate = rh_prayer_expire_late_pages_on_cycle_end($pdo, $userId);
        if ($expiredLate > 0) {
            $tafreetCnt += 1;
        }
    }

    $rabtWindow = min(20, $rabtBase + $rabtExtra);

    // -----------------------------------------------------------------------
    // Fresh ranges per business rules (profile-derived, post-rollover)
    // -----------------------------------------------------------------------

    $fresh     = [];   // task_type => [start, end]

    if (!$ramadanMode && ($utype === 'EXISTING' || $utype === 'NEW')) {
        // When in planned absence, new memorization & yesterday's repetition are paused
        if (!$isAbsenceDay) {
            // Task 1 - Hifz Jadid: next page (always active unless finished)
            if ($current < 604) {
                $fresh['HIFZ_JADID'] = [$current + 1, $current + 1];
            }

            // Task 2 - Tikrar Ams (تكرار حفظ الأمس):
            $existingTikrar = findExistingTask($pdo, $userId, 'TIKRAR_AMS', $today);
            if ($existingTikrar !== null) {
                $fresh['TIKRAR_AMS'] = [(int) $existingTikrar['start_page'], (int) $existingTikrar['end_page']];
            } elseif ($lastTikrar < $current) {
                $nextTikrarPage = $lastTikrar + 1;
                // Check if $nextTikrarPage was memorized TODAY in HIFZ_JADID
                $hstmt = $pdo->prepare(
                    "SELECT COUNT(*) FROM `daily_task_logs`
                     WHERE `user_id` = :u AND `task_type` = 'HIFZ_JADID' AND `start_page` = :p AND `task_date` = :d AND `is_completed` = 1"
                );
                $hstmt->execute([':u' => $userId, ':p' => $nextTikrarPage, ':d' => $today]);
                $memorizedToday = ((int) $hstmt->fetchColumn()) > 0;

                if (!$memorizedToday) {
                    $fresh['TIKRAR_AMS'] = [$nextTikrarPage, $nextTikrarPage];
                }
            }
        }

        // Task 3 - Rabt:
        // Active as long as rabtWindow > 0 and lastTikrar >= 1 (capped at 20 pages)
        $rabtEnd = min($lastTikrar, 604);
        if ($rabtWindow > 0 && $rabtEnd >= 1) {
            $rabtStart = max(1, $rabtEnd - ($rabtWindow - 1));
            $fresh['RABT'] = [$rabtStart, $rabtEnd];
        }
    }

    // Task 4 - Muraja'ah range (chunks resolved against logs below)
    $murajaahTotalPages = 0;
    if ($utype === 'COMPLETE') {
        $fresh['MURAJAAH'] = [1, 604];
        $murajaahTotalPages = 604;
    } elseif ($utype === 'EXISTING' || $utype === 'NEW') {
        if (!$ramadanMode && $rabtWindow > 0 && isset($fresh['RABT'])) {
            $effectiveRabtStart = $fresh['RABT'][0];
            if ($effectiveRabtStart > 1) {
                $fresh['MURAJAAH'] = [1, $effectiveRabtStart - 1];
                $murajaahTotalPages = $effectiveRabtStart - 1;
            }
        } elseif ($lastTikrar >= 1) {
            // When Rabt has completely reduced to 0 (pause or Ramadan Mode), all memorized pages join Muraja'ah
            $fresh['MURAJAAH'] = [1, $lastTikrar];
            $murajaahTotalPages = $lastTikrar;
        }
    }

    // Calculate daily muraja'ah target based on user's target days
    if ($murajaahTotalPages > 0) {
        $calculatedTarget = (int) ceil($murajaahTotalPages / $murDays);
        $target = max(1, $calculatedTarget);
    } else {
        $target = max(1, (int) $user['daily_murajaah_target_pages']);
    }

    // Cycle day progression & projected completion date
    if (!$dayLocked && $existingMurajaah !== null && (int) $existingMurajaah['is_completed'] === 1) {
        $currentCycleDay = min($murDays, max(1, $tasksInRound));
    } elseif ($dayLocked) {
        $currentCycleDay = min($murDays, max(1, $tasksInRound));
    } else {
        $currentCycleDay = $cycleCompleted ? 1 : min($murDays, $tasksInRound + 1);
    }
    $daysRemaining   = max(0, $murDays - $currentCycleDay);
    $projectedEndDate = date('Y-m-d', strtotime('+' . $daysRemaining . ' days', strtotime($today)));

    if ($dayLocked) {
        // DAY LOCK ACTIVE:
        // Do NOT generate new tasks for today.
        // Return the tasks from the locked day so the user finishes them first.
        $coreDisplayDate = $activeDate;
        $stmt = $pdo->prepare(
            "SELECT " . rh_task_log_select($pdo) . "
             FROM `daily_task_logs`
             WHERE `user_id` = :u
               AND `task_date` = :d
               AND `task_type` IN {$coreTypesInClause}
             ORDER BY FIELD(`task_type`, 'HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH'), `id` ASC"
        );
        $stmt->execute([':u' => $userId, ':d' => $coreDisplayDate]);
        $lockedRows = $stmt->fetchAll();

        // If the lock/catch-up date came from special_attention_daily and has no core
        // daily_task_logs rows of its own, show the most recent core task_date <= $activeDate
        // so task cards never falsely display as "Inactive".
        if (empty($lockedRows)) {
            $fallbackDateStmt = $pdo->prepare(
                "SELECT `task_date` FROM `daily_task_logs`
                 WHERE `user_id` = :u
                   AND `task_date` <= :d
                   AND `task_type` IN {$coreTypesInClause}
                 ORDER BY `task_date` DESC, `id` DESC
                 LIMIT 1"
            );
            $fallbackDateStmt->execute([':u' => $userId, ':d' => $activeDate]);
            $fbDate = $fallbackDateStmt->fetchColumn();
            if ($fbDate !== false && $fbDate !== null) {
                $coreDisplayDate = (string) $fbDate;
                $stmt->execute([':u' => $userId, ':d' => $coreDisplayDate]);
                $lockedRows = $stmt->fetchAll();
            }
        }

        $latestByType = [];
        foreach ($lockedRows as $r) {
            $latestByType[$r['task_type']] = $r;
        }

        if (empty($latestByType)) {
            // Day lock was triggered by special_attention_daily while no core daily_task_logs
            // rows exist (e.g. after a plan change or reset). Attach the fallback tasks to
            // $coreDisplayDate ($activeDate) so completing them counts as catch-up for the
            // locked day and keeps the user on the catch-up view until tomorrow's 6:00 AM.
            foreach ($fresh as $type => $bounds) {
                $row = findExistingTask($pdo, $userId, $type, $coreDisplayDate);
                if ($row === null) {
                    if ($type === 'MURAJAAH') {
                        $nextStartOverride = ($lastCompletedEnd > 0 && !$cycleCompleted) ? ($lastCompletedEnd + 1) : null;
                        $chunk = nextMurajaahChunk($pdo, $userId, $bounds[0], $bounds[1], $target, $cycleCompleted, $nextStartOverride);
                        if ($chunk === null) {
                            continue;
                        }
                        $bounds = $chunk;
                    }
                    $row = insertTask($pdo, $userId, $type, $bounds, $coreDisplayDate);
                }
                $tasks[] = formatTask($row, $coreDisplayDate, $pdo, $userId);
            }
        } else {
            foreach ($latestByType as $r) {
                $tasks[] = formatTask($r, $coreDisplayDate, $pdo, $userId);
            }
        }

        // Only mirror realToday's Special Attention row when the user has already completed
        // an attention page today; never insert a fresh pending row on $realToday while locked.
        rh_attention_ensure_daily_row($pdo, $userId, $realToday, true);

        $today = $coreDisplayDate;
    } else {
        foreach ($fresh as $type => $bounds) {
            $row = findExistingTask($pdo, $userId, $type, $today);

            if ($row === null) {
                if ($type === 'MURAJAAH') {
                    $nextStartOverride = ($lastCompletedEnd > 0 && !$cycleCompleted) ? ($lastCompletedEnd + 1) : null;
                    $chunk = nextMurajaahChunk($pdo, $userId, $bounds[0], $bounds[1], $target, $cycleCompleted, $nextStartOverride);
                    if ($chunk === null) {
                        continue; // empty range -> task inactive
                    }
                    $bounds = $chunk;
                }
                $row = insertTask($pdo, $userId, $type, $bounds, $today);
            }

            $tasks[] = formatTask($row, $today, $pdo, $userId);
        }

        rh_attention_ensure_daily_row($pdo, $userId, $today);
    }

    $pdo->commit();

    // Mistake history badges for the Muraja'ah range (ACTIVE + ARCHIVED)
    foreach ($tasks as $i => $task) {
        if ($task['task_type'] !== 'MURAJAAH' || $task['start_page'] === null) {
            continue;
        }
        $stmt = $pdo->prepare(
            "SELECT `page_number`, COUNT(*) AS `cnt`
             FROM `mistakes`
             WHERE `user_id` = :u
               AND `status` IN ('ACTIVE', 'ARCHIVED')
               AND `page_number` BETWEEN :s AND :e
             GROUP BY `page_number`"
        );
        $stmt->execute([
            ':u' => $userId,
            ':s' => $task['start_page'],
            ':e' => $task['end_page'],
        ]);
        $badges = [];
        foreach ($stmt->fetchAll() as $badge) {
            $badges[(string) (int) $badge['page_number']] = (int) $badge['cnt'];
        }
        $tasks[$i]['has_previous_mistakes'] = count($badges) > 0;
        $tasks[$i]['mistake_badges']        = $badges;
        break;
    }

    // ---------------------------------------------------------------------
    // Special Attention lock reconciliation (Rabt / Muraja'ah)
    //
    // A page that is currently inside Special Attention is "hospitalised":
    // it stays visible in the Rabt/Muraja'ah list, but it cannot be recited
    // or audited there and it must NOT count against the day's required
    // pages (so leaving it in attention never causes Tafreet).
    // ---------------------------------------------------------------------
    $attentionLockedSet = rh_attention_locked_set($pdo, $userId);
    $lateLockedSetAll   = rh_prayer_late_locked_set($pdo, $userId, $activeDate);
    if (!empty($attentionLockedSet) || !empty($lateLockedSetAll)) {
        foreach ($tasks as $idx => $taskItem) {
            $type = (string) ($taskItem['task_type'] ?? '');
            if ($type !== 'RABT' && $type !== 'MURAJAAH') {
                continue;
            }
            $rangeStart = (int) ($taskItem['start_page'] ?? 0);
            $rangeEnd   = (int) ($taskItem['end_page'] ?? 0);
            if ($rangeStart < 1 || $rangeEnd < $rangeStart) {
                continue;
            }

            $lockedInRange = rh_attention_range_pages($attentionLockedSet, $rangeStart, $rangeEnd);
            $lateInRange   = rh_attention_range_pages($lateLockedSetAll, $rangeStart, $rangeEnd);
            if (empty($lockedInRange) && empty($lateInRange)) {
                continue;
            }

            $combinedExcluded = $attentionLockedSet + $lateLockedSetAll;
            $excludedInRange  = rh_attention_range_pages($combinedExcluded, $rangeStart, $rangeEnd);

            $completedList = array_map('intval', $taskItem['completed_pages'] ?? []);
            $effectiveDone = 0;
            foreach ($completedList as $cp) {
                if ($cp >= $rangeStart && $cp <= $rangeEnd && empty($combinedExcluded[$cp])) {
                    $effectiveDone++;
                }
            }

            $requiredPages = max(0, ($rangeEnd - $rangeStart + 1) - count($excludedInRange));
            $isNowDone = ($requiredPages <= 0 || $effectiveDone >= $requiredPages);

            if (!empty($taskItem['id']) && (int) ($taskItem['is_completed'] ?? 0) !== ($isNowDone ? 1 : 0)) {
                try {
                    $pdo->prepare('UPDATE `daily_task_logs` SET `is_completed` = :c WHERE `id` = :id')
                        ->execute([':c' => $isNowDone ? 1 : 0, ':id' => (int) $taskItem['id']]);
                } catch (Throwable $t) {}
            }

            $tasks[$idx]['attention_pages']   = $lockedInRange;
            $tasks[$idx]['late_prayer_pages'] = $lateInRange;
            $tasks[$idx]['total_pages']       = $requiredPages;
            $tasks[$idx]['completed_count']   = $effectiveDone;
            $tasks[$idx]['is_completed']      = $isNowDone;
            $tasks[$idx]['progress_percent']  = $requiredPages > 0
                ? min(100, (int) round(($effectiveDone / $requiredPages) * 100))
                : 100;
        }
    }

    // Ramadan Mode: attach persistent 6-break (45m) state to MURAJAAH task
    if ($ramadanMode) {
        foreach ($tasks as $idx => $taskItem) {
            if (($taskItem['task_type'] ?? '') !== 'MURAJAAH') {
                continue;
            }
            $breakRow = null;
            if (!empty($taskItem['id'])) {
                try {
                    $bStmt = $pdo->prepare('SELECT `task_date`, `ramadan_break_until`, `ramadan_breaks_used`, `ramadan_breaks_disabled_date` FROM `daily_task_logs` WHERE `id` = :id LIMIT 1');
                    $bStmt->execute([':id' => (int) $taskItem['id']]);
                    $breakRow = $bStmt->fetch(PDO::FETCH_ASSOC) ?: null;
                } catch (Throwable $t) {}
            }
            $tTotal = (int) ($taskItem['total_pages'] ?? 0);
            $tDone = (int) ($taskItem['completed_count'] ?? 0);
            $tasks[$idx]['ramadan_break'] = rh_ramadan_build_break_payload($breakRow, $tTotal, $tDone);
        }
    }

    // Task 4 - active mistakes only, response-only (not persisted)
    if ($activeMistakes > 0) {
        $tasks[] = [
            'id'             => null,
            'task_type'      => 'MISTAKES',
            'title_ar'       => TASK_TITLES['MISTAKES']['ar'],
            'title_en'       => TASK_TITLES['MISTAKES']['en'],
            'start_page'     => null,
            'end_page'       => null,
            'task_date'      => $today,
            'is_completed'   => false,
            'carried_over'   => false,
            'rollover_count' => 0,
            'last_rollover_date' => null,
            'active_mistakes' => $activeMistakes,
        ];
    }

    // Strong Hifz (Starred Pages) map for Rabt & Muraja'ah
    $strongPagesMap = rh_strong_get_range_map($pdo, $userId, $realToday);
    foreach ($tasks as $idx => $taskItem) {
        $tType = (string) ($taskItem['task_type'] ?? '');
        if ($tType !== 'RABT' && $tType !== 'MURAJAAH') {
            continue;
        }
        $rs = (int) ($taskItem['start_page'] ?? 0);
        $re = (int) ($taskItem['end_page'] ?? 0);
        $taskStrong = [];
        if ($rs >= 1 && $re >= $rs) {
            foreach ($strongPagesMap as $pKey => $sMeta) {
                $pNum = (int) $pKey;
                if ($pNum >= $rs && $pNum <= $re) {
                    $taskStrong[$pKey] = $sMeta;
                }
            }
        }
        $tasks[$idx]['strong_pages'] = !empty($taskStrong) ? $taskStrong : new stdClass();
    }

    // Special Attention daily compulsory summary (1+ page/day required when active).
    // If an earlier Special Attention day is still pending lock, inspect that locked date;
    // otherwise inspect real today's completion so day-lock from Rabt/Murajaah never masks
    // today's completed Special Attention page.
    $attnSummaryDate = $lockedAttnDate ?? ($catchUpAttnDate ?? $realToday);
    $specialAttentionDaily = rh_attention_daily_summary($pdo, $userId, $attnSummaryDate, $ramadanMode ? 2 : 1);
    $specialAttentionCount = (int) $specialAttentionDaily['pending_count'];

    $gharibDaily = [
        'active'          => false,
        'task_date'       => $realToday,
        'cycle_day'       => 1,
        'cycle_days'      => 30,
        'total_mastered'  => 0,
        'total_words'     => 0,
        'completed_count' => 0,
        'is_completed'    => true,
    ];
    try {
        $gFull = gh_daily_review_state($pdo, $userId, $realToday);
        $gharibDaily = [
            'active'          => (bool) $gFull['active'],
            'task_date'       => (string) $gFull['task_date'],
            'cycle_day'       => (int) $gFull['cycle_day'],
            'cycle_days'      => (int) $gFull['cycle_days'],
            'total_mastered'  => (int) $gFull['total_mastered'],
            'total_words'     => (int) $gFull['total_words'],
            'completed_count' => (int) $gFull['completed_count'],
            'is_completed'    => (bool) $gFull['is_completed'],
        ];
    } catch (Throwable $t) {
        error_log('[get_daily_tasks gharib_daily] ' . $t->getMessage());
    }

    json_out(200, [
        'success' => true,
        'date'    => $today,
        'ramadan_mode' => $ramadanMode,
        'ramadan_mode_since' => $ramadanModeSince,
        'locked_tasks' => $ramadanMode ? ['HIFZ_JADID', 'TIKRAR_AMS', 'RABT'] : [],
        'strong_pages' => !empty($strongPagesMap) ? $strongPagesMap : new stdClass(),
        'special_attention_count' => $specialAttentionCount,
        'special_attention_daily' => $specialAttentionDaily,
        'gharib_daily' => $gharibDaily,
        'cycle'   => [
            'current_day'        => $currentCycleDay,
            'total_days'         => $murDays,
            'projected_end_date' => $projectedEndDate,
        ],
        'tafreet' => [
            'count'                  => $tafreetAudit['tafreet_count'],
            'max'                    => 25,
            'warning_level'          => $tafreetAudit['warning_level'],
            'new_penalties'          => $tafreetAudit['new_penalties'],
            'clean_streak'           => (int) ($tafreetAudit['clean_streak'] ?? 0),
            'clean_streak_target'    => RH_CLEAN_STREAK_TARGET,
            'total_redeemed'         => (int) ($tafreetAudit['total_redeemed'] ?? 0),
            'just_redeemed'          => !empty($tafreetAudit['just_redeemed']),
            'redeemed_missed_date'   => $tafreetAudit['redeemed_missed_date'] ?? null,
        ],
        'absence' => [
            'is_absence_today' => $isAbsenceDay,
            'remaining_quota'  => $absenceInfo['remaining'],
            'total_planned'    => $absenceInfo['total'],
            'max'              => $absenceInfo['max'],
        ],
        'user'    => [
            'id'                          => (int) $user['id'],
            'name'                        => (string) ($authUser['name'] ?? $user['name'] ?? ''),
            'email'                       => (string) ($authUser['email'] ?? ''),
            'user_type'                   => $user['user_type'],
            'role'                        => (string) ($authUser['role'] ?? 'USER'),
            'status'                      => (string) ($authUser['status'] ?? 'ACTIVE'),
            'must_change_password'        => (int) ($authUser['must_change_password'] ?? 0) === 1,
            'current_hifz_page'           => $current,
            'last_tikrar_page'            => $lastTikrar,
            'daily_murajaah_target_pages' => $target,
            'murajaah_days'               => $murDays,
            'rabt_base_pages'             => $rabtBase,
            'rabt_extra_pages'            => $rabtExtra,
            'rabt_window_size'            => $rabtWindow,
            'murajaah_total_pages'        => $murajaahTotalPages,
            'ramadan_mode'                => $ramadanMode,
            'ramadan_mode_since'          => $ramadanModeSince,
            'tafreet_count'               => $tafreetAudit['tafreet_count'],
        ],
        'tasks'   => $tasks,
    ]);
} catch (PDOException $e) {
    if (isset($pdo) && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('[DailyTasks Failed] ' . $e->getMessage());
    json_out(500, ['success' => false, 'error' => 'Server error. Please try again.', 'exception' => $e->getMessage()]);
}
