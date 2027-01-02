<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - List Gharib al-Quran words in sequential order (Al-Fatiha to An-Nas).
 * GET: status=all|LOCKED|READY|MASTERED|UNSTARTED, q=search, limit=50, offset=0
 */

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';
require_once __DIR__ . '/_catalog.php';

try {
    $authUser = rh_require_login($pdo);
    $userId = (int) $authUser['id'];
    gh_ensure_schema($pdo);

    $statusFilter = strtoupper(trim((string) ($_GET['status'] ?? 'ALL')));
    $q = trim((string) ($_GET['q'] ?? ''));
    $limit = max(1, min(100, (int) ($_GET['limit'] ?? 50)));
    $offset = max(0, (int) ($_GET['offset'] ?? 0));

    $progress = gh_progress_map($pdo, $userId);
    $allWords = gh_words();
    $qNorm = $q !== '' ? gh_norm_key($q) : '';

    $filtered = [];
    foreach ($allWords as $word) {
        $key = (string) ($word['key'] ?? '');
        $prog = $progress[$key] ?? null;
        $st = $prog ? (string) $prog['status'] : 'UNSTARTED';

        if ($statusFilter !== '' && $statusFilter !== 'ALL' && $st !== $statusFilter) {
            continue;
        }
        if ($qNorm !== '') {
            $hay = gh_norm_key((string) ($word['text'] ?? '') . ' ' . (string) ($word['meaning'] ?? ''));
            if (!str_contains($hay, $qNorm)) {
                continue;
            }
        }
        $filtered[] = gh_word_payload($word, $prog);
    }

    $total = count($filtered);
    $items = array_slice($filtered, $offset, $limit);

    gh_json_out(200, [
        'success' => true,
        'total'   => $total,
        'limit'   => $limit,
        'offset'  => $offset,
        'items'   => $items,
        'stats'   => gh_user_stats($pdo, $userId),
    ]);
} catch (Throwable $e) {
    error_log('[Gharib list] ' . $e->getMessage());
    gh_json_out(500, ['success' => false, 'error' => 'Could not load Gharib list.']);
}
