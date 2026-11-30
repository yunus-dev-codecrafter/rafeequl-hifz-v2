<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Emergency Restore / Fix Today's Task Pages
 *
 * Safely restores unmarked pages in today's Muraja'ah without triggering Tafreet.
 */

ini_set('display_errors', '1');
ini_set('log_errors', '1');
error_reporting(E_ALL);

require __DIR__ . '/../../config/database.php';
require_once __DIR__ . '/../../config/auth.php';

// Safe user resolution:
$user = rh_current_user($pdo);
$userId = 0;

if ($user && !empty($user['id'])) {
    $userId = (int) $user['id'];
} elseif (isset($_GET['user_id']) && filter_var($_GET['user_id'], FILTER_VALIDATE_INT)) {
    $userId = (int) $_GET['user_id'];
} else {
    // Fallback: if only one user exists in the system, default to that user
    try {
        $uStmt = $pdo->query('SELECT `id` FROM `users` ORDER BY `id` ASC LIMIT 2');
        $allUsers = $uStmt->fetchAll(PDO::FETCH_ASSOC);
        if (count($allUsers) === 1) {
            $userId = (int) $allUsers[0]['id'];
        }
    } catch (Throwable $e) {
        // ignore
    }
}

if ($userId <= 0) {
    if ($_SERVER['REQUEST_METHOD'] === 'GET' && (!isset($_GET['format']) || $_GET['format'] !== 'json')) {
        ?>
        <!DOCTYPE html>
        <html lang="ar" dir="rtl">
        <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>تسجيل الدخول مطلوب — رفيق الحفظ</title>
          <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700&display=swap" rel="stylesheet">
          <style>
            body { font-family: 'Cairo', sans-serif; background: #f8fafc; color: #1e293b; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 1.5rem; text-align: center; }
            .card { background: white; border: 1px solid #e2e8f0; border-radius: 16px; padding: 2rem; max-width: 440px; box-shadow: 0 4px 12px rgba(0,0,0,0.05); }
            a.btn { display: inline-block; background: #0f766e; color: white; padding: 0.6rem 1.4rem; border-radius: 8px; text-decoration: none; font-weight: 700; margin-top: 1rem; }
          </style>
        </head>
        <body>
          <div class="card">
            <h2>الرجاء تسجيل الدخول أولاً</h2>
            <p>يجب تسجيل الدخول بحسابك في رفيق الحفظ لتنفيذ هذا الإجراء بأمان.</p>
            <a href="../../web/index.html" class="btn">الانتقال لتسجيل الدخول ←</a>
          </div>
        </body>
        </html>
        <?php
        exit;
    }
    http_response_code(401);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['success' => false, 'error' => 'Authentication required. Please login first.']);
    exit;
}

$today = rh_today();

$rawInput = file_get_contents('php://input');
$input = is_string($rawInput) ? json_decode($rawInput, true) : null;
$targetPage = isset($_GET['page']) ? (int) $_GET['page'] : (isset($input['page']) ? (int) $input['page'] : 0);
$restoreAll = (isset($_GET['all']) && $_GET['all'] === '1') || (isset($input['all']) && $input['all'] === true);

// 1. Try to find today's Muraja'ah log
$stmt = $pdo->prepare('SELECT * FROM `daily_task_logs` WHERE `user_id` = :uid AND `task_type` = "MURAJAAH" AND `task_date` = :td ORDER BY `id` DESC LIMIT 1');
$stmt->execute([':uid' => $userId, ':td' => $today]);
$row = $stmt->fetch(PDO::FETCH_ASSOC);

// If not found for today's exact date, look for the most recent Muraja'ah task
if (!$row) {
    $stmt = $pdo->prepare('SELECT * FROM `daily_task_logs` WHERE `user_id` = :uid AND `task_type` = "MURAJAAH" ORDER BY `task_date` DESC, `id` DESC LIMIT 1');
    $stmt->execute([':uid' => $userId]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
}

$fixedPages = [];
$alreadyDone = false;
$isTaskDone = false;

if ($row) {
    $start = (int) $row['start_page'];
    $end = (int) $row['end_page'];

    $currentList = [];
    if (!empty($row['completed_pages'])) {
        $dec = json_decode((string) $row['completed_pages'], true);
        if (is_array($dec)) {
            $currentList = array_map('intval', $dec);
        }
    }

    if ($targetPage >= $start && $targetPage <= $end) {
        // Restore ONLY the specific page requested (e.g. page 151)
        if (!in_array($targetPage, $currentList, true)) {
            $currentList[] = $targetPage;
            sort($currentList);
        }
        $fixedPages = [$targetPage];
    } elseif ($restoreAll) {
        // Restore all pages in this task
        $currentList = range($start, $end);
        $fixedPages = $currentList;
    } else {
        // Default: only restore the locked Fajr slot pages, keeping future prayer pages untouched
        $totalPages = $end - $start + 1;
        $fajrCount = (int) ceil($totalPages / 5);
        $fajrEnd = min($end, $start + $fajrCount - 1);
        for ($p = $start; $p <= $fajrEnd; $p++) {
            if (!in_array($p, $currentList, true)) {
                $currentList[] = $p;
                $fixedPages[] = $p;
            }
        }
        sort($currentList);
    }

    $allPagesInRange = range($start, $end);
    $isTaskDone = (count(array_intersect($allPagesInRange, $currentList)) === count($allPagesInRange));
    $compJson = json_encode(array_values($currentList));

    // Note: daily_task_logs has no updated_at column
    $updateStmt = $pdo->prepare('UPDATE `daily_task_logs` SET `completed_pages` = :cp, `is_completed` = :done WHERE `id` = :id');
    $updateStmt->execute([
        ':cp'   => $compJson,
        ':done' => $isTaskDone ? 1 : 0,
        ':id'   => $row['id']
    ]);
} else {
    $alreadyDone = true;
}

// Return response
$isJson = (isset($_SERVER['HTTP_ACCEPT']) && strpos($_SERVER['HTTP_ACCEPT'], 'application/json') !== false)
       || (isset($_SERVER['CONTENT_TYPE']) && strpos($_SERVER['CONTENT_TYPE'], 'application/json') !== false)
       || (isset($_GET['format']) && $_GET['format'] === 'json');

if ($isJson) {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode([
        'success'      => true,
        'message_ar'   => 'تم إصلاح وتأكيد إتمام صفحة المراجعة بنجاح ✓',
        'message_en'   => 'Muraja\'ah page has been successfully restored and saved ✓',
        'fixed_pages'  => $fixedPages,
        'is_completed' => $isTaskDone,
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

// Beautiful HTML confirmation page for browser visits
?>
<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>إصلاح ورد اليوم — رفيق الحفظ</title>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet">
  <style>
    body {
      font-family: 'Cairo', system-ui, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      padding: 1.5rem;
    }
    .card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 18px;
      padding: 2.5rem 2rem;
      max-width: 520px;
      width: 100%;
      text-align: center;
      box-shadow: 0 10px 25px rgba(0,0,0,0.06);
    }
    .icon {
      width: 72px;
      height: 72px;
      border-radius: 50%;
      background: #ecfdf5;
      color: #059669;
      font-size: 2.4rem;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto 1.25rem;
    }
    h1 {
      font-size: 1.4rem;
      font-weight: 800;
      margin: 0 0 0.75rem;
      color: #0f172a;
    }
    p {
      color: #475569;
      font-size: 0.98rem;
      line-height: 1.7;
      margin: 0 0 1.75rem;
    }
    .btn {
      display: inline-block;
      background: #0f766e;
      color: #ffffff;
      text-decoration: none;
      font-weight: 700;
      padding: 0.75rem 1.75rem;
      border-radius: 10px;
      transition: background 0.2s ease;
    }
    .btn:hover {
      background: #115e59;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">✓</div>
    <h1>تم إصلاح ورد المراجعة بنجاح!</h1>
    <p>
      <?= !empty($fixedPages) ? 'تمت استعادة وتسجيل الصفحة (' . implode('، ', $fixedPages) . ') كمنجزة بنجاح.' : 'صفحات الورد مسجلة كمنجزة بالفعل.' ?>
      <br>
      <strong>لن يتم احتساب أي تفريط عليك مطلقاً بفضل الله.</strong>
    </p>
    <a href="../../web/dashboard.html" class="btn">العودة لدفتر اليوم ←</a>
  </div>
</body>
</html>
