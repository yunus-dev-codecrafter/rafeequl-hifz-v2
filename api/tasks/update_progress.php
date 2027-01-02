<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Task Progress Update
 * POST JSON: user_id, task_type, completed_page
 *
 * HIFZ_JADID completion increments users.current_hifz_page and
 * auto-updates the Rabt window row. All log writes run in one transaction.
 */

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/_rollover.php';
require_once __DIR__ . '/_hifz.php';
require_once __DIR__ . '/_anti_procrastination.php';
require_once __DIR__ . '/_tafreet.php';
require_once __DIR__ . '/_attention.php';
require_once __DIR__ . '/../prayer/_prayer_helpers.php';
require_once __DIR__ . '/_ramadan.php';
require_once __DIR__ . '/_strong.php';

function json_out(int $code, array $payload): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE);
    exit;
}

// Schema changes are handled by config/migrate_v8.php (and setup.php).
// No DDL runs in this request path.

/** Earliest pending (rollover) row first, else today's row for a task type. */
function findLogRow(PDO $pdo, int $userId, string $type, string $today): ?array
{
    $select = rh_task_log_select($pdo);
    $base = 'SELECT ' . $select . '
             FROM `daily_task_logs`
             WHERE `user_id` = :u AND `task_type` = :t';

    // Strict day-lock: always finish an earlier uncompleted day's task before today's.
    $stmt = $pdo->prepare($base . ' AND `task_date` < :d AND `is_completed` = 0 ORDER BY `task_date` ASC, `id` ASC LIMIT 1');
    $stmt->execute([':u' => $userId, ':t' => $type, ':d' => $today]);
    $row = $stmt->fetch();
    if ($row) {
        return rh_apply_rollover($pdo, $row, $today);
    }

    $stmt = $pdo->prepare($base . ' AND `task_date` = :d ORDER BY `id` ASC LIMIT 1');
    $stmt->execute([':u' => $userId, ':t' => $type, ':d' => $today]);
    $row = $stmt->fetch();
    return $row ? rh_apply_rollover($pdo, $row, $today) : null;
}

function insertLogRow(PDO $pdo, int $userId, string $type, int $start, int $end, string $date, bool $completed, array $completedPages = [], int $reps = 0): array
{
    $json = !empty($completedPages) ? json_encode(array_values(array_unique(array_map('intval', $completedPages)))) : null;
    $hasRollover = rh_task_has_rollover($pdo);
    $extraColumns = $hasRollover ? ', `rollover_count`, `last_rollover_date`' : '';
    $extraValues  = $hasRollover ? ', 0, :rollover_date' : '';

    $stmt = $pdo->prepare(
        'INSERT INTO `daily_task_logs`
            (`user_id`, `task_date`, `task_type`, `start_page`, `end_page`, `completed_pages`, `repetition_count`, `is_completed`' . $extraColumns . ')
         VALUES (:u, :d, :t, :s, :e, :p, :r, :c' . $extraValues . ')'
    );
    $params = [
        ':u' => $userId,
        ':d' => $date,
        ':t' => $type,
        ':s' => $start,
        ':e' => $end,
        ':p' => $json,
        ':r' => $reps,
        ':c' => $completed ? 1 : 0,
    ];
    if ($hasRollover) {
        $params[':rollover_date'] = $date;
    }
    $stmt->execute($params);

    return [
        'id'                 => (int) $pdo->lastInsertId(),
        'task_date'          => $date,
        'task_type'          => $type,
        'start_page'         => $start,
        'end_page'           => $end,
        'completed_pages'    => $json,
        'repetition_count'   => $reps,
        'hifz_progress'      => null,
        'is_completed'       => $completed ? 1 : 0,
        'rollover_count'     => 0,
        'last_rollover_date' => $date,
    ];
}

function formatLogRow(array $row): array
{
    $start = (int) $row['start_page'];
    $end = (int) $row['end_page'];
    $isDone = (bool) $row['is_completed'];
    $type = (string) $row['task_type'];
    $reps = (int) ($row['repetition_count'] ?? 0);
    $rolloverCount = (int) ($row['rollover_count'] ?? 0);
    $carriedOver = $rolloverCount > 0;
    $hifzProgress = null;
    if ($type === 'HIFZ_JADID') {
        $decodedHifz = rh_hifz_decode(isset($row['hifz_progress']) ? (string) $row['hifz_progress'] : null);
        $hifzProgress = rh_hifz_sanitize($decodedHifz, $start, true);
    }

    if ($type === 'TIKRAR_AMS') {
        $targetReps = 10;
        $currentReps = $isDone ? 10 : min(10, $reps);
        $percent = (int) round(($currentReps / $targetReps) * 100);
        return [
            'id'                  => (int) $row['id'],
            'task_date'           => (string) $row['task_date'],
            'task_type'           => $type,
            'start_page'          => $start,
            'end_page'            => $end,
            'is_completed'        => $isDone,
            'completed_pages'     => $isDone ? [$start] : [],
            'completed_count'     => $isDone ? 1 : 0,
            'total_pages'         => 1,
            'repetition_count'    => $currentReps,
            'target_repetitions'  => $targetReps,
            'progress_percent'    => min(100, $percent),
            'carried_over'        => $carriedOver,
            'rollover_count'      => $rolloverCount,
            'last_rollover_date'  => $row['last_rollover_date'] ?? null,
        ];
    }

    $pages = [];
    if (!empty($row['completed_pages'])) {
        $dec = json_decode((string) $row['completed_pages'], true);
        if (is_array($dec)) {
            $pages = array_values(array_map('intval', $dec));
        }
    } elseif ($isDone) {
        $pages = ($start === $end) ? [$start] : range($start, $end);
    }

    $total = max(1, $end - $start + 1);
    $count = count($pages);

    return [
        'id'               => (int) $row['id'],
        'task_date'        => (string) $row['task_date'],
        'task_type'        => $type,
        'start_page'       => $start,
        'end_page'         => $end,
        'is_completed'     => $isDone,
        'completed_pages'  => $pages,
        'completed_count'  => $count,
        'total_pages'      => $total,
        'progress_percent' => min(100, (int) round(($count / $total) * 100)),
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

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    json_out(400, ['success' => false, 'error' => 'Method not allowed. Use POST.']);
}

$input = $_GET;
$raw   = file_get_contents('php://input');
if (is_string($raw) && $raw !== '') {
    $json = json_decode($raw, true);
    if (!is_array($json)) {
        json_out(400, ['success' => false, 'error' => 'Invalid JSON payload.']);
    }
    $input = array_merge($input, $json);
} elseif (!empty($_POST)) {
    $input = array_merge($input, $_POST);
}

// ---------------------------------------------------------------------------
// Auth & validation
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

$taskType = (string) ($input['task_type'] ?? '');
if (!in_array($taskType, ['HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH'], true)) {
    json_out(400, [
        'success' => false,
        'errors'  => ['task_type' => 'task_type must be one of: HIFZ_JADID, TIKRAR_AMS, RABT, MURAJAAH.'],
    ]);
}

$completedPage = $input['completed_page'] ?? null;
if (is_string($completedPage) && ctype_digit($completedPage)) {
    $completedPage = (int) $completedPage;
}
if (!is_int($completedPage) || $completedPage < 1 || $completedPage > 604) {
    json_out(400, [
        'success' => false,
        'errors'  => ['completed_page' => 'completed_page must be an integer between 1 and 604.'],
    ]);
}

if (($input['action'] ?? '') === 'UNDO') {
    require __DIR__ . '/undo_progress.php';
    exit;
}

try {
    // -----------------------------------------------------------------------
    // Load profile & activation gates
    // -----------------------------------------------------------------------

    rh_ramadan_ensure_schema($pdo);
    rh_ramadan_ensure_break_schema($pdo);
    $stmt = $pdo->prepare('SELECT `id`, `user_type`, `current_hifz_page`, COALESCE(`rabt_extra_pages`, 0) AS `rabt_extra_pages`, COALESCE(`rabt_base_pages`, 10) AS `rabt_base_pages`, COALESCE(`ramadan_mode`, 0) AS `ramadan_mode`, COALESCE(`murajaah_days`, 6) AS `murajaah_days`, COALESCE(`last_tikrar_page`, 0) AS `last_tikrar_page` FROM `users` WHERE `id` = :id');
    $stmt->execute([':id' => $userId]);
    $user = $stmt->fetch();
    if (!$user) {
        json_out(401, ['success' => false, 'error' => 'Authentication required.']);
    }

    $current     = (int) $user['current_hifz_page'];
    $lastTikrar  = (int) ($user['last_tikrar_page'] ?? 0);
    $utype       = (string) $user['user_type'];
    $murDays     = max(1, min(10, (int) ($user['murajaah_days'] ?? 6)));
    $rabtExtra   = (int) ($user['rabt_extra_pages'] ?? 0);
    $rabtBase    = max(0, min(10, (int) ($user['rabt_base_pages'] ?? 10)));
    $ramadanMode = ((int) ($user['ramadan_mode'] ?? 0)) === 1;
    $today       = rh_today();

    if ($ramadanMode && in_array($taskType, ['HIFZ_JADID', 'TIKRAR_AMS', 'RABT'], true)) {
        json_out(403, rh_ramadan_locked_error($taskType));
    }

    // Audit any past missed logical days BEFORE applying a new completion so a task
    // submitted after 6:00 AM can never skip Tafreet or inflate the broken streak.
    if (function_exists('rh_evaluate_tafreet')) {
        $tafreetAudit = rh_evaluate_tafreet($pdo, $userId, $today);
        if (!empty($tafreetAudit['deleted'])) {
            if (session_status() === PHP_SESSION_ACTIVE) {
                session_destroy();
            }
            json_out(403, [
                'success' => false,
                'code'    => 'ACCOUNT_DELETED_TAFREET',
                'error'   => 'تم حذف حسابك نهائياً لتجاوزك الحد المسموح به لأيام التفريط (٢٥ يوماً).',
            ]);
        }
    }

    if ($utype === 'COMPLETE' && $taskType !== 'MURAJAAH') {
        json_out(400, ['success' => false, 'error' => $taskType . ' is disabled for COMPLETE users.']);
    }
    if ($taskType === 'RABT' && $utype === 'NEW' && $lastTikrar < 1) {
        json_out(400, ['success' => false, 'error' => 'Rabt is not active yet.']);
    }
    if ($taskType === 'MURAJAAH' && $utype === 'NEW' && $lastTikrar <= $rabtBase) {
        json_out(400, ['success' => false, 'error' => "Muraja'ah is not active yet."]);
    }

    // -----------------------------------------------------------------------
    // Apply completion
    // -----------------------------------------------------------------------

    rh_attention_ensure_schema($pdo);
    $pdo->beginTransaction();
    $row = findLogRow($pdo, $userId, $taskType, $today);

    $newCurrent       = $current;
    $alreadyProcessed = false;
    $affectedTask     = null;
    $strongPageInfo   = null;
    $ramadanBreakTotal = null;
    $ramadanBreakDone  = null;

    if ($taskType === 'HIFZ_JADID') {
        if ($completedPage > $current + 1) {
            $pdo->rollBack();
            json_out(400, [
                'success' => false,
                'error'   => 'completed_page must be the next memorized page (current_hifz_page + 1).',
            ]);
        }

        if ($completedPage <= $current) {
            // Page already counted - idempotent no-op
            $alreadyProcessed = true;
            $affectedTask = $row;
        } else {
            $newCurrent = $completedPage;

            // The new-memorization task is only complete after every verse has
            // reached 20 repetitions, every adjacent pair has been joined 20
            // times, and the full-page pass is done. Accept the state from this
            // request, or fall back to the copy that was already saved by the
            // incremental progress endpoint (useful when a completion request
            // is retried).
            $incomingHifz = array_key_exists('hifz_progress', $input) ? $input['hifz_progress'] : null;
            $hifzState = null;
            if ($incomingHifz !== null) {
                if (!is_array($incomingHifz)) {
                    $pdo->rollBack();
                    json_out(400, [
                        'success' => false,
                        'error'   => 'hifz_progress must be a JSON object.',
                    ]);
                }
                $incomingVersion = rh_hifz_state_version($incomingHifz);
                if ($incomingVersion !== 3 && $incomingVersion !== 2) {
                    $pdo->rollBack();
                    json_out(409, [
                        'success' => false,
                        'code'    => 'HIFZ_STATE_VERSION',
                        'error'   => 'The memorization flow changed. Reload the page and recite the remaining verses again.',
                    ]);
                }
                $hifzState = rh_hifz_sanitize($incomingHifz, $newCurrent);
                if ($hifzState === null) {
                    $pdo->rollBack();
                    json_out(400, [
                        'success' => false,
                        'error'   => 'The hifz_progress payload is invalid for this page.',
                    ]);
                }
            } elseif ($row && !empty($row['hifz_progress'])) {
                $storedHifz = rh_hifz_decode((string) $row['hifz_progress']);
                $hifzState = rh_hifz_sanitize($storedHifz, $newCurrent);
            }

            if (!rh_hifz_is_complete($hifzState)) {
                $pdo->rollBack();
                json_out(409, [
                    'success' => false,
                    'code'    => 'HIFZ_INCOMPLETE',
                    'error'   => 'Complete memorization and recording for all verses, plus the final page recording before finishing this page.',
                ]);
            }

            $hifzRaw = rh_hifz_json($hifzState);
            $hasHifzColumn = rh_task_has_hifz_progress($pdo);

            $stmt = $pdo->prepare('UPDATE `users` SET `current_hifz_page` = :p WHERE `id` = :id');
            $stmt->execute([':p' => $newCurrent, ':id' => $userId]);

            if ($row) {
                $compJson = json_encode([$newCurrent]);
                $hasRolloverCol = rh_task_has_rollover($pdo);
                $rolloverSet = ($hasRolloverCol && (string) ($row['task_date'] ?? '') < $today) ? ', `last_rollover_date` = :today' : '';

                if ($hasHifzColumn) {
                    $stmt = $pdo->prepare(
                        'UPDATE `daily_task_logs`
                         SET `is_completed` = 1, `completed_pages` = :p, `hifz_progress` = :hp' . $rolloverSet . '
                         WHERE `id` = :id'
                    );
                    $params = [':p' => $compJson, ':hp' => $hifzRaw, ':id' => $row['id']];
                    if ($rolloverSet !== '') {
                        $params[':today'] = $today;
                    }
                    $stmt->execute($params);
                    $row['hifz_progress'] = $hifzRaw;
                } else {
                    $stmt = $pdo->prepare('UPDATE `daily_task_logs` SET `is_completed` = 1, `completed_pages` = :p' . $rolloverSet . ' WHERE `id` = :id');
                    $params = [':p' => $compJson, ':id' => $row['id']];
                    if ($rolloverSet !== '') {
                        $params[':today'] = $today;
                    }
                    $stmt->execute($params);
                }
                $row['is_completed'] = 1;
                $row['completed_pages'] = $compJson;
                if ($rolloverSet !== '') {
                    $row['last_rollover_date'] = $today;
                }
                $affectedTask = $row;
            } else {
                $affectedTask = insertLogRow($pdo, $userId, 'HIFZ_JADID', $newCurrent, $newCurrent, $today, true, [$newCurrent]);
                if ($hasHifzColumn) {
                    $stmt = $pdo->prepare('UPDATE `daily_task_logs` SET `hifz_progress` = :hp WHERE `id` = :id');
                    $stmt->execute([':hp' => $hifzRaw, ':id' => $affectedTask['id']]);
                    $affectedTask['hifz_progress'] = $hifzRaw;
                }
            }

            // NOTE: Per business requirement, newly memorized page does NOT join Rabt immediately!
            // It must go through تكرار حفظ الأمس first tomorrow.
            // Rabt continues to only extend up to last_tikrar_page.
        }
    } elseif ($taskType === 'TIKRAR_AMS') {
        if ($row === null) {
            $row = insertLogRow($pdo, $userId, 'TIKRAR_AMS', $completedPage, $completedPage, $today, false, [], 0);
        }

        $currentReps = (int) ($row['repetition_count'] ?? 0);
        $reqReps = $input['repetition_count'] ?? null;
        if ($reqReps !== null && is_numeric($reqReps)) {
            $newReps = max(0, min(10, (int) $reqReps));
        } else {
            $newReps = min(10, $currentReps + 1);
        }

        if ($newReps === $currentReps && (int) $row['is_completed'] === 1) {
            $alreadyProcessed = true;
            $affectedTask = $row;
        } else {
            $isTaskDone = ($newReps >= 10) ? 1 : 0;
            $compJson = $isTaskDone ? json_encode([$completedPage]) : null;

            $hasRolloverCol = rh_task_has_rollover($pdo);
            $rolloverSet = ($hasRolloverCol && (string) ($row['task_date'] ?? '') < $today) ? ', `last_rollover_date` = :today' : '';
            $stmt = $pdo->prepare('UPDATE `daily_task_logs` SET `repetition_count` = :r, `is_completed` = :c, `completed_pages` = :p' . $rolloverSet . ' WHERE `id` = :id');
            $params = [
                ':r' => $newReps,
                ':c' => $isTaskDone,
                ':p' => $compJson,
                ':id' => $row['id'],
            ];
            if ($rolloverSet !== '') {
                $params[':today'] = $today;
            }
            $stmt->execute($params);

            $row['repetition_count'] = $newReps;
            $row['is_completed'] = $isTaskDone;
            $row['completed_pages'] = $compJson;
            if ($rolloverSet !== '') {
                $row['last_rollover_date'] = $today;
            }
            $affectedTask = $row;

            // When TIKRAR_AMS is completed (10 recitations done), update the user's
            // Rabt frontier so the page graduates into tomorrow's Rabt window (6:00 AM).
            // Never insert or mutate a daily_task_logs RABT row on the same day, as doing so
            // breaks already-completed Rabt sessions, expired 12:00 PM Rabt windows, and the
            // catch-up day-lock until 6:00 AM.
            if ($isTaskDone) {
                $newLastTikrar = max($lastTikrar, $completedPage);
                if ($newLastTikrar > $lastTikrar) {
                    if ($rabtBase < 10) {
                        // Rabt base is rebuilding after pause
                        $rabtBase++;
                        $stmt = $pdo->prepare('UPDATE `users` SET `last_tikrar_page` = :tp, `rabt_base_pages` = :base WHERE `id` = :id');
                        $stmt->execute([':tp' => $newLastTikrar, ':base' => $rabtBase, ':id' => $userId]);
                    } elseif ($newLastTikrar > $rabtBase && ($rabtBase + $rabtExtra) < 20) {
                        // Normal cycle expansion (capped at 20 total Rabt pages)
                        $rabtExtra++;
                        $stmt = $pdo->prepare('UPDATE `users` SET `last_tikrar_page` = :tp, `rabt_extra_pages` = :extra WHERE `id` = :id');
                        $stmt->execute([':tp' => $newLastTikrar, ':extra' => $rabtExtra, ':id' => $userId]);
                    } else {
                        $stmt = $pdo->prepare('UPDATE `users` SET `last_tikrar_page` = :tp WHERE `id` = :id');
                        $stmt->execute([':tp' => $newLastTikrar, ':id' => $userId]);
                    }
                    $lastTikrar = $newLastTikrar;
                }
            }
        }
    } else {
        // RABT / MURAJAAH - Anti-Procrastination lock check
        $clientTime = isset($input['client_time']) ? (string) $input['client_time'] : null;

        // A page currently inside Special Attention is locked for Rabt/Muraja'ah.
        // It must be mastered from attention.html before it can be recited here.
        $attentionLockedSet = rh_attention_locked_set($pdo, $userId);
        if (!empty($attentionLockedSet[$completedPage])) {
            $pdo->rollBack();
            json_out(409, [
                'success'  => false,
                'code'     => 'PAGE_IN_ATTENTION',
                'error'    => 'هذه الصفحة موجودة حالياً في صفحة العناية ولا يمكن تسجيلها أو مطابقتها من الربط أو المراجعة حتى تُتقن وتخرج من العناية.',
                'error_en' => 'This page is currently in Special Attention and cannot be recited or audited from Rabt/Muraja\'ah until it is mastered.',
            ]);
        }

        // RABT / MURAJAAH - page-by-page completion
        if ($row === null) {
            if ($taskType === 'RABT') {
                $lock = rh_apm_check_lock('RABT', null, null, null, $clientTime);
                if ($lock !== null) {
                    $pdo->rollBack();
                    json_out(403, [
                        'success'   => false,
                        'code'      => $lock['code'],
                        'lock_time' => $lock['lock_time'],
                        'error'     => $lock['message_ar'],
                        'error_en'  => $lock['message_en'],
                    ]);
                }

                $frontier   = min($lastTikrar, 604);
                $rabtWindow = min(20, $rabtBase + $rabtExtra);
                $rabtStart  = max(1, $frontier - max(0, $rabtWindow - 1));
                $rabtEnd    = $frontier;

                if ($completedPage < $rabtStart || $completedPage > $rabtEnd) {
                    $pdo->rollBack();
                    json_out(400, [
                        'success' => false,
                        'error'   => "completed_page is outside today's Rabt window ({$rabtStart}-{$rabtEnd}).",
                    ]);
                }
                $initialPages = [$completedPage];
                foreach (rh_attention_completed_pages_on_date($pdo, $userId, $today) as $mp) {
                    if ($mp >= $rabtStart && $mp <= $rabtEnd) {
                        $initialPages[] = $mp;
                    }
                }
                $initialPages = array_values(array_unique($initialPages));
                sort($initialPages);
                $isTaskDone = rh_attention_recompute_task_completion($pdo, $userId, $rabtStart, $rabtEnd, $initialPages, $attentionLockedSet);
                $affectedTask = insertLogRow($pdo, $userId, 'RABT', $rabtStart, $rabtEnd, $today, $isTaskDone, $initialPages);
            } else {
                // Muraja'ah
                $lock = rh_apm_check_lock('MURAJAAH', $completedPage, $completedPage, $completedPage, $clientTime, $ramadanMode);
                if ($lock !== null) {
                    $pdo->rollBack();
                    json_out(403, [
                        'success'   => false,
                        'code'      => $lock['code'],
                        'lock_time' => $lock['lock_time'],
                        'error'     => $lock['message_ar'],
                        'error_en'  => $lock['message_en'],
                    ]);
                }

                $affectedTask = insertLogRow($pdo, $userId, 'MURAJAAH', $completedPage, $completedPage, $today, true, [$completedPage]);
            }
        } else {
            $start = (int) $row['start_page'];
            $end   = (int) $row['end_page'];

            if ($completedPage < $start || $completedPage > $end) {
                $pdo->rollBack();
                json_out(400, [
                    'success' => false,
                    'error'   => "completed_page is outside the active task range ({$start}-{$end}).",
                ]);
            }

            $currentList = [];
            if (!empty($row['completed_pages'])) {
                $dec = json_decode((string) $row['completed_pages'], true);
                if (is_array($dec)) {
                    $currentList = array_map('intval', $dec);
                }
            }

            // Only enforce lock if the page is not yet completed
            if (!in_array($completedPage, $currentList, true)) {
                if ($taskType === 'RABT') {
                    $lock = rh_apm_check_lock('RABT', null, null, null, $clientTime);
                    if ($lock !== null) {
                        $pdo->rollBack();
                        json_out(403, [
                            'success'   => false,
                            'code'      => $lock['code'],
                            'lock_time' => $lock['lock_time'],
                            'error'     => $lock['message_ar'],
                            'error_en'  => $lock['message_en'],
                        ]);
                    }
                } elseif ($taskType === 'MURAJAAH') {
                    $lock = rh_apm_check_lock('MURAJAAH', $completedPage, $start, $end, $clientTime, $ramadanMode);
                    if ($lock !== null) {
                        $pdo->rollBack();
                        json_out(403, [
                            'success'   => false,
                            'code'      => $lock['code'],
                            'lock_time' => $lock['lock_time'],
                            'error'     => $lock['message_ar'],
                            'error_en'  => $lock['message_en'],
                        ]);
                    }
                    if ($ramadanMode && !rh_ramadan_breaks_disabled($row) && !empty($row['ramadan_break_until'])) {
                        $breakTs = strtotime((string) $row['ramadan_break_until']);
                        if ($breakTs !== false && $breakTs > time()) {
                            $attInRange = rh_attention_range_pages($attentionLockedSet, $start, $end);
                            $tNeededPre = max(0, ($end - $start + 1) - count($attInRange));
                            $tDonePre = 0;
                            foreach ($currentList as $cp) {
                                if (empty($attentionLockedSet[$cp]) && $cp >= $start && $cp <= $end) {
                                    $tDonePre++;
                                }
                            }
                            $thPre = rh_ramadan_break_thresholds($tNeededPre, RH_RAMADAN_MAX_BREAKS);
                            $reachedPre = 0;
                            foreach ($thPre as $th) {
                                if ($tDonePre >= $th) {
                                    $reachedPre++;
                                }
                            }
                            $usedPre = (int) ($row['ramadan_breaks_used'] ?? 0);
                            if ($usedPre <= $reachedPre) {
                                $remSec = $breakTs - time();
                                $remMin = (int) ceil($remSec / 60);
                                $pdo->rollBack();
                                json_out(403, [
                                    'success'                 => false,
                                    'code'                    => 'RAMADAN_BREAK_ACTIVE',
                                    'break_until'             => date('c', $breakTs),
                                    'break_remaining_seconds' => $remSec,
                                    'error'                   => "أنت الآن في فترة استراحة (متبقي {$remMin} دقيقة). لا يمكنك متابعة الصفحات حتى تنتهي الاستراحة.",
                                    'error_en'                => "You are currently on a break ({$remMin}m remaining). Remaining pages unlock when the break ends.",
                                ]);
                            }
                            // Clear stale break triggered under old thresholds
                            $pdo->prepare(
                                'UPDATE `daily_task_logs`
                                 SET `ramadan_break_until` = NULL, `ramadan_breaks_used` = :used
                                 WHERE `id` = :id'
                            )->execute([
                                ':used' => $reachedPre,
                                ':id'   => $row['id'],
                            ]);
                            $row['ramadan_break_until'] = null;
                            $row['ramadan_breaks_used'] = $reachedPre;
                        }
                    }
                }
            }

            if (in_array($completedPage, $currentList, true)) {
                $alreadyProcessed = true;
            } else {
                $currentList[] = $completedPage;
            }

            $currentList = array_values(array_unique($currentList));

            // Pages locked in Special Attention or moved to Running Late Prayer are
            // excluded from the day's required work.
            $lateLockedSet = rh_prayer_late_locked_set($pdo, $userId, (string) ($row['task_date'] ?? $today));
            $combinedExcluded = $attentionLockedSet + $lateLockedSet;
            $excludedInRange = rh_attention_range_pages($combinedExcluded, $start, $end);
            $totalNeeded = max(0, ($end - $start + 1) - count($excludedInRange));
            $totalDone = 0;
            foreach ($currentList as $cp) {
                if (!empty($combinedExcluded[$cp])) {
                    continue;
                }
                if ($cp >= $start && $cp <= $end) {
                    $totalDone++;
                }
            }
            $isTaskDone  = ($totalNeeded <= 0 || $totalDone >= $totalNeeded) ? 1 : 0;

            $compJson = json_encode($currentList);
            $hasRolloverCol = rh_task_has_rollover($pdo);
            $rolloverSet = ($hasRolloverCol && (string) ($row['task_date'] ?? '') < $today) ? ', `last_rollover_date` = :today' : '';
            $stmt = $pdo->prepare('UPDATE `daily_task_logs` SET `completed_pages` = :p, `is_completed` = :c' . $rolloverSet . ' WHERE `id` = :id');
            $params = [':p' => $compJson, ':c' => $isTaskDone, ':id' => $row['id']];
            if ($rolloverSet !== '') {
                $params[':today'] = $today;
            }
            $stmt->execute($params);

            $row['completed_pages'] = $compJson;
            $row['is_completed']    = $isTaskDone;
            if ($rolloverSet !== '') {
                $row['last_rollover_date'] = $today;
            }

            if ($ramadanMode && $taskType === 'MURAJAAH') {
                $ramadanBreakTotal = $totalNeeded;
                $ramadanBreakDone  = $totalDone;
            }

            // Ramadan Mode: trigger a 45-minute break after each division
            if ($ramadanMode && $taskType === 'MURAJAAH' && !rh_ramadan_breaks_disabled($row) && !$alreadyProcessed && !$isTaskDone) {
                $thresholds = rh_ramadan_break_thresholds($totalNeeded, RH_RAMADAN_MAX_BREAKS);
                $breaksUsed = (int) ($row['ramadan_breaks_used'] ?? 0);
                // Reached division count is the source of truth (also heals shifts in range/attention pages).
                $reachedBreaks = 0;
                foreach ($thresholds as $th) {
                    if ($totalDone >= $th) {
                        $reachedBreaks++;
                    }
                }
                // Advance breaksUsed only when the current division threshold is reached
                $nextThreshold = $thresholds[$breaksUsed] ?? null;
                if ($nextThreshold !== null && $totalDone >= $nextThreshold) {
                    $newBreaksUsed = $breaksUsed + 1;
                    while (isset($thresholds[$newBreaksUsed]) && $totalDone >= $thresholds[$newBreaksUsed]) {
                        $newBreaksUsed++;
                    }
                    $newBreakUntil = date('Y-m-d H:i:s', time() + RH_RAMADAN_BREAK_SECONDS);
                    $pdo->prepare(
                        'UPDATE `daily_task_logs`
                         SET `ramadan_break_until` = :bu, `ramadan_breaks_used` = :used
                         WHERE `id` = :id'
                    )->execute([
                        ':bu'   => $newBreakUntil,
                        ':used' => $newBreaksUsed,
                        ':id'   => $row['id'],
                    ]);
                    $row['ramadan_break_until'] = $newBreakUntil;
                    $row['ramadan_breaks_used'] = $newBreaksUsed;
                } elseif (!empty($row['ramadan_break_until']) || $breaksUsed !== $reachedBreaks) {
                    // No new break is due: clear an expired break timestamp and keep the counter aligned.
                    $pdo->prepare(
                        'UPDATE `daily_task_logs`
                         SET `ramadan_break_until` = NULL, `ramadan_breaks_used` = :used
                         WHERE `id` = :id'
                    )->execute([
                        ':used' => $reachedBreaks,
                        ':id'   => $row['id'],
                    ]);
                    $row['ramadan_break_until'] = null;
                    $row['ramadan_breaks_used'] = $reachedBreaks;
                }
            }

            $affectedTask = $row;
            // Note: Muraja'ah cycle rollover (releasing rabt_extra_pages to Muraja'ah while
            // keeping the newest rabt_base_pages = 10 in Rabt) runs once atomically at the start
            // of the new cycle day in get_daily_tasks.php, avoiding double-deduction and undo issues.
        }

        if (!$alreadyProcessed && in_array($taskType, ['RABT', 'MURAJAAH'], true)) {
            $recAttempts = isset($input['recording_attempts']) && is_numeric($input['recording_attempts'])
                ? max(0, (int) $input['recording_attempts'])
                : 0;
            $strongPageInfo = rh_strong_record_completion($pdo, $userId, $completedPage, $recAttempts, $today);
        }
    }

    // Check if all core tasks for this day are now completed: process Tafreet recovery streak
    $recoveryInfo = null;
    $targetDate = isset($row['task_date']) ? (string) $row['task_date'] : $today;
    require_once __DIR__ . '/_tafreet.php';
    if (function_exists('rh_process_tafreet_recovery')) {
        $coreTypesIn = $ramadanMode
            ? "('MURAJAAH')"
            : "('HIFZ_JADID', 'TIKRAR_AMS', 'RABT', 'MURAJAAH')";
        $checkAllDone = $pdo->prepare(
            "SELECT COUNT(*) AS `total_core`,
                    SUM(CASE WHEN `is_completed` = 1 THEN 1 ELSE 0 END) AS `completed_core`
             FROM `daily_task_logs`
             WHERE `user_id` = :u AND `task_date` = :d
               AND `task_type` IN {$coreTypesIn}"
        );
        $checkAllDone->execute([':u' => $userId, ':d' => $targetDate]);
        $doneRow = $checkAllDone->fetch();
        $attnSatisfied = rh_attention_is_satisfied_for_date($pdo, $userId, $targetDate);
        if ($attnSatisfied && $doneRow && (int) $doneRow['total_core'] > 0 && (int) $doneRow['total_core'] === (int) $doneRow['completed_core']) {
            $recoveryInfo = rh_process_tafreet_recovery($pdo, $userId, $today);
        }
    }

    $pdo->commit();

    $formattedTask = $affectedTask !== null ? formatLogRow($affectedTask) : null;
    if ($formattedTask !== null && $ramadanMode && $taskType === 'MURAJAAH') {
        $breakTotal = $ramadanBreakTotal ?? (int) ($formattedTask['total_pages'] ?? 0);
        $breakDone  = $ramadanBreakDone ?? (int) ($formattedTask['completed_count'] ?? 0);
        $formattedTask['ramadan_break'] = rh_ramadan_build_break_payload(
            $affectedTask,
            $breakTotal,
            $breakDone
        );
    }

    json_out(200, [
        'success'           => true,
        'message'           => $alreadyProcessed ? 'Already processed.' : 'Task progress updated.',
        'already_processed' => $alreadyProcessed,
        'user'              => [
            'id'                => $userId,
            'user_type'         => $utype,
            'current_hifz_page' => $newCurrent,
            'last_tikrar_page'  => $lastTikrar,
        ],
        'task'              => $formattedTask,
        'strong_page'       => $strongPageInfo,
        'recovery'          => $recoveryInfo,
    ]);
} catch (PDOException $e) {
    if (isset($pdo) && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('[UpdateProgress Failed] ' . $e->getMessage());
    json_out(500, ['success' => false, 'error' => 'Server error. Please try again.']);
}
