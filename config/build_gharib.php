<?php
declare(strict_types=1);

/**
 * Rafeequl Hifz - Build the Gharib al-Quran (تفسير غريب القرآن لابن قتيبة) catalog.
 *
 * Source: OpenITI Shamela_0003259
 * Output: web/data/gharib/catalog.json
 *
 * CLI only:
 *   php config/build_gharib.php
 *   php config/build_gharib.php --source=C:\path\ibn_qutaybah_raw.txt
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    echo "This build script is CLI-only.\n";
    exit;
}

const GHARIB_SOURCE_URL = 'https://raw.githubusercontent.com/OpenITI/0300AH/master/data/0276IbnQutaybaDinawari/0276IbnQutaybaDinawari.GharibQuran/0276IbnQutaybaDinawari.GharibQuran.Shamela0003259-ara1';

$root = dirname(__DIR__);
$pagesFile = $root . '/web/js/madinah_page_verses.json';
$metaPagesFile = $root . '/api/data/madinah_pages.json';
$outDir = $root . '/web/data/gharib';
$source = GHARIB_SOURCE_URL;

foreach (array_slice($argv, 1) as $arg) {
    if (str_starts_with($arg, '--source=')) {
        $source = substr($arg, 9);
    } elseif (str_starts_with($arg, '--out=')) {
        $outDir = substr($arg, 6);
    }
}

function normAr(string $s): string
{
    $s = preg_replace('/[\x{0610}-\x{061A}\x{064B}-\x{065F}\x{0670}\x{06D6}-\x{06ED}\x{0640}]/u', '', $s);
    $s = str_replace(['أ', 'إ', 'آ', 'ٱ'], 'ا', $s);
    $s = str_replace('ى', 'ي', $s);
    $s = str_replace('ة', 'ه', $s);
    $s = preg_replace('/\s+/u', ' ', trim($s));
    return $s;
}

function cleanEntryText(string $s): string
{
    $s = preg_replace('/PageV\d+P\d+/u', ' ', $s);
    $s = preg_replace('/ms\d+/u', ' ', $s);
    $s = preg_replace('/\(\d+\)/u', ' ', $s);
    $s = str_replace(['[', ']', '* * *', '</span>'], [' ', ' ', ' ', ' '], $s);
    $s = preg_replace('/\s+/u', ' ', trim($s));
    $s = preg_replace('/\s+([،؛:.؟!])/u', '$1', $s);
    return trim($s, " \t\n\r\0\x0B.");
}

// Build page -> juz map and (surah, ayah) -> page map
$pagesRaw = json_decode((string) file_get_contents($pagesFile), true);
$metaPagesRaw = json_decode((string) file_get_contents($metaPagesFile), true);
$pageJuz = [];
if (is_array($metaPagesRaw)) {
    foreach ($metaPagesRaw as $row) {
        if (isset($row['page'], $row['juz'])) {
            $pageJuz[(int) $row['page']] = (int) $row['juz'];
        }
    }
}

$ayahPageMap = [];
$pageList = is_array($pagesRaw['pages'] ?? null) ? $pagesRaw['pages'] : $pagesRaw;
foreach ($pageList as $idx => $sections) {
    $pageNum = $idx + 1;
    if (!is_array($sections)) continue;
    foreach ($sections as $sec) {
        if (!is_array($sec) || count($sec) < 3) continue;
        $sId = (int) $sec[0];
        $fromA = (int) $sec[1];
        $toA = (int) $sec[2];
        for ($a = $fromA; $a <= $toA; $a++) {
            $ayahPageMap[$sId . ':' . $a] = $pageNum;
        }
    }
}

// Standard 114 surah names + classical aliases
$surahNames = [
    1 => 'الفاتحة', 2 => 'البقرة', 3 => 'آل عمران', 4 => 'النساء', 5 => 'المائدة',
    6 => 'الأنعام', 7 => 'الأعراف', 8 => 'الأنفال', 9 => 'التوبة', 10 => 'يونس',
    11 => 'هود', 12 => 'يوسف', 13 => 'الرعد', 14 => 'إبراهيم', 15 => 'الحجر',
    16 => 'النحل', 17 => 'الإسراء', 18 => 'الكهف', 19 => 'مريم', 20 => 'طه',
    21 => 'الأنبياء', 22 => 'الحج', 23 => 'المؤمنون', 24 => 'النور', 25 => 'الفرقان',
    26 => 'الشعراء', 27 => 'النمل', 28 => 'القصص', 29 => 'العنكبوت', 30 => 'الروم',
    31 => 'لقمان', 32 => 'السجدة', 33 => 'الأحزاب', 34 => 'سبأ', 35 => 'فاطر',
    36 => 'يس', 37 => 'الصافات', 38 => 'ص', 39 => 'الزمر', 40 => 'غافر',
    41 => 'فصلت', 42 => 'الشورى', 43 => 'الزخرف', 44 => 'الدخان', 45 => 'الجاثية',
    46 => 'الأحقاف', 47 => 'محمد', 48 => 'الفتح', 49 => 'الحجرات', 50 => 'ق',
    51 => 'الذاريات', 52 => 'الطور', 53 => 'النجم', 54 => 'القمر', 55 => 'الرحمن',
    56 => 'الواقعة', 57 => 'الحديد', 58 => 'المجادلة', 59 => 'الحشر', 60 => 'الممتحنة',
    61 => 'الصف', 62 => 'الجمعة', 63 => 'المنافقون', 64 => 'التغابن', 65 => 'الطلاق',
    66 => 'التحريم', 67 => 'الملك', 68 => 'القلم', 69 => 'الحاقة', 70 => 'المعارج',
    71 => 'نوح', 72 => 'الجن', 73 => 'المزمل', 74 => 'المدثر', 75 => 'القيامة',
    76 => 'الإنسان', 77 => 'المرسلات', 78 => 'النبأ', 79 => 'النازعات', 80 => 'عبس',
    81 => 'التكوير', 82 => 'الانفطار', 83 => 'المطففين', 84 => 'الانشقاق', 85 => 'البروج',
    86 => 'الطارق', 87 => 'الأعلى', 88 => 'الغاشية', 89 => 'الفجر', 90 => 'البلد',
    91 => 'الشمس', 92 => 'الليل', 93 => 'الضحى', 94 => 'الشرح', 95 => 'التين',
    96 => 'العلق', 97 => 'القدر', 98 => 'البينة', 99 => 'الزلزلة', 100 => 'العاديات',
    101 => 'القارعة', 102 => 'التكاثر', 103 => 'العصر', 104 => 'الهمزة', 105 => 'الفيل',
    106 => 'قريش', 107 => 'الماعون', 108 => 'الكوثر', 109 => 'الكافرون', 110 => 'النصر',
    111 => 'المسد', 112 => 'الإخلاص', 113 => 'الفلق', 114 => 'الناس',
];

$surahLookup = [];
foreach ($surahNames as $id => $name) {
    $surahLookup[normAr($name)] = $id;
}
$aliases = [
    'الحمد' => 1, 'بني اسرائيل' => 17, 'الملائكه' => 35, 'المؤمن' => 40,
    'حم السجده' => 41, 'الشريعه' => 45, 'القتال' => 47, 'اقتربت' => 54,
    'تبارك' => 67, 'ن' => 68, 'سال سائل' => 70, 'هل اتي' => 76,
    'عم يتساءلون' => 78, 'التطفيف' => 83, 'الم نشرح' => 94, 'اقرا' => 96,
    'لم يكن' => 98, 'ارايت' => 107, 'اللهب' => 111, 'تبت' => 111, 'قل هو الله احد' => 112,
];
foreach ($aliases as $al => $id) {
    $surahLookup[normAr($al)] = $id;
}

if (is_file($source)) {
    $rawText = (string) file_get_contents($source);
} else {
    $ctx = stream_context_create(['http' => ['timeout' => 30, 'user_agent' => 'RafeequlHifz/1.0']]);
    $rawText = @file_get_contents($source, false, $ctx);
    if (!is_string($rawText) || $rawText === '') {
        fwrite(STDERR, "Failed to load source from: {$source}\n");
        exit(1);
    }
}

$lines = preg_split("/\r\n|\n|\r/", $rawText);
$inSurahs = false;
$currentSurah = 0;
$currentAyah = 1;
$blocks = [];
$curBlockLines = [];

$flushBlock = function () use (&$blocks, &$curBlockLines, &$currentSurah, &$currentAyah) {
    if ($currentSurah >= 1 && $curBlockLines) {
        $joined = '';
        foreach ($curBlockLines as $ln) {
            $ln = ltrim($ln);
            if (str_starts_with($ln, '~~')) {
                $joined .= ' ' . substr($ln, 2);
            } elseif (str_starts_with($ln, '# ')) {
                $joined .= ' ' . substr($ln, 2);
            } else {
                $joined .= ' ' . $ln;
            }
        }
        $blocks[] = [
            'surah' => $currentSurah,
            'ayah'  => $currentAyah,
            'raw'   => trim($joined),
        ];
    }
    $curBlockLines = [];
};

foreach ($lines as $line) {
    $trimmed = trim($line);
    if (preg_match('/^###\s*\|\s*(.+)$/u', $trimmed, $m)) {
        $heading = trim($m[1]);
        if (str_starts_with($heading, 'سورة')) {
            $flushBlock();
            $sTitle = trim(preg_replace('/^سورة\s+/u', '', $heading));
            $sKey = normAr($sTitle);
            if (isset($surahLookup[$sKey])) {
                $currentSurah = $surahLookup[$sKey];
                $currentAyah = 1;
                $inSurahs = true;
            }
            continue;
        }
        if ($inSurahs && preg_match('/^(\d+)/u', $heading, $am)) {
            $flushBlock();
            $currentAyah = max(1, (int) $am[1]);
            continue;
        }
        continue;
    }
    if ($inSurahs) {
        if ($trimmed === '# {تم الكتاب بحمد الله تعالى}' || str_contains($trimmed, '{تم الكتاب')) {
            $flushBlock();
            break;
        }
        $curBlockLines[] = $trimmed;
    }
}
$flushBlock();

$words = [];
$seenKeys = [];
$orderIndex = 0;

foreach ($blocks as $blk) {
    $surah = $blk['surah'];
    $ayah = $blk['ayah'];
    $raw = $blk['raw'];
    if ($raw === '') continue;

    // Split by {word} markers
    $parts = preg_split('/(\{[^}]+\})/u', $raw, -1, PREG_SPLIT_DELIM_CAPTURE | PREG_SPLIT_NO_EMPTY);
    if (!$parts) continue;

    $pendingWord = null;
    $pendingMeaning = '';

    $pushEntry = function (?string $w, string $m) use (&$words, &$seenKeys, &$orderIndex, $surah, $ayah, $ayahPageMap) {
        if ($w === null) return;
        $wClean = cleanEntryText($w);
        $mClean = cleanEntryText($m);
        // Strip leading punctuation/conjunctions from meaning (UTF-8 safe)
        $mClean = (string) preg_replace('/^[\s:؛،.\-]+/u', '', $mClean);
        if ($wClean === '' || mb_strlen($mClean, 'UTF-8') < 2) return;
        // Skip very long tangent stories (> 600 chars) or keep concise
        if (mb_strlen($mClean, 'UTF-8') > 650) {
            $mClean = mb_substr($mClean, 0, 647, 'UTF-8') . '...';
        }
        $page = $ayahPageMap[$surah . ':' . $ayah] ?? ($ayahPageMap[$surah . ':1'] ?? 1);
        $baseKey = sha1($surah . ':' . $ayah . ':' . $wClean);
        if (isset($seenKeys[$baseKey])) return;
        $seenKeys[$baseKey] = true;

        $orderIndex++;
        $words[] = [
            'order_index' => $orderIndex,
            'key'         => $baseKey,
            'surah'       => $surah,
            'ayah'        => $ayah,
            'page'        => $page,
            'text'        => $wClean,
            'meaning'     => $mClean,
            'book'        => 'غريب القرآن لابن قتيبة',
        ];
    };

    foreach ($parts as $part) {
        $pTrim = trim($part);
        if (preg_match('/^\{([^}]+)\}$/u', $pTrim, $wm)) {
            $nextWord = trim($wm[1]);
            // If previous word had a meaning, flush it; if it had NO meaning,
            // it might be two quoted phrases in a row, so only flush if meaning non-empty.
            if ($pendingWord !== null && trim($pendingMeaning) !== '') {
                $pushEntry($pendingWord, $pendingMeaning);
                $pendingWord = $nextWord;
                $pendingMeaning = '';
            } elseif ($pendingWord === null) {
                $pendingWord = $nextWord;
                $pendingMeaning = '';
            } else {
                // Previous phrase had no explanation yet; keep the new phrase
                $pendingWord = $nextWord;
            }
        } else {
            if ($pendingWord !== null) {
                $pendingMeaning .= ' ' . $pTrim;
            }
        }
    }
    $pushEntry($pendingWord, $pendingMeaning);
}

if (!is_dir($outDir)) {
    mkdir($outDir, 0775, true);
}

$catalog = [
    'meta' => [
        'book'        => 'غريب القرآن لابن قتيبة',
        'author'      => 'أبو محمد عبد الله بن مسلم بن قتيبة الدينوري (ت ٢٧٦هـ)',
        'total_words' => count($words),
        'page_juz'    => $pageJuz,
    ],
    'words' => $words,
];

$outFile = $outDir . '/catalog.json';
$json = json_encode($catalog, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
if ($json === false) {
    fwrite(STDERR, 'JSON encode failed: ' . json_last_error_msg() . "\n");
    exit(1);
}
file_put_contents($outFile, $json);

echo "Built Gharib al-Quran catalog: " . count($words) . " entries -> {$outFile} (" . strlen($json) . " bytes)\n";
