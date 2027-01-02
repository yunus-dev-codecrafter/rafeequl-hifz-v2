<?php
declare(strict_types=1);

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_prayer_helpers.php';
require_once __DIR__ . '/../tasks/_attention.php';

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    http_response_code(405);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['success' => false, 'error' => 'Method not allowed'], JSON_UNESCAPED_UNICODE);
    exit;
}

$authUser = rh_require_login($pdo);
$userId   = (int) $authUser['id'];

try {
    rh_prayer_v2_ensure_schema($pdo);
    rh_attention_ensure_schema($pdo);

    // ------------------------------------------------------------------
    // 1. Attention Pages in Prayer
    // ------------------------------------------------------------------
    $saStmt = $pdo->prepare(
        "SELECT `id`, `page_number`, `source_task`, `status`, `escalated_at`
         FROM `special_attention_pages`
         WHERE `user_id` = :u AND `status` != 'COMPLETED'
         ORDER BY `escalated_at` ASC, `id` ASC"
    );
    $saStmt->execute([':u' => $userId]);
    $pendingAttnRows = $saStmt->fetchAll(PDO::FETCH_ASSOC);

    $paStmt = $pdo->prepare(
        "SELECT `page_number`, `quiz_passed`, `rakah_count`, `audit_passed`, `started_at`
         FROM `prayer_attention_state`
         WHERE `user_id` = :u
         LIMIT 1"
    );
    $paStmt->execute([':u' => $userId]);
    $paRow = $paStmt->fetch(PDO::FETCH_ASSOC) ?: null;

    $lockedPage = ($paRow && !empty($paRow['page_number'])) ? (int) $paRow['page_number'] : null;
    // If the locked page was already graduated via attention.html, clear the lock.
    if ($lockedPage !== null) {
        $stillPending = false;
        foreach ($pendingAttnRows as $r) {
            if ((int) $r['page_number'] === $lockedPage) {
                $stillPending = true;
                break;
            }
        }
        if (!$stillPending) {
            $pdo->prepare('DELETE FROM `prayer_attention_state` WHERE `user_id` = :u')->execute([':u' => $userId]);
            $lockedPage = null;
            $paRow = null;
        }
    }

    $attnVerses = $lockedPage ? rh_prayer_load_page_verses($lockedPage) : [];
    $prevPageLastVerse = null;
    if ($lockedPage && $lockedPage > 1) {
        $prevVerses = rh_prayer_load_page_verses($lockedPage - 1);
        if (!empty($prevVerses)) {
            $prevPageLastVerse = end($prevVerses);
        }
    }

    $attentionPayload = [
        'locked_page'          => $lockedPage,
        'quiz_passed'          => $paRow ? ((int) $paRow['quiz_passed'] === 1) : false,
        'rakah_count'          => $paRow ? (int) $paRow['rakah_count'] : 0,
        'rakah_target'         => 20,
        'audit_passed'         => $paRow ? ((int) $paRow['audit_passed'] === 1) : false,
        'pending_pages'        => array_map(static function ($r) {
            return [
                'page_number'  => (int) $r['page_number'],
                'source_task'  => (string) $r['source_task'],
                'escalated_at' => (string) $r['escalated_at'],
            ];
        }, $pendingAttnRows),
        'page_verses'          => $attnVerses,
        'prev_page_last_verse' => $prevPageLastVerse,
    ];

    // ------------------------------------------------------------------
    // 2. Khatmah Prayer (starting from Page 2, 2 pages per 2-rak'ah Nafl)
    // ------------------------------------------------------------------
    $uStmt = $pdo->prepare('SELECT `user_type`, `current_hifz_page`, COALESCE(`last_tikrar_page`, 0) AS `last_tikrar_page` FROM `users` WHERE `id` = :u LIMIT 1');
    $uStmt->execute([':u' => $userId]);
    $uRow = $uStmt->fetch(PDO::FETCH_ASSOC) ?: [];
    $utype = (string) ($uRow['user_type'] ?? 'NEW');
    $maxMemPage = ($utype === 'COMPLETE') ? 604 : max(2, (int) ($uRow['current_hifz_page'] ?? 2));

    $khStmt = $pdo->prepare('SELECT `current_page`, `khatmah_count` FROM `prayer_khatmah_state` WHERE `user_id` = :u LIMIT 1');
    $khStmt->execute([':u' => $userId]);
    $khRow = $khStmt->fetch(PDO::FETCH_ASSOC);
    if (!$khRow) {
        $pdo->prepare('INSERT IGNORE INTO `prayer_khatmah_state` (`user_id`, `current_page`, `khatmah_count`) VALUES (:u, 2, 0)')
            ->execute([':u' => $userId]);
        $khPage = 2;
        $khCount = 0;
    } else {
        $khPage = max(2, min(604, (int) $khRow['current_page']));
        $khCount = (int) $khRow['khatmah_count'];
    }

    $khatmahPages = [];
    $p1Verses = rh_prayer_load_page_verses($khPage);
    if (!empty($p1Verses)) {
        $khatmahPages[] = ['page' => $khPage, 'verses' => $p1Verses];
    }
    $khNext = ($khPage < 604) ? ($khPage + 1) : null;
    if ($khNext !== null) {
        $p2Verses = rh_prayer_load_page_verses($khNext);
        if (!empty($p2Verses)) {
            $khatmahPages[] = ['page' => $khNext, 'verses' => $p2Verses];
        }
    }

    $khatmahPayload = [
        'current_page'       => $khPage,
        'second_page'        => $khNext,
        'max_memorized_page' => $maxMemPage,
        'khatmah_count'      => $khCount,
        'pages'              => $khatmahPages,
    ];

    // ------------------------------------------------------------------
    // 3. Running Late Prayer (2 pages per audit + 2-rak'ah prayer)
    // ------------------------------------------------------------------
    $lateStmt = $pdo->prepare(
        "SELECT `id`, `page_number`, `source_task`, `task_date`, `created_at`
         FROM `prayer_late_pages`
         WHERE `user_id` = :u AND `status` = 'PENDING'
         ORDER BY `task_date` ASC, `page_number` ASC, `id` ASC"
    );
    $lateStmt->execute([':u' => $userId]);
    $lateRows = $lateStmt->fetchAll(PDO::FETCH_ASSOC);

    $batchRows = array_slice($lateRows, 0, 2);
    $batchPages = [];
    foreach ($batchRows as $br) {
        $pNum = (int) $br['page_number'];
        $batchPages[] = [
            'id'          => (int) $br['id'],
            'page_number' => $pNum,
            'source_task' => (string) $br['source_task'],
            'task_date'   => (string) $br['task_date'],
            'verses'      => rh_prayer_load_page_verses($pNum),
        ];
    }

    $expStmt = $pdo->prepare("SELECT COUNT(*) FROM `prayer_late_pages` WHERE `user_id` = :u AND `status` = 'TAFREET_EXPIRED'");
    $expStmt->execute([':u' => $userId]);
    $expiredCount = (int) $expStmt->fetchColumn();

    $latePayload = [
        'total_pending' => count($lateRows),
        'expired_count' => $expiredCount,
        'pending_pages' => array_map(static function ($r) {
            return [
                'id'          => (int) $r['id'],
                'page_number' => (int) $r['page_number'],
                'source_task' => (string) $r['source_task'],
                'task_date'   => (string) $r['task_date'],
            ];
        }, $lateRows),
        'current_batch' => $batchPages,
    ];

    json_out(200, [
        'success'   => true,
        'attention' => $attentionPayload,
        'khatmah'   => $khatmahPayload,
        'late'      => $latePayload,
    ]);
} catch (Throwable $t) {
    error_log('[Prayer Get State Error] ' . $t->getMessage());
    json_out(500, ['success' => false, 'error' => 'Unable to load prayer state.']);
}
