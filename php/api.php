<?php
declare(strict_types=1);

/**
 * Waypost Walking Group — Drop-in PHP 8+ JSON File Backend
 *
 * Stores walks, GPX routes, and members in JSON files inside ./data/
 * using atomic writes with exclusive file locking (flock).
 *
 * Set ADMIN_PASSCODE in the server environment, or claim an admin password
 * once on first run via POST /api/admin/setup.
 */

@ini_set('display_errors', '0');
error_reporting(E_ALL);

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');

const ALLOWED_FILES = ['walks.json', 'routes.json', 'members.json', 'admin.json', 'sessions.json', 'mail.json'];
const SEED_FILES = ['walks.json', 'routes.json', 'members.json'];
const DIFFICULTIES = ['Easy', 'Moderate', 'Strenuous'];
const SESSION_TTL_SECONDS = 43200; // 12 hours

function respond(int $status, mixed $payload): never
{
    if (!headers_sent()) {
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
    }
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

set_exception_handler(static function (Throwable $e): never {
    error_log('Waypost API error: ' . $e->getMessage());
    respond(500, ['error' => 'Server storage error. Check PHP directory permissions for php/data/.']);
});

$dataDir = __DIR__ . '/data';
if (!is_dir($dataDir) && !@mkdir($dataDir, 0750, true) && !is_dir($dataDir)) {
    respond(500, ['error' => 'Could not create server storage directory php/data/. Ensure php/ is writable by PHP.']);
}
$resolvedDataDir = realpath($dataDir);
if ($resolvedDataDir === false) {
    respond(500, ['error' => 'Could not resolve server storage directory php/data/.']);
}
$dataDir = $resolvedDataDir;
$seedDir = realpath(__DIR__ . '/seed') ?: '';

function resolveDataFile(string $baseDir, string $fileName): string
{
    if (!in_array($fileName, ALLOWED_FILES, true)) {
        respond(500, ['error' => 'Invalid data file reference.']);
    }
    $target = $baseDir . DIRECTORY_SEPARATOR . $fileName;
    if (dirname($target) !== $baseDir) {
        respond(500, ['error' => 'Invalid storage path.']);
    }
    return $target;
}

function readJson(string $baseDir, string $fileName, mixed $fallback): mixed
{
    $file = resolveDataFile($baseDir, $fileName);
    if (!is_file($file)) {
        return $fallback;
    }
    $handle = fopen($file, 'rb');
    if ($handle === false) {
        return $fallback;
    }
    flock($handle, LOCK_SH);
    $raw = stream_get_contents($handle);
    flock($handle, LOCK_UN);
    fclose($handle);

    if ($raw === false || trim($raw) === '') {
        return $fallback;
    }
    $decoded = json_decode($raw, true);
    return json_last_error() === JSON_ERROR_NONE ? $decoded : $fallback;
}

function writeJsonAtomic(string $baseDir, string $fileName, mixed $data): void
{
    $target = resolveDataFile($baseDir, $fileName);
    $lockFile = $baseDir . DIRECTORY_SEPARATOR . '.write.lock';
    $lock = fopen($lockFile, 'c+');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        respond(500, ['error' => 'Unable to acquire file lock.']);
    }

    try {
        $tmp = $target . '.' . getmypid() . '.' . bin2hex(random_bytes(4)) . '.tmp';
        $encoded = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if ($encoded === false || file_put_contents($tmp, $encoded, LOCK_EX) === false) {
            throw new RuntimeException('Write failed');
        }
        rename($tmp, $target);
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function readBody(): array
{
    $raw = file_get_contents('php://input');
    if ($raw === false || strlen($raw) > 2 * 1024 * 1024) {
        respond(400, ['error' => 'Request body too large or unreadable.']);
    }
    if (trim($raw) === '') {
        return [];
    }
    $decoded = json_decode($raw, true);
    if (!is_array($decoded)) {
        respond(400, ['error' => 'Invalid JSON body.']);
    }
    return $decoded;
}

function cleanStr(mixed $val, int $max): string
{
    if (!is_string($val)) {
        return '';
    }
    $trimmed = trim($val);
    return function_exists('mb_substr') ? mb_substr($trimmed, 0, $max, 'UTF-8') : substr($trimmed, 0, $max);
}

function validId(string $id): bool
{
    return (bool) preg_match('/^[a-zA-Z0-9_-]{1,48}$/', $id);
}

function getBearerToken(): string
{
    $auth = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
    if ($auth === '' && function_exists('getallheaders')) {
        $headers = getallheaders();
        foreach ($headers as $key => $value) {
            if (strcasecmp((string) $key, 'Authorization') === 0) {
                $auth = (string) $value;
                break;
            }
        }
    }
    if (str_starts_with($auth, 'Bearer ')) {
        return trim(substr($auth, 7));
    }
    return '';
}

function getSession(string $baseDir): ?array
{
    $token = getBearerToken();
    if ($token === '') {
        return null;
    }
    $sessions = readJson($baseDir, 'sessions.json', []);
    if (!is_array($sessions)) {
        return null;
    }
    $now = time();
    $tokenHash = hash('sha256', $token);
    foreach ($sessions as $storedHash => $entry) {
        if (!hash_equals((string) $storedHash, $tokenHash)) {
            continue;
        }
        // Backwards compatibility with older numeric timestamp sessions (admin only)
        if (is_int($entry) || is_float($entry)) {
            return $entry >= $now ? ['role' => 'admin', 'expiresAt' => (int) $entry] : null;
        }
        if (is_array($entry) && ($entry['expiresAt'] ?? 0) >= $now) {
            return [
                'role' => ($entry['role'] ?? 'admin') === 'member' ? 'member' : 'admin',
                'memberId' => (string) ($entry['memberId'] ?? ''),
                'memberName' => (string) ($entry['memberName'] ?? ''),
                'expiresAt' => (int) $entry['expiresAt'],
            ];
        }
    }
    return null;
}

function isAuthenticated(string $baseDir): bool
{
    $session = getSession($baseDir);
    return $session !== null && $session['role'] === 'admin';
}

function requireAdmin(string $baseDir): void
{
    if (!isAuthenticated($baseDir)) {
        respond(401, ['error' => 'Admin sign-in required.']);
    }
}

function requireAnySession(string $baseDir): array
{
    $session = getSession($baseDir);
    if ($session === null) {
        respond(401, ['error' => 'Please sign in with your email and member ID (or as Admin).']);
    }
    return $session;
}

function issueSession(string $baseDir, string $role = 'admin', ?array $member = null): string
{
    $token = bin2hex(random_bytes(32));
    $sessions = readJson($baseDir, 'sessions.json', []);
    $now = time();
    $cleaned = [];
    if (is_array($sessions)) {
        foreach ($sessions as $hash => $entry) {
            $exp = is_array($entry) ? (int) ($entry['expiresAt'] ?? 0) : (int) $entry;
            if ($exp >= $now) {
                $cleaned[$hash] = $entry;
            }
        }
    }
    $record = [
        'role' => $role === 'member' ? 'member' : 'admin',
        'expiresAt' => $now + SESSION_TTL_SECONDS,
    ];
    if ($member !== null) {
        $record['memberId'] = (string) ($member['id'] ?? '');
        $record['memberName'] = (string) ($member['name'] ?? '');
    }
    $cleaned[hash('sha256', $token)] = $record;
    writeJsonAtomic($baseDir, 'sessions.json', $cleaned);
    return $token;
}

function canManageWalk(array $actor, array $walk): bool
{
    if (($actor['role'] ?? '') === 'admin') {
        return true;
    }
    if (($actor['role'] ?? '') !== 'member') {
        return false;
    }
    $actorId = (string) ($actor['memberId'] ?? '');
    $actorName = strtolower(trim((string) ($actor['memberName'] ?? '')));
    if ($actorId !== '' && isset($walk['createdById']) && (string) $walk['createdById'] === $actorId) {
        return true;
    }
    if ($actorName === '') {
        return false;
    }
    return strtolower(trim((string) ($walk['createdBy'] ?? ''))) === $actorName
        || strtolower(trim((string) ($walk['leader'] ?? ''))) === $actorName;
}

function canManageRoute(array $actor, array $route): bool
{
    if (($actor['role'] ?? '') === 'admin') {
        return true;
    }
    if (($actor['role'] ?? '') !== 'member') {
        return false;
    }
    $actorId = (string) ($actor['memberId'] ?? '');
    $actorName = strtolower(trim((string) ($actor['memberName'] ?? '')));
    if ($actorId !== '' && isset($route['uploadedById']) && (string) $route['uploadedById'] === $actorId) {
        return true;
    }
    if ($actorName === '') {
        return false;
    }
    return strtolower(trim((string) ($route['uploadedBy'] ?? ''))) === $actorName;
}

function normalizeWalk(array $walk): array
{
    $walk['status'] = (($walk['status'] ?? 'scheduled') === 'cancelled') ? 'cancelled' : 'scheduled';
    $walk['comments'] = is_array($walk['comments'] ?? null) ? array_values($walk['comments']) : [];
    $walk['history'] = is_array($walk['history'] ?? null) ? array_values($walk['history']) : [];
    return $walk;
}

function cleanCommentBody($value, int $maxLen = 1000): string
{
    if (!is_string($value)) {
        return '';
    }
    $text = str_replace(["\r\n", "\r"], "\n", $value);
    $text = (string) preg_replace('/[\x00-\x09\x0B-\x1F\x7F]/', '', $text);
    $text = trim($text);
    return function_exists('mb_substr') ? mb_substr($text, 0, $maxLen) : substr($text, 0, $maxLen);
}

function stripHeaderBreaks(string $val): string
{
    return trim((string) preg_replace('/[\r\n\0]+/', ' ', $val));
}

function truncateChangeVal(string $val, int $maxLen = 120): string
{
    $cleaned = trim($val);
    if ($cleaned === '') {
        return '(none)';
    }
    if (strlen($cleaned) > $maxLen) {
        return substr($cleaned, 0, $maxLen - 1) . '…';
    }
    return $cleaned;
}

function computeWalkChanges(array $prev, array $next, array $routes): array
{
    $changes = [];
    $routeName = static function (?string $id) use ($routes): string {
        if ($id === null || $id === '') {
            return '(none)';
        }
        foreach ($routes as $r) {
            if (($r['id'] ?? '') === $id) {
                return (string) ($r['name'] ?? $id);
            }
        }
        return $id;
    };
    $pushIfChanged = static function (string $field, string $label, string $fromVal, string $toVal) use (&$changes): void {
        if ($fromVal !== $toVal) {
            $changes[] = [
                'field' => $field,
                'label' => $label,
                'from' => truncateChangeVal($fromVal),
                'to' => truncateChangeVal($toVal),
            ];
        }
    };

    $prevStatus = (($prev['status'] ?? 'scheduled') === 'cancelled') ? 'cancelled' : 'scheduled';
    $nextStatus = (($next['status'] ?? 'scheduled') === 'cancelled') ? 'cancelled' : 'scheduled';
    $pushIfChanged('status', 'Status', $prevStatus, $nextStatus);
    $pushIfChanged('title', 'Title', (string) ($prev['title'] ?? ''), (string) ($next['title'] ?? ''));
    $pushIfChanged('date', 'Date', (string) ($prev['date'] ?? ''), (string) ($next['date'] ?? ''));
    $pushIfChanged('time', 'Start time', (string) ($prev['time'] ?? ''), (string) ($next['time'] ?? ''));
    $pushIfChanged('leader', 'Leader', (string) ($prev['leader'] ?? ''), (string) ($next['leader'] ?? ''));
    $pushIfChanged('difficulty', 'Difficulty', (string) ($prev['difficulty'] ?? ''), (string) ($next['difficulty'] ?? ''));
    $pushIfChanged('locationName', 'Location', (string) ($prev['locationName'] ?? ''), (string) ($next['locationName'] ?? ''));
    $pushIfChanged('meetingPoint', 'Meeting point', (string) ($prev['meetingPoint'] ?? ''), (string) ($next['meetingPoint'] ?? ''));

    $pLat = (float) (($prev['coordinates']['lat'] ?? 0));
    $pLng = (float) (($prev['coordinates']['lng'] ?? 0));
    $nLat = (float) (($next['coordinates']['lat'] ?? 0));
    $nLng = (float) (($next['coordinates']['lng'] ?? 0));
    if (abs($pLat - $nLat) > 0.00001 || abs($pLng - $nLng) > 0.00001) {
        $pushIfChanged(
            'coordinates',
            'Start pin',
            sprintf('%.5f, %.5f', $pLat, $pLng),
            sprintf('%.5f, %.5f', $nLat, $nLng)
        );
    }

    if ((float) ($prev['distanceKm'] ?? 0) !== (float) ($next['distanceKm'] ?? 0)) {
        $pushIfChanged('distanceKm', 'Distance', ((string) ($prev['distanceKm'] ?? 0)) . ' km', ((string) ($next['distanceKm'] ?? 0)) . ' km');
    }
    if ((float) ($prev['elevationGainM'] ?? 0) !== (float) ($next['elevationGainM'] ?? 0)) {
        $pushIfChanged('elevationGainM', 'Elevation gain', ((string) ($prev['elevationGainM'] ?? 0)) . ' m', ((string) ($next['elevationGainM'] ?? 0)) . ' m');
    }
    $pushIfChanged('description', 'Description', (string) ($prev['description'] ?? ''), (string) ($next['description'] ?? ''));
    $pushIfChanged('routeId', 'GPX route', $routeName($prev['routeId'] ?? null), $routeName($next['routeId'] ?? null));
    $pushIfChanged('statusNote', 'Status note', (string) ($prev['statusNote'] ?? ''), (string) ($next['statusNote'] ?? ''));

    return $changes;
}

function buildWalkHistoryEntry(
    array $actor,
    string $type,
    string $summary,
    string $note = '',
    array $changes = [],
    int $notifiedCount = 0,
    bool $emailRequested = false
): array {
    $actorName = ($actor['role'] ?? '') === 'admin'
        ? 'Admin'
        : (trim((string) ($actor['memberName'] ?? '')) ?: 'Member');
    $entry = [
        'id' => 'hist-' . (string) round(microtime(true) * 1000) . '-' . bin2hex(random_bytes(3)),
        'type' => $type,
        'actorName' => $actorName,
        'at' => gmdate('c'),
        'summary' => $summary,
    ];
    if (($actor['role'] ?? '') === 'member' && ($actor['memberId'] ?? '') !== '') {
        $entry['actorId'] = (string) $actor['memberId'];
    }
    if (($actor['role'] ?? '') === 'admin') {
        $entry['isAdmin'] = true;
    }
    if ($note !== '') {
        $entry['note'] = $note;
    }
    if (count($changes) > 0) {
        $entry['changes'] = $changes;
    }
    if ($notifiedCount > 0) {
        $entry['notifiedCount'] = $notifiedCount;
    }
    if ($emailRequested) {
        $entry['emailRequested'] = true;
    }
    return $entry;
}

function resolveDefaultMailDomain(): string
{
    $rawHost = strtolower(stripHeaderBreaks((string) ($_SERVER['HTTP_HOST'] ?? 'artificialfiretiger.com')));
    $hostOnly = (string) preg_replace('/:\d+$/', '', $rawHost);
    $hostNoWww = (string) preg_replace('/^www\./', '', $hostOnly);
    if (preg_match('/^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/', $hostNoWww)) {
        return $hostNoWww;
    }
    return 'artificialfiretiger.com';
}

function sanitizeSmtpHost(mixed $raw): string
{
    if (!is_string($raw)) {
        return '';
    }
    $host = strtolower(stripHeaderBreaks($raw));
    $host = (string) preg_replace('#^https?://#', '', $host);
    $host = explode('/', $host)[0] ?? '';
    $host = (string) preg_replace('/:\d+$/', '', trim($host));
    if ($host === '' || filter_var($host, FILTER_VALIDATE_IP) !== false) {
        return '';
    }
    if (!preg_match('/^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/', $host)) {
        return '';
    }
    if ($host === 'localhost' || str_ends_with($host, '.localhost') || str_ends_with($host, '.local') || str_ends_with($host, '.internal')) {
        return '';
    }
    return $host;
}

function sanitizeMailAddress(mixed $raw): string
{
    if (!is_string($raw)) {
        return '';
    }
    $addr = strtolower(stripHeaderBreaks($raw));
    return filter_var($addr, FILTER_VALIDATE_EMAIL) !== false ? $addr : '';
}

function getStoredMailConfig(string $baseDir): array
{
    $defaultDomain = resolveDefaultMailDomain();
    $defaultFrom = 'noreply@' . $defaultDomain;
    $saved = readJson($baseDir, 'mail.json', []);
    if (!is_array($saved)) {
        $saved = [];
    }
    $port = (int) ($saved['port'] ?? 465);
    if (!in_array($port, [25, 465, 587, 2525], true)) {
        $port = 465;
    }
    $secure = (string) ($saved['secure'] ?? ($port === 465 ? 'tls' : 'starttls'));
    if (!in_array($secure, ['tls', 'starttls', 'none'], true)) {
        $secure = $port === 465 ? 'tls' : 'starttls';
    }
    $user = stripHeaderBreaks((string) ($saved['user'] ?? ''));
    return [
        'enabled' => !empty($saved['enabled']),
        'host' => sanitizeSmtpHost($saved['host'] ?? ''),
        'port' => $port,
        'secure' => $secure,
        'user' => $user,
        'password' => is_string($saved['password'] ?? null) ? $saved['password'] : '',
        'fromAddress' => sanitizeMailAddress($saved['fromAddress'] ?? '') ?: (sanitizeMailAddress($user) ?: $defaultFrom),
        'fromName' => stripHeaderBreaks((string) ($saved['fromName'] ?? '')) ?: 'Waypost Walking Group',
        'replyTo' => sanitizeMailAddress($saved['replyTo'] ?? ''),
    ];
}

function getEffectiveMailConfig(string $baseDir): array
{
    $defaultDomain = resolveDefaultMailDomain();
    $defaultFrom = 'noreply@' . $defaultDomain;
    $envHost = sanitizeSmtpHost(getenv('SMTP_HOST') ?: '');
    if ($envHost !== '') {
        $port = (int) (getenv('SMTP_PORT') ?: 465);
        if (!in_array($port, [25, 465, 587, 2525], true)) {
            $port = 465;
        }
        $secure = strtolower(trim((string) (getenv('SMTP_SECURE') ?: ($port === 465 ? 'tls' : 'starttls'))));
        if (!in_array($secure, ['tls', 'starttls', 'none'], true)) {
            $secure = $port === 465 ? 'tls' : 'starttls';
        }
        $user = stripHeaderBreaks((string) (getenv('SMTP_USER') ?: ''));
        $fromEnv = sanitizeMailAddress(getenv('SMTP_FROM') ?: '');
        $fromFallback = sanitizeMailAddress($user) ?: $defaultFrom;
        return [
            'mode' => 'smtp',
            'envOverride' => true,
            'smtp' => [
                'enabled' => true,
                'host' => $envHost,
                'port' => $port,
                'secure' => $secure,
                'user' => $user,
                'password' => (string) (getenv('SMTP_PASS') ?: ''),
                'fromAddress' => $fromEnv ?: $fromFallback,
                'fromName' => stripHeaderBreaks((string) (getenv('SMTP_FROM_NAME') ?: '')) ?: 'Waypost Walking Group',
                'replyTo' => sanitizeMailAddress(getenv('MAIL_REPLY_TO') ?: ''),
            ],
        ];
    }

    $stored = getStoredMailConfig($baseDir);
    $smtpActive = $stored['enabled'] && $stored['host'] !== '';
    return [
        'mode' => $smtpActive ? 'smtp' : 'php-mail',
        'envOverride' => false,
        'smtp' => $stored,
    ];
}

function formatMailConfigView(array $effective): array
{
    $s = $effective['smtp'];
    return [
        'mode' => $effective['mode'],
        'envOverride' => (bool) $effective['envOverride'],
        'smtp' => [
            'enabled' => (bool) $s['enabled'],
            'host' => (string) $s['host'],
            'port' => (int) $s['port'],
            'secure' => (string) $s['secure'],
            'user' => (string) $s['user'],
            'hasPassword' => ($s['password'] ?? '') !== '',
            'fromAddress' => (string) $s['fromAddress'],
            'fromName' => (string) $s['fromName'],
            'replyTo' => (string) $s['replyTo'],
        ],
    ];
}

function encodeMimeHeaderValue(string $value): string
{
    $clean = stripHeaderBreaks($value);
    if ($clean === '') {
        return '';
    }
    if (preg_match('/[^\x20-\x7E]/', $clean)) {
        return '=?UTF-8?B?' . base64_encode($clean) . '?=';
    }
    return $clean;
}

function smtpReadReply($fp): array
{
    $lines = [];
    $code = 0;
    while (!feof($fp)) {
        $line = fgets($fp, 1024);
        if ($line === false) {
            break;
        }
        $trimmed = rtrim($line, "\r\n");
        $lines[] = $trimmed;
        if (preg_match('/^(\d{3})([ -])(.*)$/', $trimmed, $m)) {
            $code = (int) $m[1];
            if ($m[2] === ' ') {
                break;
            }
        } else {
            break;
        }
    }
    return ['code' => $code, 'text' => implode(' | ', $lines)];
}

function smtpExpect($fp, array $expectedCodes): array
{
    $reply = smtpReadReply($fp);
    if (!in_array($reply['code'], $expectedCodes, true)) {
        return ['ok' => false, 'code' => $reply['code'], 'text' => $reply['text'] ?: 'No response from SMTP server'];
    }
    return ['ok' => true, 'code' => $reply['code'], 'text' => $reply['text']];
}

function smtpWriteCommand($fp, string $cmd, array $expectedCodes): array
{
    if (@fwrite($fp, $cmd . "\r\n") === false) {
        return ['ok' => false, 'code' => 0, 'text' => 'Failed writing to SMTP connection'];
    }
    return smtpExpect($fp, $expectedCodes);
}

function sendSingleEmailViaSmtp(array $smtpCfg, string $toAddr, array $bccList, string $subject, string $bodyText): array
{
    $host = (string) ($smtpCfg['host'] ?? '');
    $port = (int) ($smtpCfg['port'] ?? 465);
    $secure = (string) ($smtpCfg['secure'] ?? 'tls');
    $user = stripHeaderBreaks((string) ($smtpCfg['user'] ?? ''));
    $pass = (string) ($smtpCfg['password'] ?? '');
    $fromAddr = sanitizeMailAddress($smtpCfg['fromAddress'] ?? '') ?: ('noreply@' . resolveDefaultMailDomain());
    $fromName = stripHeaderBreaks((string) ($smtpCfg['fromName'] ?? '')) ?: 'Waypost Walking Group';
    $replyTo = sanitizeMailAddress($smtpCfg['replyTo'] ?? '');

    if ($host === '') {
        return ['ok' => false, 'error' => 'SMTP host is not configured.'];
    }
    if (!function_exists('stream_socket_client')) {
        return ['ok' => false, 'error' => 'PHP stream_socket_client is unavailable on this host.'];
    }

    $transport = ($secure === 'tls') ? 'ssl://' : 'tcp://';
    $ctx = stream_context_create([
        'ssl' => [
            'verify_peer' => true,
            'verify_peer_name' => true,
            'allow_self_signed' => false,
        ],
    ]);
    $errno = 0;
    $errstr = '';
    $fp = @stream_socket_client($transport . $host . ':' . $port, $errno, $errstr, 10, STREAM_CLIENT_CONNECT, $ctx);
    if (!$fp) {
        return ['ok' => false, 'error' => 'Could not connect to SMTP server ' . $host . ':' . $port . ($errstr !== '' ? ' (' . $errstr . ')' : '')];
    }
    stream_set_timeout($fp, 12);

    try {
        $greet = smtpExpect($fp, [220]);
        if (!$greet['ok']) {
            return ['ok' => false, 'error' => 'SMTP greeting failed: ' . $greet['text']];
        }

        $ehloHost = resolveDefaultMailDomain();
        $ehlo = smtpWriteCommand($fp, 'EHLO ' . $ehloHost, [250]);
        if (!$ehlo['ok']) {
            $helo = smtpWriteCommand($fp, 'HELO ' . $ehloHost, [250]);
            if (!$helo['ok']) {
                return ['ok' => false, 'error' => 'SMTP EHLO/HELO rejected: ' . $ehlo['text']];
            }
        }

        if ($secure === 'starttls') {
            $stls = smtpWriteCommand($fp, 'STARTTLS', [220]);
            if (!$stls['ok']) {
                return ['ok' => false, 'error' => 'SMTP STARTTLS failed: ' . $stls['text']];
            }
            $cryptoMask = STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT;
            if (defined('STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT')) {
                $cryptoMask |= STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT;
            }
            if (!@stream_socket_enable_crypto($fp, true, $cryptoMask)) {
                return ['ok' => false, 'error' => 'TLS negotiation failed with SMTP server ' . $host . '.'];
            }
            $ehlo = smtpWriteCommand($fp, 'EHLO ' . $ehloHost, [250]);
            if (!$ehlo['ok']) {
                return ['ok' => false, 'error' => 'SMTP post-TLS EHLO failed: ' . $ehlo['text']];
            }
        }

        if ($user !== '' || $pass !== '') {
            $authLogin = smtpWriteCommand($fp, 'AUTH LOGIN', [334]);
            if ($authLogin['ok']) {
                $uResp = smtpWriteCommand($fp, base64_encode($user), [334]);
                if (!$uResp['ok']) {
                    return ['ok' => false, 'error' => 'SMTP username rejected: ' . $uResp['text']];
                }
                $pResp = smtpWriteCommand($fp, base64_encode($pass), [235]);
                if (!$pResp['ok']) {
                    return ['ok' => false, 'error' => 'SMTP authentication failed (check username/password or app password): ' . $pResp['text']];
                }
            } else {
                $plainToken = base64_encode("\0" . $user . "\0" . $pass);
                $plainResp = smtpWriteCommand($fp, 'AUTH PLAIN ' . $plainToken, [235]);
                if (!$plainResp['ok']) {
                    return ['ok' => false, 'error' => 'SMTP AUTH failed: ' . $plainResp['text']];
                }
            }
        }

        $envelopeFrom = $fromAddr;
        $mailFrom = smtpWriteCommand($fp, 'MAIL FROM:<' . $envelopeFrom . '>', [250]);
        if (!$mailFrom['ok']) {
            return ['ok' => false, 'error' => 'SMTP MAIL FROM rejected: ' . $mailFrom['text']];
        }

        $allRcpts = array_values(array_unique(array_merge([$toAddr], $bccList)));
        foreach ($allRcpts as $rcpt) {
            $cleanRcpt = sanitizeMailAddress($rcpt);
            if ($cleanRcpt === '') {
                continue;
            }
            $rcptRes = smtpWriteCommand($fp, 'RCPT TO:<' . $cleanRcpt . '>', [250, 251]);
            if (!$rcptRes['ok']) {
                return ['ok' => false, 'error' => 'SMTP recipient rejected (' . $cleanRcpt . '): ' . $rcptRes['text']];
            }
        }

        $dataRes = smtpWriteCommand($fp, 'DATA', [354]);
        if (!$dataRes['ok']) {
            return ['ok' => false, 'error' => 'SMTP DATA command rejected: ' . $dataRes['text']];
        }

        $msgDomain = explode('@', $fromAddr)[1] ?? $ehloHost;
        $headers = [
            'From: ' . encodeMimeHeaderValue($fromName) . ' <' . $fromAddr . '>',
            'To: <' . $toAddr . '>',
            'Subject: ' . encodeMimeHeaderValue($subject),
            'Date: ' . gmdate('r'),
            'Message-ID: <' . bin2hex(random_bytes(12)) . '@' . $msgDomain . '>',
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: 8bit',
        ];
        if ($replyTo !== '') {
            $headers[] = 'Reply-To: <' . $replyTo . '>';
        }

        $normBody = str_replace(["\r\n", "\r"], "\n", $bodyText);
        $crlfBody = str_replace("\n", "\r\n", $normBody);
        $rawMsg = implode("\r\n", $headers) . "\r\n\r\n" . $crlfBody;
        $dotStuffed = (string) preg_replace('/^\./m', '..', $rawMsg);
        if (!str_ends_with($dotStuffed, "\r\n")) {
            $dotStuffed .= "\r\n";
        }
        $dotStuffed .= ".\r\n";

        if (@fwrite($fp, $dotStuffed) === false) {
            return ['ok' => false, 'error' => 'Failed transmitting email body to SMTP server.'];
        }
        $sendAck = smtpExpect($fp, [250]);
        if (!$sendAck['ok']) {
            return ['ok' => false, 'error' => 'SMTP server rejected message: ' . $sendAck['text']];
        }

        @fwrite($fp, "QUIT\r\n");
        return ['ok' => true];
    } finally {
        @fclose($fp);
    }
}

function sendSingleEmailViaPhpMail(array $smtpCfg, string $toAddr, array $bccList, string $subject, string $bodyText): array
{
    $defaultDomain = resolveDefaultMailDomain();
    $fromAddr = sanitizeMailAddress($smtpCfg['fromAddress'] ?? '') ?: ('noreply@' . $defaultDomain);
    $fromName = stripHeaderBreaks((string) ($smtpCfg['fromName'] ?? '')) ?: 'Waypost Walking Group';
    $replyTo = sanitizeMailAddress($smtpCfg['replyTo'] ?? '');
    $msgDomain = explode('@', $fromAddr)[1] ?? $defaultDomain;

    $eol = DIRECTORY_SEPARATOR === '/' ? "\n" : "\r\n";
    $headers = [
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: 8bit',
        'From: ' . encodeMimeHeaderValue($fromName) . ' <' . $fromAddr . '>',
        'Reply-To: <' . ($replyTo !== '' ? $replyTo : $fromAddr) . '>',
        'Date: ' . gmdate('r'),
        'Message-ID: <' . bin2hex(random_bytes(12)) . '@' . $msgDomain . '>',
        'X-Mailer: PHP/' . phpversion(),
    ];
    if (count($bccList) > 0) {
        $headers[] = 'Bcc: ' . implode(', ', $bccList);
    }

    $headerStr = implode($eol, $headers);
    $normBody = str_replace(["\r\n", "\r"], "\n", $bodyText);
    $finalBody = DIRECTORY_SEPARATOR === '/' ? $normBody : str_replace("\n", "\r\n", $normBody);
    $encodedSubject = encodeMimeHeaderValue($subject);

    $lastErr = '';
    $sent = false;
    if (DIRECTORY_SEPARATOR === '/') {
        @error_clear_last();
        $sent = @mail($toAddr, $encodedSubject, $finalBody, $headerStr, '-f' . $fromAddr);
        if (!$sent) {
            $err = error_get_last();
            $lastErr = is_array($err) ? (string) ($err['message'] ?? '') : '';
            @error_clear_last();
            $sent = @mail($toAddr, $encodedSubject, $finalBody, $headerStr);
            if (!$sent) {
                $err2 = error_get_last();
                if (is_array($err2) && !empty($err2['message'])) {
                    $lastErr = (string) $err2['message'];
                }
            }
        }
    } else {
        @error_clear_last();
        $sent = @mail($toAddr, $encodedSubject, $finalBody, $headerStr);
        if (!$sent) {
            $err = error_get_last();
            $lastErr = is_array($err) ? (string) ($err['message'] ?? '') : '';
        }
    }

    if (!$sent) {
        return [
            'ok' => false,
            'error' => $lastErr !== ''
                ? $lastErr
                : 'PHP mail() returned false (sendmail/MTA may be disabled or rejecting the sender). Configure SMTP in Admin -> Email delivery.',
        ];
    }
    return ['ok' => true];
}

function dispatchWaypostEmails(string $baseDir, array $emails, string $subject, string $bodyText): array
{
    $effective = getEffectiveMailConfig($baseDir);
    $smtpCfg = $effective['smtp'];
    $useSmtp = $effective['mode'] === 'smtp';
    $cleanEmails = [];
    foreach ($emails as $raw) {
        $addr = sanitizeMailAddress($raw);
        if ($addr !== '' && !in_array($addr, $cleanEmails, true)) {
            $cleanEmails[] = $addr;
        }
    }
    if (count($cleanEmails) === 0) {
        return ['sentCount' => 0, 'method' => 'none', 'error' => 'No valid recipient email addresses.'];
    }

    $sentCount = 0;
    $lastError = '';
    if (count($cleanEmails) <= 25) {
        foreach ($cleanEmails as $recipient) {
            $res = $useSmtp
                ? sendSingleEmailViaSmtp($smtpCfg, $recipient, [], $subject, $bodyText)
                : sendSingleEmailViaPhpMail($smtpCfg, $recipient, [], $subject, $bodyText);
            if (!empty($res['ok'])) {
                $sentCount++;
            } elseif ($lastError === '' && !empty($res['error'])) {
                $lastError = (string) $res['error'];
            }
        }
    } else {
        $primary = $cleanEmails[0];
        $rest = array_slice($cleanEmails, 1);
        $res = $useSmtp
            ? sendSingleEmailViaSmtp($smtpCfg, $primary, $rest, $subject, $bodyText)
            : sendSingleEmailViaPhpMail($smtpCfg, $primary, $rest, $subject, $bodyText);
        if (!empty($res['ok'])) {
            $sentCount = count($cleanEmails);
        } elseif (!empty($res['error'])) {
            $lastError = (string) $res['error'];
        }
    }

    return [
        'sentCount' => $sentCount,
        'method' => $sentCount > 0 ? ($useSmtp ? 'smtp' : 'php-mail') : 'unavailable',
        'error' => $lastError,
        'configuredMode' => $useSmtp ? 'smtp' : 'php-mail',
    ];
}

function notifyInterestedByEmail(string $baseDir, array $walk, array $actor, string $note, array $changes = []): array
{
    $members = readJson($baseDir, 'members.json', []);
    $byName = [];
    if (is_array($members)) {
        foreach ($members as $member) {
            $nameKey = strtolower(trim((string) ($member['name'] ?? '')));
            $email = sanitizeMailAddress($member['email'] ?? '');
            if ($nameKey !== '' && $email !== '') {
                $byName[$nameKey] = $email;
            }
        }
    }

    $emails = [];
    $skipped = [];
    $interested = is_array($walk['interestedMembers'] ?? null) ? $walk['interestedMembers'] : [];
    foreach ($interested as $person) {
        $label = (string) $person;
        $key = strtolower(trim($label));
        if (isset($byName[$key])) {
            if (!in_array($byName[$key], $emails, true)) {
                $emails[] = $byName[$key];
            }
        } else {
            $skipped[] = $label;
        }
    }

    if (count($emails) === 0) {
        return [
            'requested' => true,
            'recipientCount' => 0,
            'sentCount' => 0,
            'skippedNames' => $skipped,
            'method' => 'none',
            'message' => 'No matching member email addresses were found for the interested walkers.',
        ];
    }

    $statusChanged = false;
    foreach ($changes as $c) {
        if (($c['field'] ?? '') === 'status') {
            $statusChanged = true;
            break;
        }
    }
    $statusLabel = (($walk['status'] ?? 'scheduled') === 'cancelled') ? 'CANCELLED' : 'SCHEDULED';
    $safeTitle = stripHeaderBreaks((string) ($walk['title'] ?? 'Walk'));
    $safeLeader = stripHeaderBreaks((string) ($walk['leader'] ?? ''));
    $safeLoc = stripHeaderBreaks((string) ($walk['locationName'] ?? ''));
    $subject = $statusChanged
        ? 'Waypost update: ' . $safeTitle . ' is now ' . $statusLabel
        : 'Waypost update: Changes to "' . $safeTitle . '"';

    $lines = [
        'Hi everyone,',
        '',
        $statusChanged
            ? 'The walk "' . $safeTitle . '" on ' . ($walk['date'] ?? '') . ' at ' . ($walk['time'] ?? '') . ' (Leader: ' . $safeLeader . ') is now marked as ' . $statusLabel . '.'
            : 'Details for the walk "' . $safeTitle . '" on ' . ($walk['date'] ?? '') . ' at ' . ($walk['time'] ?? '') . ' (Leader: ' . $safeLeader . ') have been updated.',
        'Status: ' . $statusLabel,
        'Meeting point: ' . $safeLoc . (!empty($walk['meetingPoint']) ? ' — ' . $walk['meetingPoint'] : ''),
    ];
    if (count($changes) > 0) {
        $lines[] = '';
        $lines[] = 'What changed:';
        foreach ($changes as $c) {
            $lines[] = '- ' . ($c['label'] ?? $c['field']) . ': ' . ($c['from'] ?? '') . ' -> ' . ($c['to'] ?? '');
        }
    }
    if ($note !== '') {
        $lines[] = '';
        $lines[] = 'Note: ' . $note;
    }
    $lines[] = '';
    $lines[] = '— Waypost Walking Group';
    $bodyText = implode("\n", $lines);

    $dispatch = dispatchWaypostEmails($baseDir, $emails, $subject, $bodyText);
    $sentCount = (int) ($dispatch['sentCount'] ?? 0);
    $method = (string) ($dispatch['method'] ?? 'unavailable');
    $errDetail = trim((string) ($dispatch['error'] ?? ''));

    $msg = $sentCount > 0
        ? ('Email update sent to ' . $sentCount . ' of ' . count($emails) . ' interested walker' . (count($emails) === 1 ? '' : 's') . ($method === 'smtp' ? ' via SMTP.' : ' via PHP mail().'))
        : ('Saved, but the server could not send email' . ($errDetail !== '' ? ' (' . $errDetail . ')' : '.') . ' Check Admin -> Email delivery.');

    $result = [
        'requested' => true,
        'recipientCount' => count($emails),
        'sentCount' => $sentCount,
        'skippedNames' => $skipped,
        'method' => $method,
        'message' => $msg,
    ];

    if ($sentCount === 0 && ($actor['role'] ?? '') === 'admin') {
        $result['mailtoHref'] = 'mailto:?bcc=' . rawurlencode(implode(',', $emails))
            . '&subject=' . rawurlencode($subject)
            . '&body=' . rawurlencode($bodyText);
    }

    return $result;
}

function sanitizeBasePathPhp(mixed $raw): string
{
    if (!is_string($raw)) {
        return '';
    }
    $trimmed = trim($raw);
    if ($trimmed === '' || $trimmed === '/') {
        return '';
    }
    if (!preg_match('#^/[a-zA-Z0-9._/-]*$#', $trimmed)) {
        return '';
    }
    if (str_contains($trimmed, '..') || str_contains($trimmed, '//')) {
        return '';
    }
    return rtrim($trimmed, '/');
}

function buildSafeWalkUrlPhp(string $walkId, mixed $rawBasePath = ''): string
{
    $safeBasePath = sanitizeBasePathPhp($rawBasePath);
    if ($safeBasePath === '') {
        // Infer subdirectory when deployed under e.g. /waypost/php/api.php
        $scriptName = (string) ($_SERVER['SCRIPT_NAME'] ?? '');
        if ($scriptName !== '' && str_contains($scriptName, '/php/')) {
            $sub = substr($scriptName, 0, (int) strpos($scriptName, '/php/'));
            $safeBasePath = sanitizeBasePathPhp($sub);
        }
    }

    $envAppUrl = trim((string) (getenv('APP_URL') ?: ''));
    if ($envAppUrl !== '' && $envAppUrl !== 'MY_APP_URL') {
        $parts = @parse_url($envAppUrl);
        if (is_array($parts) && in_array(strtolower((string) ($parts['scheme'] ?? '')), ['http', 'https'], true) && !empty($parts['host'])) {
            $origin = strtolower((string) $parts['scheme']) . '://' . $parts['host']
                . (isset($parts['port']) ? ':' . (int) $parts['port'] : '');
            $envPath = sanitizeBasePathPhp($parts['path'] ?? '');
            $finalPath = $safeBasePath !== '' ? $safeBasePath : $envPath;
            return $origin . $finalPath . '/?walk=' . rawurlencode($walkId);
        }
    }

    $fwdHost = trim((string) (explode(',', stripHeaderBreaks((string) ($_SERVER['HTTP_X_FORWARDED_HOST'] ?? '')))[0] ?? ''));
    $rawHost = $fwdHost !== '' ? $fwdHost : trim(stripHeaderBreaks((string) ($_SERVER['HTTP_HOST'] ?? '')));
    $safeHost = preg_match('/^[a-zA-Z0-9.-]+(?::\d{1,5})?$/', $rawHost)
        ? $rawHost
        : resolveDefaultMailDomain();

    $fwdProto = strtolower(trim((string) (explode(',', stripHeaderBreaks((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')))[0] ?? '')));
    $httpsOn = (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off')
        || ((int) ($_SERVER['SERVER_PORT'] ?? 0) === 443);
    $isLocal = (bool) preg_match('/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i', $safeHost);
    $proto = in_array($fwdProto, ['http', 'https'], true)
        ? $fwdProto
        : ($httpsOn ? 'https' : ($isLocal ? 'http' : 'https'));

    return $proto . '://' . $safeHost . $safeBasePath . '/?walk=' . rawurlencode($walkId);
}

function formatEmailDurationPhp(int|float $minutes): string
{
    $total = max(0, (int) round((float) $minutes));
    $hrs = intdiv($total, 60);
    $mins = $total % 60;
    if ($hrs === 0) {
        return $mins . ' min';
    }
    return $mins === 0 ? ($hrs . ' hr') : ($hrs . ' hr ' . $mins . ' min');
}

function sendInterestConfirmationEmail(
    string $baseDir,
    array $walk,
    array $actor,
    string $memberName,
    mixed $rawBasePath = ''
): array {
    $members = readJson($baseDir, 'members.json', []);
    $recipientEmail = '';
    $actorId = (string) ($actor['memberId'] ?? '');
    $targetNameLower = strtolower(trim($memberName));
    if (is_array($members)) {
        foreach ($members as $m) {
            $email = sanitizeMailAddress($m['email'] ?? '');
            if ($email === '') {
                continue;
            }
            if (($actor['role'] ?? '') === 'member' && $actorId !== '' && (string) ($m['id'] ?? '') === $actorId) {
                $recipientEmail = $email;
                break;
            }
            if (strtolower(trim((string) ($m['name'] ?? ''))) === $targetNameLower) {
                $recipientEmail = $email;
                if (($actor['role'] ?? '') !== 'member') {
                    break;
                }
            }
        }
    }

    if ($recipientEmail === '') {
        return [
            'requested' => true,
            'recipientCount' => 0,
            'sentCount' => 0,
            'skippedNames' => [$memberName],
            'method' => 'none',
            'message' => 'Marked as interested. No matching member email address was found for confirmation.',
        ];
    }

    $walkId = (string) ($walk['id'] ?? '');
    $walkUrl = buildSafeWalkUrlPhp($walkId, $rawBasePath);
    $safeTitle = stripHeaderBreaks((string) ($walk['title'] ?? 'Walk'));
    $safeLeader = stripHeaderBreaks((string) ($walk['leader'] ?? ''));
    $safeLoc = stripHeaderBreaks((string) ($walk['locationName'] ?? ''));
    $statusLabel = (($walk['status'] ?? 'scheduled') === 'cancelled') ? 'CANCELLED' : 'SCHEDULED';
    $statusNote = trim((string) ($walk['statusNote'] ?? ''));
    $coords = is_array($walk['coordinates'] ?? null) ? $walk['coordinates'] : ['lat' => 0.0, 'lng' => 0.0];
    $lat = (float) ($coords['lat'] ?? 0.0);
    $lng = (float) ($coords['lng'] ?? 0.0);
    $coordsText = number_format($lat, 5, '.', '') . ', ' . number_format($lng, 5, '.', '');
    $osmUrl = 'https://www.openstreetmap.org/?mlat=' . number_format($lat, 6, '.', '')
        . '&mlon=' . number_format($lng, 6, '.', '')
        . '#map=14/' . number_format($lat, 5, '.', '') . '/' . number_format($lng, 5, '.', '');
    $distKm = number_format((float) ($walk['distanceKm'] ?? 0), 1, '.', '');
    $eleM = (int) round((float) ($walk['elevationGainM'] ?? 0));
    $durText = formatEmailDurationPhp((float) ($walk['estimatedMinutes'] ?? 60));
    $difficulty = (string) ($walk['difficulty'] ?? 'Moderate');
    $desc = trim((string) ($walk['description'] ?? ''));
    $meetingPt = trim((string) ($walk['meetingPoint'] ?? ''));

    $subject = 'Waypost walk details: ' . $safeTitle;
    $lines = [
        'Hi ' . $memberName . ',',
        '',
        'You are marked as interested in the walk "' . $safeTitle . '".',
        '',
        'View this walk: ' . $walkUrl,
        '',
        'Walk details:',
        '- Status: ' . $statusLabel . ($statusNote !== '' ? ' (' . $statusNote . ')' : ''),
        '- Date: ' . ($walk['date'] ?? '') . ' at ' . ($walk['time'] ?? ''),
        '- Leader: ' . $safeLeader,
        '- Meeting point: ' . $safeLoc . ($meetingPt !== '' ? ' — ' . $meetingPt : ''),
        '- Coordinates: ' . $coordsText,
        '- Map pin: ' . $osmUrl,
        '- Distance: ' . $distKm . ' km',
        '- Elevation gain: +' . $eleM . ' m',
        '- Est. duration: ' . $durText,
        '- Difficulty: ' . $difficulty,
    ];
    if ($desc !== '') {
        $lines[] = '';
        $lines[] = 'Notes:';
        $lines[] = $desc;
    }
    $lines[] = '';
    $lines[] = '— Waypost Walking Group';
    $bodyText = implode("\n", $lines);

    $dispatch = dispatchWaypostEmails($baseDir, [$recipientEmail], $subject, $bodyText);
    $sentCount = (int) ($dispatch['sentCount'] ?? 0);
    $method = (string) ($dispatch['method'] ?? 'unavailable');
    $errDetail = trim((string) ($dispatch['error'] ?? ''));

    $msg = $sentCount > 0
        ? ('Marked as interested. Walk details email sent to ' . $recipientEmail . ($method === 'smtp' ? ' via SMTP.' : ' via PHP mail().'))
        : ('Marked as interested, but the server could not send email' . ($errDetail !== '' ? ' (' . $errDetail . ')' : '.') . ' Check Admin -> Email delivery.');

    $result = [
        'requested' => true,
        'recipientCount' => 1,
        'sentCount' => $sentCount,
        'skippedNames' => [],
        'method' => $method,
        'message' => $msg,
    ];
    if ($sentCount === 0 && ($actor['role'] ?? '') === 'admin') {
        $result['mailtoHref'] = 'mailto:' . rawurlencode($recipientEmail)
            . '?subject=' . rawurlencode($subject)
            . '&body=' . rawurlencode($bodyText);
    }
    return $result;
}

function readSeedJson(string $seedDir, string $fileName): mixed
{
    if ($seedDir === '' || !in_array($fileName, SEED_FILES, true)) {
        return null;
    }
    $candidate = $seedDir . DIRECTORY_SEPARATOR . $fileName;
    if (dirname($candidate) !== $seedDir || !is_file($candidate)) {
        return null;
    }
    $raw = @file_get_contents($candidate);
    if ($raw === false || trim($raw) === '') {
        return null;
    }
    $decoded = json_decode($raw, true);
    return json_last_error() === JSON_ERROR_NONE ? $decoded : null;
}

function seedDefaultMembers(): array
{
    return [
        [
            'id' => '3833',
            'name' => 'Mike Griffin',
            'email' => 'mike_griffin@email.com',
            'createdAt' => '2026-12-01T09:00:00.000Z',
        ],
    ];
}

// Non-destructive first-run seeding: only creates missing files in php/data/
foreach (SEED_FILES as $seedFile) {
    $targetFile = resolveDataFile($dataDir, $seedFile);
    if (!is_file($targetFile)) {
        $seeded = readSeedJson($seedDir, $seedFile);
        if (is_array($seeded)) {
            writeJsonAtomic($dataDir, $seedFile, $seeded);
        } elseif ($seedFile === 'members.json') {
            writeJsonAtomic($dataDir, 'members.json', seedDefaultMembers());
        } else {
            writeJsonAtomic($dataDir, $seedFile, []);
        }
    }
}

function sanitizeWalk(array $obj, ?string $forcedId = null): ?array
{
    $title = cleanStr($obj['title'] ?? '', 120);
    $date = cleanStr($obj['date'] ?? '', 10);
    $time = cleanStr($obj['time'] ?? '', 5);
    $leader = cleanStr($obj['leader'] ?? '', 80);
    $locationName = cleanStr($obj['locationName'] ?? '', 140);
    $coords = is_array($obj['coordinates'] ?? null) ? $obj['coordinates'] : [];
    $lat = isset($coords['lat']) ? (float) $coords['lat'] : NAN;
    $lng = isset($coords['lng']) ? (float) $coords['lng'] : NAN;

    if (
        $title === '' ||
        !preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) ||
        !preg_match('/^\d{2}:\d{2}$/', $time) ||
        $leader === '' ||
        $locationName === '' ||
        !is_finite($lat) || !is_finite($lng) ||
        $lat < -90 || $lat > 90 || $lng < -180 || $lng > 180
    ) {
        return null;
    }

    $id = $forcedId ?? cleanStr($obj['id'] ?? '', 48);
    if ($id === '' || !validId($id)) {
        $id = 'walk-' . time();
    }

    $difficulty = cleanStr($obj['difficulty'] ?? 'Moderate', 20);
    if (!in_array($difficulty, DIFFICULTIES, true)) {
        $difficulty = 'Moderate';
    }

    $rawDist = $obj['distanceKm'] ?? 5.0;
    $dist = (is_numeric($rawDist) && is_finite((float) $rawDist) && (float) $rawDist >= 0) ? (float) $rawDist : 5.0;
    $rawEle = $obj['elevationGainM'] ?? 0.0;
    $ele = (is_numeric($rawEle) && is_finite((float) $rawEle) && (float) $rawEle >= 0) ? (float) $rawEle : 0.0;
    $estMin = max(15, min(1440, (int) round((float) ($obj['estimatedMinutes'] ?? (($dist / 5 + $ele / 600) * 60)))));

    $rawInterested = is_array($obj['interestedMembers'] ?? null) ? $obj['interestedMembers'] : [$leader];
    $interested = [];
    foreach ($rawInterested as $member) {
        $m = cleanStr($member, 80);
        if ($m !== '' && !in_array($m, $interested, true)) {
            $interested[] = $m;
        }
    }

    $walk = [
        'id' => $id,
        'title' => $title,
        'date' => $date,
        'time' => $time,
        'leader' => $leader,
        'locationName' => $locationName,
        'meetingPoint' => cleanStr($obj['meetingPoint'] ?? '', 240),
        'coordinates' => ['lat' => round($lat, 6), 'lng' => round($lng, 6)],
        'difficulty' => $difficulty,
        'distanceKm' => $dist,
        'elevationGainM' => $ele,
        'estimatedMinutes' => $estMin,
        'description' => cleanStr($obj['description'] ?? '', 1000),
        'interestedMembers' => array_slice($interested, 0, 200),
        'createdBy' => cleanStr($obj['createdBy'] ?? '', 80) ?: $leader,
        'createdAt' => cleanStr($obj['createdAt'] ?? '', 40) ?: gmdate('c'),
        'status' => (($obj['status'] ?? 'scheduled') === 'cancelled') ? 'cancelled' : 'scheduled',
    ];

    $createdById = cleanStr($obj['createdById'] ?? '', 48);
    if ($createdById !== '' && validId($createdById)) {
        $walk['createdById'] = $createdById;
    }
    $statusNote = cleanStr($obj['statusNote'] ?? '', 400);
    if ($statusNote !== '') {
        $walk['statusNote'] = $statusNote;
    }
    $statusUpdatedAt = cleanStr($obj['statusUpdatedAt'] ?? '', 40);
    if ($statusUpdatedAt !== '') {
        $walk['statusUpdatedAt'] = $statusUpdatedAt;
    }

    $routeId = cleanStr($obj['routeId'] ?? '', 48);
    if ($routeId !== '' && validId($routeId)) {
        $walk['routeId'] = $routeId;
    }

    $coverImage = cleanStr($obj['coverImage'] ?? '', 200);
    if ($coverImage !== '' && preg_match('#^/src/assets/images/[a-zA-Z0-9._-]+$#', $coverImage) && !str_contains($coverImage, '..')) {
        $walk['coverImage'] = $coverImage;
    }

    if (!empty($obj['isSample'])) {
        $walk['isSample'] = true;
    }

    return $walk;
}

function sanitizeRoute(array $body): ?array
{
    $name = cleanStr($body['name'] ?? '', 120);
    if ($name === '' || !is_array($body['points'] ?? null) || count($body['points']) < 2) {
        return null;
    }

    $points = [];
    foreach (array_slice($body['points'], 0, 600) as $rawPt) {
        if (!is_array($rawPt)) {
            continue;
        }
        $lat = isset($rawPt['lat']) ? (float) $rawPt['lat'] : NAN;
        $lng = isset($rawPt['lng']) ? (float) $rawPt['lng'] : NAN;
        $dist = isset($rawPt['distKm']) ? (float) $rawPt['distKm'] : 0.0;
        if (!is_finite($lat) || !is_finite($lng) || $lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) {
            continue;
        }
        $pt = [
            'lat' => round($lat, 6),
            'lng' => round($lng, 6),
            'distKm' => (is_finite($dist) && $dist >= 0) ? round($dist, 3) : 0.0,
        ];
        if (isset($rawPt['ele']) && is_numeric($rawPt['ele'])) {
            $pt['ele'] = round((float) $rawPt['ele'], 1);
        }
        $points[] = $pt;
    }
    if (count($points) < 2) {
        return null;
    }

    $waypoints = [];
    if (is_array($body['waypoints'] ?? null)) {
        foreach (array_slice($body['waypoints'], 0, 60) as $rawWp) {
            if (!is_array($rawWp)) {
                continue;
            }
            $lat = isset($rawWp['lat']) ? (float) $rawWp['lat'] : NAN;
            $lng = isset($rawWp['lng']) ? (float) $rawWp['lng'] : NAN;
            $wpName = cleanStr($rawWp['name'] ?? '', 80);
            if (!is_finite($lat) || !is_finite($lng) || $lat < -90 || $lat > 90 || $lng < -180 || $lng > 180 || $wpName === '') {
                continue;
            }
            $wp = ['lat' => round($lat, 6), 'lng' => round($lng, 6), 'name' => $wpName];
            $desc = cleanStr($rawWp['desc'] ?? '', 200);
            if ($desc !== '') {
                $wp['desc'] = $desc;
            }
            if (isset($rawWp['ele']) && is_numeric($rawWp['ele'])) {
                $wp['ele'] = (int) round((float) $rawWp['ele']);
            }
            $waypoints[] = $wp;
        }
    }

    $lats = array_column($points, 'lat');
    $lngs = array_column($points, 'lng');
    $id = cleanStr($body['id'] ?? '', 48);
    if ($id === '' || !validId($id)) {
        $id = 'route-' . time();
    }
    $difficulty = cleanStr($body['difficulty'] ?? 'Moderate', 20);
    if (!in_array($difficulty, DIFFICULTIES, true)) {
        $difficulty = 'Moderate';
    }

    $route = [
        'id' => $id,
        'name' => $name,
        'region' => cleanStr($body['region'] ?? '', 80) ?: 'Shared club route',
        'description' => cleanStr($body['description'] ?? '', 800),
        'difficulty' => $difficulty,
        'uploadedBy' => cleanStr($body['uploadedBy'] ?? '', 80) ?: 'Club Member',
        'uploadedAt' => cleanStr($body['uploadedAt'] ?? '', 40) ?: gmdate('c'),
        'sourceFileName' => cleanStr($body['sourceFileName'] ?? '', 120) ?: 'uploaded-route.gpx',
        'points' => $points,
        'waypoints' => $waypoints,
        'distanceKm' => (isset($body['distanceKm']) && is_numeric($body['distanceKm']) && is_finite((float) $body['distanceKm']) && (float) $body['distanceKm'] >= 0) ? (float) $body['distanceKm'] : 1.0,
        'elevationGainM' => (isset($body['elevationGainM']) && is_numeric($body['elevationGainM']) && is_finite((float) $body['elevationGainM']) && (float) $body['elevationGainM'] >= 0) ? (float) $body['elevationGainM'] : 0.0,
        'elevationLossM' => max(0, min(15000, (int) round((float) ($body['elevationLossM'] ?? 0)))),
        'minElevationM' => isset($body['minElevationM']) && is_numeric($body['minElevationM']) ? (int) round((float) $body['minElevationM']) : null,
        'maxElevationM' => isset($body['maxElevationM']) && is_numeric($body['maxElevationM']) ? (int) round((float) $body['maxElevationM']) : null,
        'estimatedMinutes' => max(15, min(1440, (int) round((float) ($body['estimatedMinutes'] ?? 60)))),
        'isLoop' => (bool) ($body['isLoop'] ?? false),
        'bounds' => [
            'north' => max($lats),
            'south' => min($lats),
            'east' => max($lngs),
            'west' => min($lngs),
        ],
    ];

    $uploadedById = cleanStr($body['uploadedById'] ?? '', 48);
    if ($uploadedById !== '' && validId($uploadedById)) {
        $route['uploadedById'] = $uploadedById;
    }

    $coverImage = cleanStr($body['coverImage'] ?? '', 200);
    if ($coverImage !== '' && preg_match('#^/src/assets/images/[a-zA-Z0-9._-]+$#', $coverImage) && !str_contains($coverImage, '..')) {
        $route['coverImage'] = $coverImage;
    }

    if (!empty($body['isSample'])) {
        $route['isSample'] = true;
    }

    return $route;
}

// --- External GPX Search & Import (allowlisted keyless sources) ---

const ALLOWED_GPX_HOSTS = [
    'hiking.waymarkedtrails.org',
    'api.openstreetmap.org',
    'www.visugpx.com',
    'hikingrepublic.org',
    'overpass-api.de',
    'api.opentopodata.org',
    'photon.komoot.io',
    'nominatim.openstreetmap.org',
    'routing.openstreetmap.de',
    'brouter.de',
    'router.project-osrm.org',
];
const VISUGPX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const VISUGPX_REFERER = 'https://www.visugpx.com/bibliotheque/';
const GPX_MERCATOR_RADIUS = 6378137.0;

function gpxHaversineKm(float $lat1, float $lng1, float $lat2, float $lng2): float
{
    $dLat = deg2rad($lat2 - $lat1);
    $dLng = deg2rad($lng2 - $lng1);
    $a = sin($dLat / 2) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * (sin($dLng / 2) ** 2);
    return 6371.0 * 2.0 * atan2(sqrt($a), sqrt(max(0.0, 1.0 - $a)));
}

function gpxMinDistanceToTrackKm(array $points, float $targetLat, float $targetLng): ?array
{
    $total = count($points);
    if ($total === 0) {
        return null;
    }
    $step = max(1, (int) floor($total / 80));
    $bestDist = INF;
    $bestPt = ['lat' => (float) ($points[0]['lat'] ?? 0), 'lng' => (float) ($points[0]['lng'] ?? 0)];
    for ($i = 0; $i < $total; $i += $step) {
        $pt = $points[$i];
        if (!is_numeric($pt['lat'] ?? null) || !is_numeric($pt['lng'] ?? null)) {
            continue;
        }
        $pLat = (float) $pt['lat'];
        $pLng = (float) $pt['lng'];
        $d = gpxHaversineKm($targetLat, $targetLng, $pLat, $pLng);
        if ($d < $bestDist) {
            $bestDist = $d;
            $bestPt = ['lat' => $pLat, 'lng' => $pLng];
        }
    }
    $last = $points[$total - 1];
    if (is_numeric($last['lat'] ?? null) && is_numeric($last['lng'] ?? null)) {
        $lLat = (float) $last['lat'];
        $lLng = (float) $last['lng'];
        $dLast = gpxHaversineKm($targetLat, $targetLng, $lLat, $lLng);
        if ($dLast < $bestDist) {
            $bestDist = $dLast;
            $bestPt = ['lat' => $lLat, 'lng' => $lLng];
        }
    }
    return is_finite($bestDist) ? ['distKm' => $bestDist, 'closestPt' => $bestPt] : null;
}

function gpxLonLatToMercator(float $lng, float $lat): array
{
    $clampedLat = max(-85.05112878, min(85.05112878, $lat));
    $x = deg2rad($lng) * GPX_MERCATOR_RADIUS;
    $y = log(tan(M_PI / 4.0 + deg2rad($clampedLat) / 2.0)) * GPX_MERCATOR_RADIUS;
    return [$x, $y];
}

function gpxMercatorToLonLat(float $x, float $y): array
{
    $lng = rad2deg($x / GPX_MERCATOR_RADIUS);
    $lat = rad2deg(2.0 * atan(exp($y / GPX_MERCATOR_RADIUS)) - M_PI / 2.0);
    return ['lat' => $lat, 'lng' => $lng];
}

function isAllowedExternalUrl(string $url): bool
{
    $parts = parse_url($url);
    if (!is_array($parts)) {
        return false;
    }
    $scheme = strtolower((string) ($parts['scheme'] ?? ''));
    $host = strtolower((string) ($parts['host'] ?? ''));
    return $scheme === 'https' && in_array($host, ALLOWED_GPX_HOSTS, true);
}

function fetchExternalMulti(array $specs): array
{
    $results = [];
    if (function_exists('curl_multi_init') && function_exists('curl_init')) {
        $mh = curl_multi_init();
        $handles = [];
        foreach ($specs as $key => $spec) {
            $url = (string) ($spec['url'] ?? '');
            if (!isAllowedExternalUrl($url)) {
                $results[$key] = ['ok' => false, 'body' => '', 'error' => 'Disallowed host'];
                continue;
            }
            $ch = curl_init($url);
            $method = strtoupper((string) ($spec['method'] ?? 'GET'));
            $timeout = max(2, min(12, (int) ($spec['timeout'] ?? 6)));
            $headers = [
                'User-Agent: ' . ($spec['userAgent'] ?? 'WaypostWalkingClub/1.0 (+https://artificialfiretiger.com/waypost)'),
                'Accept: ' . ($spec['accept'] ?? 'application/json, application/gpx+xml, application/xml, text/xml, */*;q=0.8'),
            ];
            if (!empty($spec['referer'])) {
                $headers[] = 'Referer: ' . $spec['referer'];
            }
            if (!empty($spec['contentType'])) {
                $headers[] = 'Content-Type: ' . $spec['contentType'];
            }
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_MAXREDIRS => 0,
                CURLOPT_TIMEOUT => $timeout,
                CURLOPT_CONNECTTIMEOUT => min(4, $timeout),
                CURLOPT_HTTPHEADER => $headers,
            ]);
            if ($method === 'POST') {
                curl_setopt($ch, CURLOPT_POST, true);
                curl_setopt($ch, CURLOPT_POSTFIELDS, (string) ($spec['body'] ?? ''));
            }
            $handles[$key] = $ch;
            curl_multi_add_handle($mh, $ch);
        }

        $running = null;
        do {
            $status = curl_multi_exec($mh, $running);
            if ($running > 0 && $status === CURLM_OK) {
                curl_multi_select($mh, 0.25);
            }
        } while ($running > 0 && $status === CURLM_OK);

        foreach ($handles as $key => $ch) {
            $body = (string) curl_multi_getcontent($ch);
            $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $err = curl_error($ch);
            curl_multi_remove_handle($mh, $ch);
            curl_close($ch);
            if ($err === '' && $code >= 200 && $code < 300 && strlen($body) <= 2500000) {
                $results[$key] = ['ok' => true, 'body' => $body];
            } else {
                $results[$key] = ['ok' => false, 'body' => '', 'error' => $err !== '' ? $err : ('HTTP ' . $code)];
            }
        }
        curl_multi_close($mh);
        return $results;
    }

    foreach ($specs as $key => $spec) {
        $url = (string) ($spec['url'] ?? '');
        if (!isAllowedExternalUrl($url)) {
            $results[$key] = ['ok' => false, 'body' => '', 'error' => 'Disallowed host'];
            continue;
        }
        $method = strtoupper((string) ($spec['method'] ?? 'GET'));
        $timeout = max(2, min(12, (int) ($spec['timeout'] ?? 6)));
        $headerLines = [
            'User-Agent: ' . ($spec['userAgent'] ?? 'WaypostWalkingClub/1.0 (+https://artificialfiretiger.com/waypost)'),
            'Accept: ' . ($spec['accept'] ?? 'application/json, application/gpx+xml, application/xml, text/xml, */*;q=0.8'),
        ];
        if (!empty($spec['referer'])) {
            $headerLines[] = 'Referer: ' . $spec['referer'];
        }
        if (!empty($spec['contentType'])) {
            $headerLines[] = 'Content-Type: ' . $spec['contentType'];
        }
        $ctx = stream_context_create([
            'http' => [
                'method' => $method,
                'header' => implode("\r\n", $headerLines),
                'content' => $method === 'POST' ? (string) ($spec['body'] ?? '') : '',
                'timeout' => $timeout,
                'follow_location' => 0,
                'ignore_errors' => false,
            ],
        ]);
        $raw = @file_get_contents($url, false, $ctx, 0, 2500001);
        if ($raw !== false && strlen($raw) <= 2500000) {
            $results[$key] = ['ok' => true, 'body' => $raw];
        } else {
            $results[$key] = ['ok' => false, 'body' => '', 'error' => 'Request failed'];
        }
    }
    return $results;
}

function fetchExternalSingle(array $spec): array
{
    $res = fetchExternalMulti(['one' => $spec]);
    return $res['one'] ?? ['ok' => false, 'body' => '', 'error' => 'Request failed'];
}

function getGpxCacheDir(): string
{
    $dir = rtrim(sys_get_temp_dir(), '/\\') . DIRECTORY_SEPARATOR . 'waypost_gpx_' . substr(md5(__FILE__), 0, 8);
    if (!is_dir($dir)) {
        @mkdir($dir, 0750, true);
    }
    return $dir;
}

function readGpxTempCache(string $name, int $maxAgeSec): mixed
{
    if (!preg_match('/^[a-zA-Z0-9_-]{1,64}$/', $name)) {
        return null;
    }
    $path = getGpxCacheDir() . DIRECTORY_SEPARATOR . $name . '.json';
    if (!is_file($path)) {
        return null;
    }
    $mtime = @filemtime($path);
    if ($mtime === false || (time() - $mtime) > $maxAgeSec) {
        @unlink($path);
        return null;
    }
    $raw = @file_get_contents($path);
    if ($raw === false) {
        return null;
    }
    $decoded = json_decode($raw, true);
    return json_last_error() === JSON_ERROR_NONE ? $decoded : null;
}

function writeGpxTempCache(string $name, mixed $payload): void
{
    if (!preg_match('/^[a-zA-Z0-9_-]{1,64}$/', $name)) {
        return;
    }
    $dir = getGpxCacheDir();
    $files = @glob($dir . DIRECTORY_SEPARATOR . 'osm_*.json') ?: [];
    if (count($files) > 160) {
        usort($files, static fn(string $a, string $b): int => (@filemtime($a) ?: 0) <=> (@filemtime($b) ?: 0));
        foreach (array_slice($files, 0, count($files) - 120) as $old) {
            @unlink($old);
        }
    }
    $path = $dir . DIRECTORY_SEPARATOR . $name . '.json';
    $encoded = json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if ($encoded !== false) {
        @file_put_contents($path, $encoded, LOCK_EX);
    }
}

function parseGpxXmlSafe(string $xml): array
{
    $tracks = [];
    $waypoints = [];
    $metaName = '';
    $metaDesc = '';

    if (function_exists('simplexml_load_string')) {
        $prevErr = libxml_use_internal_errors(true);
        $doc = @simplexml_load_string($xml, 'SimpleXMLElement', LIBXML_NONET | LIBXML_NOCDATA | LIBXML_NOBLANKS);
        libxml_clear_errors();
        libxml_use_internal_errors($prevErr);

        if ($doc instanceof SimpleXMLElement) {
            if (isset($doc->metadata->name)) {
                $metaName = cleanStr((string) $doc->metadata->name, 120);
            }
            if (isset($doc->metadata->desc)) {
                $metaDesc = cleanStr((string) $doc->metadata->desc, 300);
            }

            foreach ($doc->trk ?? [] as $trk) {
                $pts = [];
                foreach ($trk->trkseg ?? [] as $seg) {
                    foreach ($seg->trkpt ?? [] as $pt) {
                        $attrs = $pt->attributes();
                        $lat = (float) ($attrs['lat'] ?? 999);
                        $lng = (float) ($attrs['lon'] ?? 999);
                        if ($lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) {
                            continue;
                        }
                        $row = ['lat' => $lat, 'lng' => $lng];
                        if (isset($pt->ele) && is_numeric((string) $pt->ele)) {
                            $ele = (float) $pt->ele;
                            if ($ele > -500 && $ele < 9000) {
                                $row['ele'] = $ele;
                            }
                        }
                        $pts[] = $row;
                        if (count($pts) >= 12000) {
                            break 2;
                        }
                    }
                }
                if (count($pts) >= 2) {
                    $tracks[] = [
                        'name' => cleanStr((string) ($trk->name ?? ''), 120),
                        'description' => cleanStr((string) ($trk->desc ?? ''), 300),
                        'points' => $pts,
                    ];
                }
                if (count($tracks) >= 40) {
                    break;
                }
            }

            if (count($tracks) === 0) {
                foreach ($doc->rte ?? [] as $rte) {
                    $pts = [];
                    foreach ($rte->rtept ?? [] as $pt) {
                        $attrs = $pt->attributes();
                        $lat = (float) ($attrs['lat'] ?? 999);
                        $lng = (float) ($attrs['lon'] ?? 999);
                        if ($lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) {
                            continue;
                        }
                        $row = ['lat' => $lat, 'lng' => $lng];
                        if (isset($pt->ele) && is_numeric((string) $pt->ele)) {
                            $ele = (float) $pt->ele;
                            if ($ele > -500 && $ele < 9000) {
                                $row['ele'] = $ele;
                            }
                        }
                        $pts[] = $row;
                        if (count($pts) >= 12000) {
                            break;
                        }
                    }
                    if (count($pts) >= 2) {
                        $tracks[] = [
                            'name' => cleanStr((string) ($rte->name ?? ''), 120),
                            'description' => cleanStr((string) ($rte->desc ?? ''), 300),
                            'points' => $pts,
                        ];
                    }
                    if (count($tracks) >= 20) {
                        break;
                    }
                }
            }

            foreach ($doc->wpt ?? [] as $wpt) {
                $attrs = $wpt->attributes();
                $lat = (float) ($attrs['lat'] ?? 999);
                $lng = (float) ($attrs['lon'] ?? 999);
                if ($lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) {
                    continue;
                }
                $wp = [
                    'lat' => round($lat, 6),
                    'lng' => round($lng, 6),
                    'name' => cleanStr((string) ($wpt->name ?? ''), 80) ?: 'Waypoint',
                ];
                $desc = cleanStr((string) ($wpt->desc ?? ''), 200);
                if ($desc !== '') {
                    $wp['desc'] = $desc;
                }
                if (isset($wpt->ele) && is_numeric((string) $wpt->ele)) {
                    $wp['ele'] = (int) round((float) $wpt->ele);
                }
                $waypoints[] = $wp;
                if (count($waypoints) >= 40) {
                    break;
                }
            }

            return ['tracks' => $tracks, 'waypoints' => $waypoints, 'metaName' => $metaName, 'metaDesc' => $metaDesc];
        }
    }

    // Pure-regex fallback if SimpleXML is absent
    if (preg_match_all('/<trk\b[^>]*>([\s\S]*?)<\/trk>/i', $xml, $trkMatches)) {
        foreach (array_slice($trkMatches[1], 0, 40) as $block) {
            $pts = [];
            if (preg_match_all('/<trkpt\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/trkpt>)/i', $block, $ptMatches, PREG_SET_ORDER)) {
                foreach ($ptMatches as $pm) {
                    if (preg_match('/\blat=["\']([^"\']+)["\']/i', $pm[1], $la) && preg_match('/\blon=["\']([^"\']+)["\']/i', $pm[1], $lo)) {
                        $lat = (float) $la[1];
                        $lng = (float) $lo[1];
                        if ($lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) {
                            continue;
                        }
                        $row = ['lat' => $lat, 'lng' => $lng];
                        if (!empty($pm[2]) && preg_match('/<ele>([^<]+)<\/ele>/i', $pm[2], $el) && is_numeric(trim($el[1]))) {
                            $row['ele'] = (float) trim($el[1]);
                        }
                        $pts[] = $row;
                    }
                }
            }
            if (count($pts) >= 2) {
                $name = preg_match('/<name>([\s\S]*?)<\/name>/i', $block, $nm) ? cleanStr(strip_tags(html_entity_decode($nm[1])), 120) : '';
                $desc = preg_match('/<desc>([\s\S]*?)<\/desc>/i', $block, $dm) ? cleanStr(strip_tags(html_entity_decode($dm[1])), 300) : '';
                $tracks[] = ['name' => $name, 'description' => $desc, 'points' => $pts];
            }
        }
    }

    return ['tracks' => $tracks, 'waypoints' => $waypoints, 'metaName' => $metaName, 'metaDesc' => $metaDesc];
}

function gpxPerpDistance(array $pt, array $start, array $end): float
{
    $dx = $end['lng'] - $start['lng'];
    $dy = $end['lat'] - $start['lat'];
    $lenSq = $dx * $dx + $dy * $dy;
    if ($lenSq == 0.0) {
        return hypot($pt['lng'] - $start['lng'], $pt['lat'] - $start['lat']);
    }
    $t = max(0.0, min(1.0, (($pt['lng'] - $start['lng']) * $dx + ($pt['lat'] - $start['lat']) * $dy) / $lenSq));
    return hypot($pt['lng'] - ($start['lng'] + $t * $dx), $pt['lat'] - ($start['lat'] + $t * $dy));
}

function gpxSimplifyPoints(array $points, int $maxPoints = 420): array
{
    $total = count($points);
    if ($total <= $maxPoints) {
        return $points;
    }
    $step = $total / $maxPoints;
    $result = [];
    $lastIdx = -1;
    for ($i = 0; $i < $total; $i++) {
        if ($i === 0 || $i === $total - 1 || floor($i / $step) !== floor($lastIdx / $step)) {
            $result[] = $points[$i];
            $lastIdx = $i;
        } elseif ($i > 0 && $i < $total - 1 && count($result) > 0) {
            $dist = gpxPerpDistance($points[$i], $result[count($result) - 1], $points[min($total - 1, $i + 1)]);
            if ($dist > 0.0012 && count($result) < $maxPoints + 40) {
                $result[] = $points[$i];
                $lastIdx = $i;
            }
        }
    }
    return array_slice($result, 0, 560);
}

function gpxInferDifficulty(float $distanceKm, float $elevationGainM): string
{
    $score = $distanceKm + $elevationGainM / 120.0;
    if ($score >= 16.0 || $elevationGainM >= 650.0) {
        return 'Strenuous';
    }
    if ($score >= 8.0 || $elevationGainM >= 250.0) {
        return 'Moderate';
    }
    return 'Easy';
}

function computeGpxMetrics(array $rawPoints): array
{
    $distKm = 0.0;
    $gain = 0.0;
    $loss = 0.0;
    $minEle = null;
    $maxEle = null;
    $hasEle = false;
    $prevSmoothedEle = null;
    $withDist = [];

    foreach ($rawPoints as $i => $pt) {
        if ($i > 0) {
            $distKm += gpxHaversineKm((float) $rawPoints[$i - 1]['lat'], (float) $rawPoints[$i - 1]['lng'], (float) $pt['lat'], (float) $pt['lng']);
        }
        $row = [
            'lat' => round((float) $pt['lat'], 6),
            'lng' => round((float) $pt['lng'], 6),
            'distKm' => round($distKm, 3),
        ];
        if (isset($pt['ele']) && is_numeric($pt['ele'])) {
            $hasEle = true;
            $ele = round((float) $pt['ele'], 1);
            $row['ele'] = $ele;
            if ($minEle === null || $ele < $minEle) {
                $minEle = $ele;
            }
            if ($maxEle === null || $ele > $maxEle) {
                $maxEle = $ele;
            }
            if ($prevSmoothedEle === null) {
                $prevSmoothedEle = $ele;
            } else {
                $delta = $ele - $prevSmoothedEle;
                if (abs($delta) >= 2.5) {
                    if ($delta > 0) {
                        $gain += $delta;
                    } else {
                        $loss += abs($delta);
                    }
                    $prevSmoothedEle = $ele;
                }
            }
        }
        $withDist[] = $row;
    }

    $start = $withDist[0];
    $end = $withDist[count($withDist) - 1];
    $gapKm = gpxHaversineKm((float) $start['lat'], (float) $start['lng'], (float) $end['lat'], (float) $end['lng']);
    $isLoop = count($withDist) > 4 && $gapKm < max(0.35, $distKm * 0.08);
    $simplified = gpxSimplifyPoints($withDist, 420);

    $lats = array_column($simplified, 'lat');
    $lngs = array_column($simplified, 'lng');
    $distanceKm = round($distKm, 2);
    $elevationGainM = $hasEle ? (int) round($gain) : 0;
    $elevationLossM = $hasEle ? (int) round($loss) : 0;
    $estimatedMinutes = max(15, (int) (round((($distanceKm / 5.0 + $elevationGainM / 600.0) * 60.0) / 5.0) * 5));

    return [
        'points' => $simplified,
        'distanceKm' => $distanceKm,
        'elevationGainM' => $elevationGainM,
        'elevationLossM' => $elevationLossM,
        'minElevationM' => $minEle !== null ? (int) round($minEle) : null,
        'maxElevationM' => $maxEle !== null ? (int) round($maxEle) : null,
        'estimatedMinutes' => $estimatedMinutes,
        'isLoop' => $isLoop,
        'bounds' => [
            'north' => max($lats),
            'south' => min($lats),
            'east' => max($lngs),
            'west' => min($lngs),
        ],
    ];
}

function enrichPointsWithOpenTopoData(array $rawPoints): array
{
    $total = count($rawPoints);
    if ($total < 2) {
        return $rawPoints;
    }
    $withEleCount = 0;
    foreach ($rawPoints as $p) {
        if (isset($p['ele']) && is_numeric($p['ele'])) {
            $withEleCount++;
        }
    }
    if ($withEleCount >= max(2, (int) floor($total * 0.2))) {
        return $rawPoints;
    }

    $maxSamples = 60;
    $sampleIndices = [];
    if ($total <= $maxSamples) {
        for ($i = 0; $i < $total; $i++) {
            $sampleIndices[] = $i;
        }
    } else {
        for ($k = 0; $k < $maxSamples; $k++) {
            $idx = (int) round(($k * ($total - 1)) / ($maxSamples - 1));
            if (end($sampleIndices) !== $idx) {
                $sampleIndices[] = $idx;
            }
        }
    }

    $locParts = [];
    foreach ($sampleIndices as $idx) {
        $locParts[] = number_format((float) $rawPoints[$idx]['lat'], 5, '.', '') . ',' . number_format((float) $rawPoints[$idx]['lng'], 5, '.', '');
    }
    $url = 'https://api.opentopodata.org/v1/srtm90m?locations=' . rawurlencode(implode('|', $locParts));
    $resp = fetchExternalSingle(['url' => $url, 'timeout' => 5, 'accept' => 'application/json']);
    if (empty($resp['ok'])) {
        return $rawPoints;
    }
    $decoded = json_decode((string) $resp['body'], true);
    $results = is_array($decoded['results'] ?? null) ? $decoded['results'] : [];
    $sampled = [];
    foreach ($sampleIndices as $k => $ptIdx) {
        $ele = $results[$k]['elevation'] ?? null;
        if (is_numeric($ele)) {
            $sampled[] = ['idx' => $ptIdx, 'ele' => (float) $ele];
        }
    }
    if (count($sampled) < 2) {
        return $rawPoints;
    }

    $enriched = $rawPoints;
    $countSampled = count($sampled);
    for ($s = 0; $s < $countSampled; $s++) {
        $curr = $sampled[$s];
        $enriched[$curr['idx']]['ele'] = $curr['ele'];
        if ($s === 0 && $curr['idx'] > 0) {
            for ($i = 0; $i < $curr['idx']; $i++) {
                $enriched[$i]['ele'] = $curr['ele'];
            }
        }
        if ($s + 1 < $countSampled) {
            $next = $sampled[$s + 1];
            $span = $next['idx'] - $curr['idx'];
            for ($i = $curr['idx'] + 1; $i < $next['idx']; $i++) {
                $t = ($i - $curr['idx']) / $span;
                $enriched[$i]['ele'] = $curr['ele'] + ($next['ele'] - $curr['ele']) * $t;
            }
        } elseif ($curr['idx'] < $total - 1) {
            for ($i = $curr['idx'] + 1; $i < $total; $i++) {
                $enriched[$i]['ele'] = $curr['ele'];
            }
        }
    }
    return $enriched;
}

function extractWaymarkedPointsRecursive(mixed $node, array &$pts): void
{
    if (!is_array($node)) {
        return;
    }
    if (array_is_list($node)) {
        foreach ($node as $item) {
            extractWaymarkedPointsRecursive($item, $pts);
        }
        return;
    }
    $reverse = ((int) ($node['direction'] ?? 0)) === -1;
    $geom = is_array($node['geometry'] ?? null) ? $node['geometry'] : null;
    $pushLine = static function (array $coords, bool $rev) use (&$pts): void {
        $list = $rev ? array_reverse($coords) : $coords;
        foreach ($list as $pair) {
            if (!is_array($pair) || count($pair) < 2) {
                continue;
            }
            $ll = gpxMercatorToLonLat((float) $pair[0], (float) $pair[1]);
            if ($ll['lat'] < -90 || $ll['lat'] > 90 || $ll['lng'] < -180 || $ll['lng'] > 180) {
                continue;
            }
            $cnt = count($pts);
            if ($cnt === 0 || abs($pts[$cnt - 1]['lat'] - $ll['lat']) > 1e-6 || abs($pts[$cnt - 1]['lng'] - $ll['lng']) > 1e-6) {
                $pts[] = $ll;
            }
        }
    };
    if ($geom !== null) {
        if (($geom['type'] ?? '') === 'LineString' && is_array($geom['coordinates'] ?? null)) {
            $pushLine($geom['coordinates'], $reverse);
        } elseif (($geom['type'] ?? '') === 'MultiLineString' && is_array($geom['coordinates'] ?? null)) {
            $lines = $reverse ? array_reverse($geom['coordinates']) : $geom['coordinates'];
            foreach ($lines as $line) {
                if (is_array($line)) {
                    $pushLine($line, $reverse);
                }
            }
        }
    }
    foreach (['ways', 'main', 'branches', 'subroutes'] as $childKey) {
        if (is_array($node[$childKey] ?? null)) {
            extractWaymarkedPointsRecursive($node[$childKey], $pts);
        }
    }
}

function stitchWaySegmentsPhp(array $segments): array
{
    $remaining = array_values(array_filter($segments, static fn(array $s): bool => count($s) >= 2));
    if (count($remaining) === 0) {
        return [];
    }
    $merged = array_shift($remaining);
    while (count($remaining) > 0 && count($merged) < 25000) {
        $head = $merged[0];
        $tail = $merged[count($merged) - 1];
        $bestIdx = 0;
        $bestMode = 'append-fwd';
        $bestDist = INF;
        foreach ($remaining as $i => $seg) {
            $sStart = $seg[0];
            $sEnd = $seg[count($seg) - 1];
            $d1 = gpxHaversineKm((float) $tail['lat'], (float) $tail['lng'], (float) $sStart['lat'], (float) $sStart['lng']);
            if ($d1 < $bestDist) {
                $bestDist = $d1;
                $bestIdx = $i;
                $bestMode = 'append-fwd';
            }
            $d2 = gpxHaversineKm((float) $tail['lat'], (float) $tail['lng'], (float) $sEnd['lat'], (float) $sEnd['lng']);
            if ($d2 < $bestDist) {
                $bestDist = $d2;
                $bestIdx = $i;
                $bestMode = 'append-rev';
            }
            $d3 = gpxHaversineKm((float) $sEnd['lat'], (float) $sEnd['lng'], (float) $head['lat'], (float) $head['lng']);
            if ($d3 < $bestDist) {
                $bestDist = $d3;
                $bestIdx = $i;
                $bestMode = 'prepend-fwd';
            }
            $d4 = gpxHaversineKm((float) $sStart['lat'], (float) $sStart['lng'], (float) $head['lat'], (float) $head['lng']);
            if ($d4 < $bestDist) {
                $bestDist = $d4;
                $bestIdx = $i;
                $bestMode = 'prepend-rev';
            }
        }
        $chosen = $remaining[$bestIdx];
        array_splice($remaining, $bestIdx, 1);
        if ($bestMode === 'append-fwd') {
            array_push($merged, ...$chosen);
        } elseif ($bestMode === 'append-rev') {
            array_push($merged, ...array_reverse($chosen));
        } elseif ($bestMode === 'prepend-fwd') {
            array_unshift($merged, ...$chosen);
        } else {
            array_unshift($merged, ...array_reverse($chosen));
        }
    }
    return $merged;
}

function getHikingRepublicListPhp(): array
{
    $cached = readGpxTempCache('hiking_republic_list', 1800);
    if (is_array($cached)) {
        return $cached;
    }
    $resp = fetchExternalSingle(['url' => 'https://hikingrepublic.org/api/hikes.json', 'timeout' => 5, 'accept' => 'application/json']);
    if (empty($resp['ok'])) {
        return [];
    }
    $raw = json_decode((string) $resp['body'], true);
    if (!is_array($raw)) {
        return [];
    }
    $items = [];
    foreach ($raw as $row) {
        if (!is_array($row)) {
            continue;
        }
        $id = cleanStr($row['id'] ?? '', 64);
        $name = cleanStr($row['name'] ?? '', 120);
        $gpx = cleanStr($row['gpx'] ?? '', 240);
        if (!preg_match('/^[a-zA-Z0-9_-]{1,64}$/', $id) || $name === '' || !str_starts_with($gpx, 'https://hikingrepublic.org/gpx/')) {
            continue;
        }
        $start = null;
        if (is_array($row['start'] ?? null) && is_numeric($row['start']['lat'] ?? null) && is_numeric($row['start']['lon'] ?? $row['start']['lng'] ?? null)) {
            $start = ['lat' => (float) $row['start']['lat'], 'lng' => (float) ($row['start']['lon'] ?? $row['start']['lng'])];
        }
        $rawUrl = cleanStr($row['url'] ?? '', 240);
        $items[] = [
            'id' => $id,
            'name' => $name,
            'region' => cleanStr($row['region'] ?? '', 100),
            'from' => cleanStr($row['from'] ?? '', 80),
            'to' => cleanStr($row['to'] ?? '', 80),
            'teaser' => cleanStr($row['teaser'] ?? '', 300),
            'loop' => !empty($row['loop']),
            'km' => is_numeric($row['km'] ?? null) ? round((float) $row['km'], 1) : 0.0,
            'ascent' => is_numeric($row['ascent'] ?? null) ? (int) round((float) $row['ascent']) : null,
            'start' => $start,
            'gpx' => $gpx,
            'url' => str_starts_with($rawUrl, 'https://hikingrepublic.org/') ? $rawUrl : 'https://hikingrepublic.org/',
        ];
    }
    writeGpxTempCache('hiking_republic_list', $items);
    return $items;
}

// Route resolution works in subdirectories (e.g. /waypost/api/walks),
// PATH_INFO (/php/api.php/api/walks), or query param (?route=/api/walks).
$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$rawRoute = (isset($_GET['route']) && is_string($_GET['route']) && trim($_GET['route']) !== '')
    ? $_GET['route']
    : ($_SERVER['PATH_INFO'] ?? parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH));
$route = (string) $rawRoute;
$apiPos = strpos($route, '/api/');
if ($apiPos !== false) {
    $route = substr($route, $apiPos);
}
$route = '/' . trim($route, '/');

if ($method === 'GET' && $route === '/api/bootstrap') {
    $walks = array_map('normalizeWalk', readJson($dataDir, 'walks.json', []));
    $routes = readJson($dataDir, 'routes.json', []);
    $members = readJson($dataDir, 'members.json', []);
    $publicMembers = array_map(
        static fn(array $m): array => ['id' => $m['id'], 'name' => $m['name']],
        is_array($members) ? $members : []
    );
    respond(200, [
        'walks' => $walks,
        'routes' => $routes,
        'members' => $publicMembers,
        'memberCount' => count($publicMembers),
    ]);
}

if ($method === 'POST' && $route === '/api/auth/login') {
    $body = readBody();
    $email = strtolower(cleanStr($body['email'] ?? '', 140));
    $id = cleanStr($body['id'] ?? '', 48);
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || $id === '') {
        respond(400, ['error' => 'Please enter both your email address and member ID.']);
    }
    $members = readJson($dataDir, 'members.json', []);
    $matched = null;
    foreach ($members as $m) {
        $emailMatch = hash_equals(strtolower(trim((string) ($m['email'] ?? ''))), $email);
        $idMatch = hash_equals(strtolower(trim((string) ($m['id'] ?? ''))), strtolower($id));
        if ($emailMatch && $idMatch) {
            $matched = $m;
        }
    }
    if ($matched === null) {
        respond(401, ['error' => 'No matching member found for that email and member ID.']);
    }
    $token = issueSession($dataDir, 'member', ['id' => (string) $matched['id'], 'name' => (string) $matched['name']]);
    respond(200, [
        'token' => $token,
        'role' => 'member',
        'member' => ['id' => (string) $matched['id'], 'name' => (string) $matched['name']],
    ]);
}

if ($method === 'GET' && $route === '/api/auth/me') {
    $session = getSession($dataDir);
    if ($session === null) {
        respond(401, ['error' => 'Not signed in.']);
    }
    respond(200, [
        'role' => $session['role'],
        'member' => ($session['role'] === 'member' && ($session['memberId'] ?? '') !== '')
            ? ['id' => $session['memberId'], 'name' => $session['memberName']]
            : null,
    ]);
}

if ($method === 'POST' && $route === '/api/auth/logout') {
    $token = getBearerToken();
    if ($token !== '') {
        $sessions = readJson($dataDir, 'sessions.json', []);
        unset($sessions[hash('sha256', $token)]);
        writeJsonAtomic($dataDir, 'sessions.json', $sessions);
    }
    respond(200, ['ok' => true]);
}

if ($method === 'GET' && $route === '/api/walks') {
    respond(200, array_map('normalizeWalk', readJson($dataDir, 'walks.json', [])));
}

if ($method === 'POST' && $route === '/api/walks') {
    $actor = requireAnySession($dataDir);
    $walk = sanitizeWalk(readBody());
    if ($walk === null) {
        respond(400, ['error' => 'Invalid walk details.']);
    }
    if ($actor['role'] === 'member' && ($actor['memberName'] ?? '') !== '') {
        $walk['createdBy'] = $actor['memberName'];
        $walk['createdById'] = $actor['memberId'];
    }
    $walk['comments'] = [];
    $walk['history'] = [buildWalkHistoryEntry($actor, 'created', 'Walk published')];
    $walks = readJson($dataDir, 'walks.json', []);
    $next = array_values(array_filter($walks, static fn(array $w): bool => ($w['id'] ?? '') !== $walk['id']));
    array_unshift($next, normalizeWalk($walk));
    writeJsonAtomic($dataDir, 'walks.json', $next);
    respond(201, normalizeWalk($walk));
}

if ($method === 'PUT' && preg_match('#^/api/walks/([a-zA-Z0-9_-]{1,48})$#', $route, $m)) {
    $actor = requireAnySession($dataDir);
    $rawBody = readBody();
    $walk = sanitizeWalk($rawBody, $m[1]);
    if ($walk === null) {
        respond(400, ['error' => 'Invalid walk details.']);
    }
    $notifyInterested = !empty($rawBody['notifyInterested']);
    $updateNote = cleanCommentBody($rawBody['updateNote'] ?? '', 400);

    $walks = readJson($dataDir, 'walks.json', []);
    $routes = readJson($dataDir, 'routes.json', []);
    $found = false;
    $updatedWalk = null;
    $emailNotification = null;

    foreach ($walks as $idx => $existing) {
        if (($existing['id'] ?? '') === $m[1]) {
            if (!canManageWalk($actor, $existing)) {
                respond(403, ['error' => 'Only the walk owner, the walk leader, or an admin can edit this walk.']);
            }
            $prevStatus = (($existing['status'] ?? 'scheduled') === 'cancelled') ? 'cancelled' : 'scheduled';
            $nextStatus = $walk['status'] ?? $prevStatus;
            $statusChanged = $nextStatus !== $prevStatus;
            $walk['createdBy'] = (string) ($existing['createdBy'] ?? $walk['createdBy']);
            if (isset($existing['createdById'])) {
                $walk['createdById'] = (string) $existing['createdById'];
            }
            $walk['createdAt'] = (string) ($existing['createdAt'] ?? $walk['createdAt']);
            if ($actor['role'] !== 'admin' && is_array($existing['interestedMembers'] ?? null)) {
                $walk['interestedMembers'] = $existing['interestedMembers'];
            }
            $walk['comments'] = is_array($existing['comments'] ?? null) ? array_values($existing['comments']) : [];
            $walk['status'] = $nextStatus;
            if ($statusChanged) {
                $walk['statusUpdatedAt'] = gmdate('c');
            } elseif (isset($existing['statusUpdatedAt'])) {
                $walk['statusUpdatedAt'] = $existing['statusUpdatedAt'];
            }

            $changes = computeWalkChanges($existing, $walk, is_array($routes) ? $routes : []);
            $existingHistory = is_array($existing['history'] ?? null) ? array_values($existing['history']) : [];
            $nextHistory = $existingHistory;

            if (count($changes) > 0 || $updateNote !== '' || $notifyInterested) {
                $labels = array_map(static fn(array $c): string => strtolower((string) ($c['label'] ?? $c['field'])), $changes);
                if (count($changes) === 1 && ($changes[0]['field'] ?? '') === 'status') {
                    $summary = 'Marked walk as ' . $nextStatus;
                } elseif (count($labels) > 0) {
                    $summary = 'Updated ' . implode(', ', array_slice($labels, 0, 3))
                        . (count($labels) > 3 ? ' +' . (count($labels) - 3) . ' more' : '');
                } else {
                    $summary = 'Sent update to interested walkers';
                }

                $entryType = ($statusChanged && count($changes) === 1) ? 'status' : 'edited';
                $effectiveNote = $updateNote !== '' ? $updateNote : ($statusChanged ? (string) ($walk['statusNote'] ?? '') : '');

                $emailNotification = $notifyInterested
                    ? notifyInterestedByEmail($dataDir, $walk, $actor, $effectiveNote, $changes)
                    : null;

                $sentCount = (int) ($emailNotification['sentCount'] ?? 0);
                $nextHistory[] = buildWalkHistoryEntry(
                    $actor,
                    $entryType,
                    $summary,
                    $updateNote,
                    $changes,
                    $sentCount,
                    $notifyInterested
                );
                if (count($nextHistory) > 200) {
                    $nextHistory = array_slice($nextHistory, -200);
                }
            }

            $walk['history'] = $nextHistory;
            $walks[$idx] = normalizeWalk($walk);
            $updatedWalk = $walks[$idx];
            $found = true;
            break;
        }
    }
    if (!$found || $updatedWalk === null) {
        respond(404, ['error' => 'Walk not found.']);
    }
    writeJsonAtomic($dataDir, 'walks.json', $walks);
    respond(200, ['walk' => $updatedWalk, 'emailNotification' => $emailNotification]);
}

if ($method === 'POST' && preg_match('#^/api/walks/([a-zA-Z0-9_-]{1,48})/status$#', $route, $m)) {
    $actor = requireAnySession($dataDir);
    $body = readBody();
    $nextStatus = (($body['status'] ?? '') === 'cancelled' || ($body['status'] ?? '') === 'scheduled') ? $body['status'] : '';
    if ($nextStatus === '') {
        respond(400, ['error' => 'Status must be "scheduled" or "cancelled".']);
    }
    $note = cleanStr($body['note'] ?? '', 400);
    $notifyInterested = !empty($body['notifyInterested']);

    $walks = readJson($dataDir, 'walks.json', []);
    foreach ($walks as $idx => $existing) {
        if (($existing['id'] ?? '') === $m[1]) {
            if (!canManageWalk($actor, $existing)) {
                respond(403, ['error' => 'Only the walk owner, the walk leader, or an admin can update walk status.']);
            }
            $prevStatus = (($existing['status'] ?? 'scheduled') === 'cancelled') ? 'cancelled' : 'scheduled';
            $changes = $prevStatus !== $nextStatus
                ? [['field' => 'status', 'label' => 'Status', 'from' => $prevStatus, 'to' => $nextStatus]]
                : [];
            $summary = $prevStatus !== $nextStatus
                ? 'Marked walk as ' . $nextStatus
                : 'Updated ' . $nextStatus . ' status note';

            $existing['status'] = $nextStatus;
            $existing['statusNote'] = $note;
            $existing['statusUpdatedAt'] = gmdate('c');

            $emailNotification = $notifyInterested
                ? notifyInterestedByEmail($dataDir, $existing, $actor, $note, $changes)
                : null;
            $sentCount = (int) ($emailNotification['sentCount'] ?? 0);

            $existingHistory = is_array($existing['history'] ?? null) ? array_values($existing['history']) : [];
            $existingHistory[] = buildWalkHistoryEntry(
                $actor,
                'status',
                $summary,
                $note,
                $changes,
                $sentCount,
                $notifyInterested
            );
            if (count($existingHistory) > 200) {
                $existingHistory = array_slice($existingHistory, -200);
            }
            $existing['history'] = $existingHistory;

            $walks[$idx] = normalizeWalk($existing);
            writeJsonAtomic($dataDir, 'walks.json', $walks);
            respond(200, ['walk' => $walks[$idx], 'emailNotification' => $emailNotification]);
        }
    }
    respond(404, ['error' => 'Walk not found.']);
}

if ($method === 'DELETE' && preg_match('#^/api/walks/([a-zA-Z0-9_-]{1,48})$#', $route, $m)) {
    $actor = requireAnySession($dataDir);
    $walks = readJson($dataDir, 'walks.json', []);
    $found = null;
    foreach ($walks as $w) {
        if (($w['id'] ?? '') === $m[1]) {
            $found = $w;
            break;
        }
    }
    if ($found === null) {
        respond(404, ['error' => 'Walk not found.']);
    }
    if (!canManageWalk($actor, $found)) {
        respond(403, ['error' => 'Only the walk owner, the walk leader, or an admin can delete this walk.']);
    }
    $next = array_values(array_filter($walks, static fn(array $w): bool => ($w['id'] ?? '') !== $m[1]));
    writeJsonAtomic($dataDir, 'walks.json', $next);
    respond(200, ['ok' => true]);
}

if ($method === 'POST' && preg_match('#^/api/walks/([a-zA-Z0-9_-]{1,48})/interest$#', $route, $m)) {
    $actor = requireAnySession($dataDir);
    $body = readBody();
    $requestedName = cleanStr($body['memberName'] ?? '', 80);
    $memberName = $actor['role'] === 'admin'
        ? ($requestedName !== '' ? $requestedName : 'Admin')
        : trim((string) ($actor['memberName'] ?? ''));
    if ($memberName === '') {
        respond(400, ['error' => 'Member name is required.']);
    }
    $walks = readJson($dataDir, 'walks.json', []);
    foreach ($walks as $idx => $walk) {
        if (($walk['id'] ?? '') === $m[1]) {
            $list = is_array($walk['interestedMembers'] ?? null) ? $walk['interestedMembers'] : [];
            $added = false;
            if (in_array($memberName, $list, true)) {
                $list = array_values(array_filter($list, static fn(string $n): bool => $n !== $memberName));
            } else {
                $list[] = $memberName;
                $added = true;
            }
            $walks[$idx]['interestedMembers'] = $list;
            writeJsonAtomic($dataDir, 'walks.json', $walks);
            $normalized = normalizeWalk($walks[$idx]);
            if ($added) {
                $normalized['emailNotification'] = sendInterestConfirmationEmail(
                    $dataDir,
                    $normalized,
                    $actor,
                    $memberName,
                    $body['basePath'] ?? ''
                );
            }
            respond(200, $normalized);
        }
    }
    respond(404, ['error' => 'Walk not found.']);
}

if ($method === 'POST' && preg_match('#^/api/walks/([a-zA-Z0-9_-]{1,48})/comments$#', $route, $m)) {
    $actor = requireAnySession($dataDir);
    $body = readBody();
    $text = cleanCommentBody($body['body'] ?? '', 1000);
    if ($text === '') {
        respond(400, ['error' => 'Please write a comment before posting.']);
    }
    $authorName = $actor['role'] === 'admin'
        ? 'Admin'
        : trim((string) ($actor['memberName'] ?? ''));
    if ($authorName === '') {
        respond(400, ['error' => 'Unable to determine comment author.']);
    }
    $walks = readJson($dataDir, 'walks.json', []);
    foreach ($walks as $idx => $walk) {
        if (($walk['id'] ?? '') === $m[1]) {
            $comments = is_array($walk['comments'] ?? null) ? array_values($walk['comments']) : [];
            if (count($comments) >= 200) {
                respond(400, ['error' => 'This walk has reached the maximum of 200 comments.']);
            }
            $comment = [
                'id' => 'cmt-' . (string) round(microtime(true) * 1000) . '-' . bin2hex(random_bytes(4)),
                'authorName' => $authorName,
                'body' => $text,
                'createdAt' => gmdate('c'),
            ];
            if ($actor['role'] === 'member' && ($actor['memberId'] ?? '') !== '') {
                $comment['authorId'] = (string) $actor['memberId'];
            }
            if ($actor['role'] === 'admin') {
                $comment['isAdmin'] = true;
            }
            $comments[] = $comment;
            $walks[$idx]['comments'] = $comments;
            writeJsonAtomic($dataDir, 'walks.json', $walks);
            respond(201, normalizeWalk($walks[$idx]));
        }
    }
    respond(404, ['error' => 'Walk not found.']);
}

if ($method === 'DELETE' && preg_match('#^/api/walks/([a-zA-Z0-9_-]{1,48})/comments/([a-zA-Z0-9_-]{1,64})$#', $route, $m)) {
    $actor = requireAnySession($dataDir);
    $walks = readJson($dataDir, 'walks.json', []);
    foreach ($walks as $idx => $walk) {
        if (($walk['id'] ?? '') === $m[1]) {
            $comments = is_array($walk['comments'] ?? null) ? array_values($walk['comments']) : [];
            $foundComment = null;
            foreach ($comments as $c) {
                if (($c['id'] ?? '') === $m[2]) {
                    $foundComment = $c;
                    break;
                }
            }
            if ($foundComment === null) {
                respond(404, ['error' => 'Comment not found.']);
            }
            $isAuthor = $actor['role'] === 'member'
                && ($foundComment['authorId'] ?? '') !== ''
                && ($actor['memberId'] ?? '') !== ''
                && (string) $foundComment['authorId'] === (string) $actor['memberId'];
            if (!$isAuthor && !canManageWalk($actor, $walk)) {
                respond(403, ['error' => 'Only the comment author, walk owner, walk leader, or an admin can delete this comment.']);
            }
            $nextComments = array_values(array_filter(
                $comments,
                static fn(array $c): bool => ($c['id'] ?? '') !== $m[2]
            ));
            $walks[$idx]['comments'] = $nextComments;
            writeJsonAtomic($dataDir, 'walks.json', $walks);
            respond(200, normalizeWalk($walks[$idx]));
        }
    }
    respond(404, ['error' => 'Walk not found.']);
}

if ($method === 'GET' && $route === '/api/routes') {
    respond(200, readJson($dataDir, 'routes.json', []));
}

if ($method === 'POST' && $route === '/api/routes') {
    $actor = getSession($dataDir);
    $sanitized = sanitizeRoute(readBody());
    if ($sanitized === null) {
        respond(400, ['error' => 'Invalid GPX route payload. Need a name and at least two valid track points.']);
    }
    if ($actor !== null && ($actor['role'] ?? '') === 'member' && !empty($actor['memberName']) && !empty($actor['memberId'])) {
        $sanitized['uploadedBy'] = (string) $actor['memberName'];
        $sanitized['uploadedById'] = (string) $actor['memberId'];
    }

    $routes = readJson($dataDir, 'routes.json', []);
    $next = array_values(array_filter($routes, static fn(array $r): bool => ($r['id'] ?? '') !== $sanitized['id']));
    array_unshift($next, $sanitized);
    writeJsonAtomic($dataDir, 'routes.json', $next);
    respond(201, $sanitized);
}

if ($method === 'PUT' && preg_match('#^/api/routes/([a-zA-Z0-9_-]{1,48})$#', $route, $m)) {
    $actor = requireAnySession($dataDir);
    $body = readBody();
    $body['id'] = $m[1];
    $candidate = sanitizeRoute($body);
    if ($candidate === null) {
        respond(400, ['error' => 'Invalid GPX route payload.']);
    }

    $routes = readJson($dataDir, 'routes.json', []);
    $found = false;
    foreach ($routes as $idx => $existing) {
        if (($existing['id'] ?? '') !== $m[1]) {
            continue;
        }
        $found = true;
        if (!canManageRoute($actor, $existing)) {
            respond(403, ['error' => 'Only the GPX route owner or an admin can edit and overwrite this route.']);
        }
        $candidate['id'] = (string) $existing['id'];
        $candidate['uploadedBy'] = (string) ($existing['uploadedBy'] ?? $candidate['uploadedBy']);
        if (!empty($existing['uploadedById'])) {
            $candidate['uploadedById'] = (string) $existing['uploadedById'];
        }
        $candidate['uploadedAt'] = (string) ($existing['uploadedAt'] ?? $candidate['uploadedAt']);
        if (!empty($existing['coverImage']) && empty($candidate['coverImage'])) {
            $candidate['coverImage'] = (string) $existing['coverImage'];
        }
        $routes[$idx] = $candidate;
        writeJsonAtomic($dataDir, 'routes.json', $routes);
        respond(200, $candidate);
    }
    if (!$found) {
        respond(404, ['error' => 'Route not found.']);
    }
}

if ($method === 'DELETE' && preg_match('#^/api/routes/([a-zA-Z0-9_-]{1,48})$#', $route, $m)) {
    $routes = readJson($dataDir, 'routes.json', []);
    $nextRoutes = array_values(array_filter($routes, static fn(array $r): bool => ($r['id'] ?? '') !== $m[1]));
    if (count($nextRoutes) === count($routes)) {
        respond(404, ['error' => 'Route not found.']);
    }
    writeJsonAtomic($dataDir, 'routes.json', $nextRoutes);
    $walks = readJson($dataDir, 'walks.json', []);
    foreach ($walks as $idx => $w) {
        if (($w['routeId'] ?? '') === $m[1]) {
            unset($walks[$idx]['routeId']);
        }
    }
    writeJsonAtomic($dataDir, 'walks.json', $walks);
    respond(200, ['ok' => true]);
}

function buildOsmPlaceParts(array $rawParts): array
{
    $out = [];
    $seen = [];
    foreach ($rawParts as $raw) {
        $cleaned = cleanStr($raw ?? '', 120);
        if ($cleaned === '') {
            continue;
        }
        $key = strtolower($cleaned);
        if (isset($seen[$key])) {
            continue;
        }
        $seen[$key] = true;
        $out[] = $cleaned;
    }
    return $out;
}

if ($method === 'GET' && $route === '/api/places/search') {
    $actor = requireAnySession($dataDir);
    $q = cleanStr($_GET['q'] ?? '', 120);
    if (strlen($q) < 2) {
        respond(200, ['suggestions' => []]);
    }

    $rawLat = isset($_GET['lat']) && is_numeric($_GET['lat']) ? (float) $_GET['lat'] : 999.0;
    $rawLng = isset($_GET['lng']) && is_numeric($_GET['lng']) ? (float) $_GET['lng'] : 999.0;
    $hasBias = $rawLat >= -90.0 && $rawLat <= 90.0 && $rawLng >= -180.0 && $rawLng <= 180.0;

    $suggestions = [];
    $seenKeys = [];
    $pushSuggestion = function (array $item) use (&$suggestions, &$seenKeys): void {
        $key = strtolower($item['name']) . '::' . number_format($item['coordinates']['lat'], 3, '.', '') . ',' . number_format($item['coordinates']['lng'], 3, '.', '');
        if (isset($seenKeys[$key])) {
            return;
        }
        $seenKeys[$key] = true;
        $suggestions[] = $item;
    };

    $photonQuery = ['q' => $q, 'limit' => '6', 'lang' => 'en'];
    if ($hasBias) {
        $photonQuery['lat'] = number_format($rawLat, 5, '.', '');
        $photonQuery['lon'] = number_format($rawLng, 5, '.', '');
    }
    $photonResp = fetchExternalSingle([
        'url' => 'https://photon.komoot.io/api/?' . http_build_query($photonQuery),
        'timeout' => 5,
        'accept' => 'application/json, */*;q=0.8',
    ]);
    if ($photonResp['ok']) {
        $photonData = json_decode($photonResp['body'], true);
        if (is_array($photonData) && is_array($photonData['features'] ?? null)) {
            foreach ($photonData['features'] as $feature) {
                $coords = $feature['geometry']['coordinates'] ?? null;
                if (!is_array($coords) || count($coords) < 2) {
                    continue;
                }
                if (!is_numeric($coords[0] ?? null) || !is_numeric($coords[1] ?? null)) {
                    continue;
                }
                $lng = (float) $coords[0];
                $lat = (float) $coords[1];
                $props = is_array($feature['properties'] ?? null) ? $feature['properties'] : [];
                $house = cleanStr($props['housenumber'] ?? '', 20);
                $street = cleanStr($props['street'] ?? '', 80);
                $streetLine = trim($house . ' ' . $street);
                $primary = cleanStr($props['name'] ?? '', 100)
                    ?: $streetLine
                    ?: cleanStr($props['locality'] ?? '', 80)
                    ?: cleanStr($props['city'] ?? '', 80)
                    ?: cleanStr($props['county'] ?? '', 80);
                if ($primary === '') {
                    continue;
                }
                $contextParts = buildOsmPlaceParts([
                    $primary,
                    ($streetLine !== '' && $streetLine !== $primary) ? $streetLine : '',
                    $props['locality'] ?? '',
                    $props['district'] ?? '',
                    $props['city'] ?? '',
                    $props['county'] ?? '',
                    $props['state'] ?? '',
                    $props['country'] ?? '',
                ]);
                $address = implode(', ', $contextParts);
                $osmType = cleanStr($props['osm_type'] ?? 'p', 8) ?: 'p';
                $osmId = cleanStr((string) ($props['osm_id'] ?? count($suggestions)), 32);
                $shortName = count($contextParts) >= 2 ? ($contextParts[0] . ', ' . $contextParts[1]) : $primary;
                $pushSuggestion([
                    'id' => 'photon-' . $osmType . '-' . $osmId,
                    'name' => $shortName,
                    'address' => $address,
                    'coordinates' => ['lat' => round($lat, 6), 'lng' => round($lng, 6)],
                ]);
            }
        }
    }

    if (count($suggestions) === 0) {
        $nomQuery = [
            'format' => 'jsonv2',
            'q' => $q,
            'limit' => '6',
            'addressdetails' => '1',
            'accept-language' => 'en',
        ];
        if ($hasBias) {
            $delta = 1.2;
            $nomQuery['viewbox'] = implode(',', [
                number_format(max(-180.0, $rawLng - $delta), 4, '.', ''),
                number_format(min(90.0, $rawLat + $delta), 4, '.', ''),
                number_format(min(180.0, $rawLng + $delta), 4, '.', ''),
                number_format(max(-90.0, $rawLat - $delta), 4, '.', ''),
            ]);
        }
        $nomResp = fetchExternalSingle([
            'url' => 'https://nominatim.openstreetmap.org/search?' . http_build_query($nomQuery),
            'timeout' => 6,
            'accept' => 'application/json, */*;q=0.8',
        ]);
        if (!$nomResp['ok'] && count($suggestions) === 0) {
            respond(502, ['error' => 'Place search is temporarily unavailable.']);
        }
        if ($nomResp['ok']) {
            $nomList = json_decode($nomResp['body'], true);
            if (is_array($nomList)) {
                foreach ($nomList as $item) {
                    if (!is_array($item) || !is_numeric($item['lat'] ?? null) || !is_numeric($item['lon'] ?? null)) {
                        continue;
                    }
                    $lat = (float) $item['lat'];
                    $lng = (float) $item['lon'];
                    $displayParts = array_values(array_filter(array_map(
                        fn ($s) => cleanStr($s, 100),
                        explode(',', (string) ($item['display_name'] ?? ''))
                    ), fn ($s) => $s !== ''));
                    $addrObj = is_array($item['address'] ?? null) ? $item['address'] : [];
                    $primary = cleanStr($item['name'] ?? '', 100)
                        ?: ($displayParts[0] ?? '')
                        ?: cleanStr($addrObj['village'] ?? $addrObj['town'] ?? $addrObj['city'] ?? '', 100);
                    if ($primary === '') {
                        continue;
                    }
                    $locality = cleanStr($addrObj['village'] ?? '', 80)
                        ?: cleanStr($addrObj['town'] ?? '', 80)
                        ?: cleanStr($addrObj['city'] ?? '', 80)
                        ?: cleanStr($addrObj['county'] ?? '', 80)
                        ?: ($displayParts[1] ?? '');
                    $shortName = ($locality !== '' && strtolower($locality) !== strtolower($primary))
                        ? ($primary . ', ' . $locality)
                        : $primary;
                    $pushSuggestion([
                        'id' => 'nom-' . cleanStr((string) ($item['place_id'] ?? count($suggestions)), 32),
                        'name' => $shortName,
                        'address' => cleanStr($item['display_name'] ?? '', 220) ?: $shortName,
                        'coordinates' => ['lat' => round($lat, 6), 'lng' => round($lng, 6)],
                    ]);
                }
            }
        }
    }

    respond(200, ['suggestions' => array_slice($suggestions, 0, 6)]);
}

if ($method === 'GET' && $route === '/api/places/reverse') {
    $actor = requireAnySession($dataDir);
    $lat = isset($_GET['lat']) && is_numeric($_GET['lat']) ? (float) $_GET['lat'] : 999.0;
    $lng = isset($_GET['lng']) && is_numeric($_GET['lng']) ? (float) $_GET['lng'] : 999.0;
    if ($lat < -90.0 || $lat > 90.0 || $lng < -180.0 || $lng > 180.0) {
        respond(400, ['error' => 'Valid coordinates (lat, lng) are required.']);
    }

    $coordsOut = ['lat' => round($lat, 6), 'lng' => round($lng, 6)];
    $fallbackName = number_format($lat, 5, '.', '') . ', ' . number_format($lng, 5, '.', '');

    $nomResp = fetchExternalSingle([
        'url' => 'https://nominatim.openstreetmap.org/reverse?' . http_build_query([
            'format' => 'jsonv2',
            'lat' => number_format($lat, 6, '.', ''),
            'lon' => number_format($lng, 6, '.', ''),
            'zoom' => '16',
            'addressdetails' => '1',
            'accept-language' => 'en',
        ]),
        'timeout' => 5,
        'accept' => 'application/json, */*;q=0.8',
    ]);
    if ($nomResp['ok']) {
        $data = json_decode($nomResp['body'], true);
        if (is_array($data)) {
            $addr = is_array($data['address'] ?? null) ? $data['address'] : [];
            $displaySegments = array_values(array_filter(array_map(
                fn ($s) => cleanStr($s, 100),
                explode(',', (string) ($data['display_name'] ?? ''))
            ), fn ($s) => $s !== ''));
            $primary = cleanStr($data['name'] ?? '', 100)
                ?: cleanStr($addr['tourism'] ?? '', 100)
                ?: cleanStr($addr['natural'] ?? '', 100)
                ?: cleanStr($addr['peak'] ?? '', 100)
                ?: cleanStr($addr['park'] ?? '', 100)
                ?: cleanStr($addr['leisure'] ?? '', 100)
                ?: cleanStr($addr['amenity'] ?? '', 100)
                ?: cleanStr($addr['road'] ?? '', 100)
                ?: cleanStr($addr['hamlet'] ?? '', 100)
                ?: cleanStr($addr['village'] ?? '', 100)
                ?: cleanStr($addr['suburb'] ?? '', 100)
                ?: cleanStr($addr['town'] ?? '', 100)
                ?: cleanStr($addr['city'] ?? '', 100)
                ?: ($displaySegments[0] ?? '');
            $secondary = cleanStr($addr['hamlet'] ?? '', 80)
                ?: cleanStr($addr['village'] ?? '', 80)
                ?: cleanStr($addr['suburb'] ?? '', 80)
                ?: cleanStr($addr['town'] ?? '', 80)
                ?: cleanStr($addr['city'] ?? '', 80)
                ?: cleanStr($addr['county'] ?? '', 80)
                ?: ($displaySegments[1] ?? '');
            $parts = buildOsmPlaceParts([$primary, $secondary]);
            if (count($parts) > 0) {
                $joined = implode(', ', $parts);
                respond(200, [
                    'name' => $joined,
                    'address' => cleanStr($data['display_name'] ?? '', 220) ?: $joined,
                    'coordinates' => $coordsOut,
                ]);
            }
        }
    }

    $photonResp = fetchExternalSingle([
        'url' => 'https://photon.komoot.io/reverse?' . http_build_query([
            'lat' => number_format($lat, 6, '.', ''),
            'lon' => number_format($lng, 6, '.', ''),
            'lang' => 'en',
        ]),
        'timeout' => 5,
        'accept' => 'application/json, */*;q=0.8',
    ]);
    if ($photonResp['ok']) {
        $photonData = json_decode($photonResp['body'], true);
        $props = $photonData['features'][0]['properties'] ?? null;
        if (is_array($props)) {
            $parts = buildOsmPlaceParts([
                $props['name'] ?? '',
                $props['street'] ?? '',
                ($props['locality'] ?? '') ?: ($props['city'] ?? '') ?: ($props['county'] ?? ''),
            ]);
            if (count($parts) > 0) {
                respond(200, [
                    'name' => implode(', ', array_slice($parts, 0, 2)),
                    'address' => implode(', ', $parts),
                    'coordinates' => $coordsOut,
                ]);
            }
        }
    }

    respond(200, [
        'name' => $fallbackName,
        'address' => '',
        'coordinates' => $coordsOut,
    ]);
}

if ($method === 'POST' && $route === '/api/routes/snap') {
    $body = readBody();
    $profile = is_string($body['profile'] ?? null) ? $body['profile'] : 'trail';
    if (!in_array($profile, ['trail', 'cycle', 'road'], true)) {
        respond(400, ['error' => 'Profile must be trail, cycle, or road.']);
    }

    $rawPoints = $body['points'] ?? null;
    if (!is_array($rawPoints) || count($rawPoints) < 2 || count($rawPoints) > 25) {
        respond(400, ['error' => 'Between 2 and 25 waypoint coordinates are required.']);
    }

    $points = [];
    foreach ($rawPoints as $item) {
        if (!is_array($item) || !is_numeric($item['lat'] ?? null) || !is_numeric($item['lng'] ?? null)) {
            respond(400, ['error' => 'Each waypoint must include valid lat and lng.']);
        }
        $lat = (float) $item['lat'];
        $lng = (float) $item['lng'];
        if ($lat < -90.0 || $lat > 90.0 || $lng < -180.0 || $lng > 180.0) {
            respond(400, ['error' => 'Waypoint coordinates are out of range.']);
        }
        $points[] = ['lat' => round($lat, 6), 'lng' => round($lng, 6)];
    }

    $spanKm = 0.0;
    for ($i = 1; $i < count($points); $i++) {
        $spanKm += gpxHaversineKm($points[$i - 1]['lat'], $points[$i - 1]['lng'], $points[$i]['lat'], $points[$i]['lng']);
    }
    if ($spanKm > 500.0) {
        respond(400, ['error' => 'Waypoints span too far (max 500 km per snap request).']);
    }

    $downsample = function (array $pts, int $maxPts = 900): array {
        $count = count($pts);
        if ($count <= $maxPts) {
            return $pts;
        }
        $out = [];
        $step = ($count - 1) / ($maxPts - 1);
        for ($i = 0; $i < $maxPts; $i++) {
            $out[] = $pts[(int) round($i * $step)];
        }
        return $out;
    };

    $tryBrouter = function (string $brouterProfile) use ($points, $downsample): ?array {
        $lonlats = implode('|', array_map(
            fn ($p) => number_format($p['lng'], 6, '.', '') . ',' . number_format($p['lat'], 6, '.', ''),
            $points
        ));
        $url = 'https://brouter.de/brouter?lonlats=' . rawurlencode($lonlats)
            . '&profile=' . rawurlencode($brouterProfile)
            . '&alternativeidx=0&format=geojson';
        $resp = fetchExternalSingle([
            'url' => $url,
            'timeout' => 3,
            'accept' => 'application/json, */*;q=0.8',
        ]);
        if (!$resp['ok']) {
            return null;
        }
        $data = json_decode($resp['body'], true);
        $coords = $data['features'][0]['geometry']['coordinates'] ?? null;
        if (!is_array($coords) || count($coords) < 2) {
            return null;
        }
        $out = [];
        $hasEle = false;
        foreach ($coords as $c) {
            if (!is_array($c) || count($c) < 2 || !is_numeric($c[0] ?? null) || !is_numeric($c[1] ?? null)) {
                continue;
            }
            $pt = [
                'lat' => round((float) $c[1], 6),
                'lng' => round((float) $c[0], 6),
            ];
            if (isset($c[2]) && is_numeric($c[2])) {
                $pt['ele'] = round((float) $c[2], 1);
                $hasEle = true;
            }
            $out[] = $pt;
        }
        if (count($out) < 2) {
            return null;
        }
        return [
            'points' => $downsample($out),
            'provider' => 'brouter-' . $brouterProfile,
            'hasElevation' => $hasEle,
        ];
    };

    $tryOsrm = function (string $prefix, string $label) use ($points, $downsample): ?array {
        $segment = implode(';', array_map(
            fn ($p) => number_format($p['lng'], 6, '.', '') . ',' . number_format($p['lat'], 6, '.', ''),
            $points
        ));
        $url = $prefix . $segment . '?overview=full&geometries=geojson&steps=false';
        $resp = fetchExternalSingle([
            'url' => $url,
            'timeout' => 8,
            'accept' => 'application/json, */*;q=0.8',
        ]);
        if (!$resp['ok']) {
            return null;
        }
        $data = json_decode($resp['body'], true);
        if (($data['code'] ?? '') !== 'Ok') {
            return null;
        }
        $coords = $data['routes'][0]['geometry']['coordinates'] ?? null;
        if (!is_array($coords) || count($coords) < 2) {
            return null;
        }
        $out = [];
        foreach ($coords as $c) {
            if (!is_array($c) || count($c) < 2 || !is_numeric($c[0] ?? null) || !is_numeric($c[1] ?? null)) {
                continue;
            }
            $out[] = [
                'lat' => round((float) $c[1], 6),
                'lng' => round((float) $c[0], 6),
            ];
        }
        if (count($out) < 2) {
            return null;
        }
        return [
            'points' => $downsample($out),
            'provider' => $label,
            'hasElevation' => false,
        ];
    };

    $snapped = null;
    if ($profile === 'trail') {
        $snapped = $tryBrouter('hiking-beta')
            ?? $tryOsrm('https://routing.openstreetmap.de/routed-foot/route/v1/foot/', 'osrm-foot');
    } elseif ($profile === 'cycle') {
        $snapped = $tryBrouter('trekking')
            ?? $tryOsrm('https://routing.openstreetmap.de/routed-bike/route/v1/bicycle/', 'osrm-bike');
    } else {
        $snapped = $tryOsrm('https://routing.openstreetmap.de/routed-car/route/v1/driving/', 'osrm-car')
            ?? $tryOsrm('https://router.project-osrm.org/route/v1/driving/', 'osrm-driving');
    }

    if ($snapped !== null) {
        respond(200, [
            'snapped' => true,
            'profile' => $profile,
            'provider' => $snapped['provider'],
            'hasElevation' => $snapped['hasElevation'],
            'points' => $snapped['points'],
        ]);
    }

    respond(200, [
        'snapped' => false,
        'profile' => $profile,
        'provider' => 'direct',
        'hasElevation' => false,
        'points' => $points,
    ]);
}

if ($method === 'GET' && $route === '/api/gpx/search') {
    $actor = requireAnySession($dataDir);
    $lat = isset($_GET['lat']) && is_numeric($_GET['lat']) ? (float) $_GET['lat'] : 999.0;
    $lng = isset($_GET['lng']) && is_numeric($_GET['lng']) ? (float) $_GET['lng'] : 999.0;
    if ($lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) {
        respond(400, ['error' => 'Valid coordinates (lat, lng) are required to search GPX sources.']);
    }
    $rawQ = cleanStr($_GET['q'] ?? '', 100);
    $placeParts = explode(',', $rawQ);
    $primaryPlaceQ = trim($placeParts[0] ?? '') ?: $rawQ;
    $radiusKm = isset($_GET['radiusKm']) && is_numeric($_GET['radiusKm'])
        ? max(1.0, min(50.0, (float) $_GET['radiusKm']))
        : 15.0;

    $rawGpsLat = isset($_GET['gpsLat']) && is_numeric($_GET['gpsLat']) ? (float) $_GET['gpsLat'] : 999.0;
    $rawGpsLng = isset($_GET['gpsLng']) && is_numeric($_GET['gpsLng']) ? (float) $_GET['gpsLng'] : 999.0;
    $gpsCenter = ($rawGpsLat >= -90 && $rawGpsLat <= 90 && $rawGpsLng >= -180 && $rawGpsLng <= 180)
        ? ['lat' => $rawGpsLat, 'lng' => $rawGpsLng]
        : null;

    // Prepare parallel external HTTP specs
    $dLatWmt = $radiusKm / 111.0;
    $cosLat = max(0.25, cos(deg2rad($lat)));
    $dLngWmt = $radiusKm / (111.0 * $cosLat);
    [$minX, $minY] = gpxLonLatToMercator(max(-179.9, $lng - $dLngWmt), max(-85.0, $lat - $dLatWmt));
    [$maxX, $maxY] = gpxLonLatToMercator(min(179.9, $lng + $dLngWmt), min(85.0, $lat + $dLatWmt));

    $dLatOsm = min(0.09, max(0.02, $radiusKm / 140.0));
    $dLngOsm = min(0.10, $dLatOsm / $cosLat);
    $osmBbox = sprintf(
        '%.4f,%.4f,%.4f,%.4f',
        max(-180.0, $lng - $dLngOsm),
        max(-90.0, $lat - $dLatOsm),
        min(180.0, $lng + $dLngOsm),
        min(90.0, $lat + $dLatOsm)
    );

    $overpassQuery = sprintf(
        '[out:json][timeout:4];relation["type"="route"]["route"~"^(hiking|foot|walking)$"](around:%d,%.5f,%.5f);out tags center 12;',
        (int) round(min($radiusKm, 25.0) * 1000.0),
        $lat,
        $lng
    );

    $specs = [
        'wmt_area' => [
            'url' => sprintf('https://hiking.waymarkedtrails.org/api/v1/list/by_area?bbox=%d,%d,%d,%d&limit=14', (int) round($minX), (int) round($minY), (int) round($maxX), (int) round($maxY)),
            'timeout' => 6,
            'accept' => 'application/json, */*;q=0.8',
        ],
        'osm_traces' => [
            'url' => 'https://api.openstreetmap.org/api/0.6/trackpoints?bbox=' . $osmBbox . '&page=0',
            'timeout' => 7,
            'accept' => 'application/gpx+xml, application/xml, text/xml',
        ],
        'overpass' => [
            'url' => 'https://overpass-api.de/api/interpreter',
            'method' => 'POST',
            'body' => 'data=' . rawurlencode($overpassQuery),
            'contentType' => 'application/x-www-form-urlencoded',
            'timeout' => 5,
            'accept' => 'application/json, */*;q=0.8',
        ],
        'visugpx' => [
            'url' => sprintf(
                'https://www.visugpx.com/bibliotheque/charge.php?latlng=%.3f,%.3f&rayon=%d&item=ma,rp,mn',
                $lat,
                $lng,
                max(1, min(50, (int) ceil($radiusKm)))
            ),
            'timeout' => 7,
            'accept' => 'application/json, */*;q=0.8',
            'userAgent' => VISUGPX_UA,
            'referer' => VISUGPX_REFERER,
        ],
    ];
    if (strlen($primaryPlaceQ) >= 2) {
        $specs['wmt_search'] = [
            'url' => 'https://hiking.waymarkedtrails.org/api/v1/list/search?query=' . rawurlencode($primaryPlaceQ) . '&limit=6',
            'timeout' => 5,
            'accept' => 'application/json, */*;q=0.8',
        ];
    }
    $hrCached = readGpxTempCache('hiking_republic_list', 1800);
    if (!is_array($hrCached)) {
        $specs['hr_list'] = [
            'url' => 'https://hikingrepublic.org/api/hikes.json',
            'timeout' => 5,
            'accept' => 'application/json, */*;q=0.8',
        ];
    }

    $ext = fetchExternalMulti($specs);

    // 1. Club library (strictly within radiusKm of pin)
    $clubItems = [];
    foreach (readJson($dataDir, 'routes.json', []) as $r) {
        if (!is_array($r) || !is_array($r['points'] ?? null) || count($r['points']) === 0) {
            continue;
        }
        $pinProx = gpxMinDistanceToTrackKm($r['points'], $lat, $lng);
        if ($pinProx === null || $pinProx['distKm'] > $radiusKm) {
            continue;
        }
        $firstPt = $r['points'][0] ?? null;
        $startPt = (is_array($firstPt) && is_numeric($firstPt['lat'] ?? null) && is_numeric($firstPt['lng'] ?? null))
            ? ['lat' => (float) $firstPt['lat'], 'lng' => (float) $firstPt['lng']]
            : null;
        $distPin = round((float) $pinProx['distKm'], 1);
        $gpsProx = $gpsCenter !== null ? gpxMinDistanceToTrackKm($r['points'], $gpsCenter['lat'], $gpsCenter['lng']) : null;
        $distGps = $gpsProx !== null ? round((float) $gpsProx['distKm'], 1) : null;
        $clubItems[] = [
            'id' => 'club-' . $r['id'],
            'source' => 'club',
            'sourceLabel' => 'Club Library',
            'name' => (string) $r['name'],
            'region' => (string) ($r['region'] ?? 'Shared club route'),
            'description' => (string) (($r['description'] ?? '') ?: ('Uploaded by ' . ($r['uploadedBy'] ?? 'Club Member'))),
            'distanceKm' => (float) ($r['distanceKm'] ?? 0),
            'elevationGainM' => (int) ($r['elevationGainM'] ?? 0),
            'isLoop' => !empty($r['isLoop']),
            'start' => $startPt,
            'distanceFromPinKm' => $distPin,
            'distanceFromGpsKm' => $distGps,
            'difficulty' => (string) ($r['difficulty'] ?? 'Moderate'),
            'importRef' => ['provider' => 'club', 'id' => (string) $r['id']],
        ];
    }
    usort($clubItems, static fn(array $a, array $b): int => ($a['distanceFromPinKm'] ?? 999.0) <=> ($b['distanceFromPinKm'] ?? 999.0));
    $clubItems = array_slice($clubItems, 0, 8);

    // 2. Waymarked Trails (measure true distance to pin via details/relation/{id} with caching)
    $wmtItems = [];
    $wmtOk = !empty($ext['wmt_area']['ok']) || !empty($ext['wmt_search']['ok']);
    $wmtCandidates = [];
    if (!empty($ext['wmt_area']['ok'])) {
        $areaJson = json_decode((string) $ext['wmt_area']['body'], true);
        foreach ($areaJson['results'] ?? [] as $item) {
            if (!is_array($item)) {
                continue;
            }
            $relId = (string) ($item['id'] ?? '');
            if (preg_match('/^\d{1,12}$/', $relId) && !isset($wmtCandidates[$relId])) {
                $wmtCandidates[$relId] = ['item' => $item, 'fromArea' => true];
            }
        }
    }
    if (count($wmtCandidates) < 10 && !empty($ext['wmt_search']['ok'])) {
        $searchJson = json_decode((string) $ext['wmt_search']['body'], true);
        foreach ($searchJson['results'] ?? [] as $item) {
            if (!is_array($item)) {
                continue;
            }
            $relId = (string) ($item['id'] ?? '');
            if (preg_match('/^\d{1,12}$/', $relId) && !isset($wmtCandidates[$relId])) {
                $wmtCandidates[$relId] = ['item' => $item, 'fromArea' => false];
            }
        }
    }
    $wmtCandidates = array_slice($wmtCandidates, 0, 12, true);

    $wmtDetails = [];
    $wmtFetchSpecs = [];
    foreach ($wmtCandidates as $relId => $_entry) {
        $cachedWmt = readGpxTempCache('wmt_rel_' . $relId, 1800);
        if (is_array($cachedWmt) && is_array($cachedWmt['points'] ?? null) && count($cachedWmt['points']) >= 2) {
            $wmtDetails[$relId] = $cachedWmt;
        } else {
            $wmtFetchSpecs['wmt_' . $relId] = [
                'url' => 'https://hiking.waymarkedtrails.org/api/v1/details/relation/' . $relId,
                'timeout' => 5,
                'accept' => 'application/json, */*;q=0.8',
            ];
        }
    }
    if (count($wmtFetchSpecs) > 0) {
        $detailResponses = fetchExternalMulti($wmtFetchSpecs);
        foreach ($wmtCandidates as $relId => $_entry) {
            $resp = $detailResponses['wmt_' . $relId] ?? null;
            if (!is_array($resp) || empty($resp['ok'])) {
                continue;
            }
            $detail = json_decode((string) $resp['body'], true);
            if (!is_array($detail)) {
                continue;
            }
            $pts = [];
            extractWaymarkedPointsRecursive($detail['route']['main'] ?? [], $pts);
            if (count($pts) < 2) {
                extractWaymarkedPointsRecursive($detail['route']['appendices'] ?? [], $pts);
            }
            if (count($pts) < 2) {
                continue;
            }
            $trackKm = 0.0;
            $ptCount = count($pts);
            for ($i = 1; $i < $ptCount; $i++) {
                $trackKm += gpxHaversineKm((float) $pts[$i - 1]['lat'], (float) $pts[$i - 1]['lng'], (float) $pts[$i]['lat'], (float) $pts[$i]['lng']);
            }
            $officialKm = (isset($detail['official_length']) && is_numeric($detail['official_length']) && (float) $detail['official_length'] > 0)
                ? ((float) $detail['official_length'] / 1000.0)
                : ((isset($detail['route']['length']) && is_numeric($detail['route']['length']) && (float) $detail['route']['length'] > 0)
                    ? ((float) $detail['route']['length'] / 1000.0)
                    : $trackKm);
            $distVal = round($trackKm > 0 ? $trackKm : $officialKm, 2);
            $linearOv = null;
            if (($detail['linear'] ?? '') === 'yes') {
                $linearOv = true;
            } elseif (($detail['linear'] ?? '') === 'no') {
                $linearOv = false;
            }
            $entryData = [
                'id' => (string) $relId,
                'name' => cleanStr($detail['name'] ?? '', 120),
                'description' => cleanStr($detail['description'] ?? '', 800),
                'group' => cleanStr($detail['group'] ?? '', 16),
                'linearOverride' => $linearOv,
                'distanceKm' => $distVal > 0 ? $distVal : null,
                'points' => $pts,
            ];
            writeGpxTempCache('wmt_rel_' . $relId, $entryData);
            $wmtDetails[$relId] = $entryData;
        }
    }

    $seenWmtIds = [];
    foreach ($wmtCandidates as $relId => $meta) {
        $item = $meta['item'];
        $fromArea = (bool) $meta['fromArea'];
        $detail = $wmtDetails[$relId] ?? null;
        if ($detail === null && !$fromArea) {
            continue;
        }

        $closestPt = null;
        $distPin = null;
        $distGps = null;
        if (is_array($detail)) {
            $pinProx = gpxMinDistanceToTrackKm($detail['points'], $lat, $lng);
            if ($pinProx === null || $pinProx['distKm'] > $radiusKm) {
                continue;
            }
            $closestPt = $pinProx['closestPt'];
            $distPin = round((float) $pinProx['distKm'], 1);
            if ($gpsCenter !== null) {
                $gpsProx = gpxMinDistanceToTrackKm($detail['points'], $gpsCenter['lat'], $gpsCenter['lng']);
                if ($gpsProx !== null) {
                    $distGps = round((float) $gpsProx['distKm'], 1);
                }
            }
        }

        $seenWmtIds[(string) $relId] = true;
        $name = ($detail['name'] ?? '') !== '' ? (string) $detail['name'] : (cleanStr($item['name'] ?? '', 120) ?: ('Trail #' . $relId));
        $group = ($detail['group'] ?? '') !== '' ? (string) $detail['group'] : cleanStr($item['group'] ?? '', 16);
        $ref = cleanStr($item['ref'] ?? '', 24);
        $linearFlag = (is_array($detail) && $detail['linearOverride'] !== null)
            ? (bool) $detail['linearOverride']
            : (($item['linear'] ?? '') === 'yes');
        $tierLabel = $group === 'LOC' ? 'Local hiking route' : ($group === 'REG' ? 'Regional hiking trail' : ($group === 'NAT' ? 'National trail' : 'Waymarked OSM trail'));
        $region = implode(' · ', array_filter([$tierLabel, $ref !== '' ? ('Ref ' . $ref) : '']));
        $fallbackStart = (is_array($detail) && isset($detail['points'][0]))
            ? ['lat' => (float) $detail['points'][0]['lat'], 'lng' => (float) $detail['points'][0]['lng']]
            : null;

        $wmtItems[] = [
            'id' => 'wmt-' . $relId,
            'source' => 'waymarked-trails',
            'sourceLabel' => 'Waymarked Trails',
            'name' => $name,
            'region' => $region,
            'description' => ($detail['description'] ?? '') !== '' ? (string) $detail['description'] : 'Curated OpenStreetMap waymarked hiking route',
            'distanceKm' => is_array($detail) ? ($detail['distanceKm'] ?? null) : null,
            'elevationGainM' => null,
            'isLoop' => !$linearFlag,
            'start' => $closestPt ?? $fallbackStart,
            'distanceFromPinKm' => $distPin,
            'distanceFromGpsKm' => $distGps,
            'externalUrl' => 'https://hiking.waymarkedtrails.org/#route?id=' . $relId,
            'importRef' => ['provider' => 'waymarked-trails', 'id' => (string) $relId],
        ];
    }
    usort($wmtItems, static fn(array $a, array $b): int => ($a['distanceFromPinKm'] ?? 999.0) <=> ($b['distanceFromPinKm'] ?? 999.0));

    // 3. OSM Public GPS Traces
    $osmItems = [];
    $osmOk = !empty($ext['osm_traces']['ok']);
    if ($osmOk) {
        $parsedGpx = parseGpxXmlSafe((string) $ext['osm_traces']['body']);
        foreach ($parsedGpx['tracks'] as $idx => $trk) {
            if (count($trk['points']) < 12) {
                continue;
            }
            $pinProx = gpxMinDistanceToTrackKm($trk['points'], $lat, $lng);
            if ($pinProx === null || $pinProx['distKm'] > $radiusKm) {
                continue;
            }
            $metrics = computeGpxMetrics($trk['points']);
            if ($metrics['distanceKm'] < 0.4 || $metrics['distanceKm'] > 220.0) {
                continue;
            }
            $traceKey = substr(hash('sha256', $osmBbox . ':' . $idx . ':' . count($trk['points'])), 0, 16);
            $startPt = ['lat' => (float) $trk['points'][0]['lat'], 'lng' => (float) $trk['points'][0]['lng']];
            $distPin = round((float) $pinProx['distKm'], 1);
            $gpsProx = $gpsCenter !== null ? gpxMinDistanceToTrackKm($trk['points'], $gpsCenter['lat'], $gpsCenter['lng']) : null;
            $distGps = $gpsProx !== null ? round((float) $gpsProx['distKm'], 1) : null;
            $cleanName = cleanStr($trk['name'] ?? '', 110) ?: (($primaryPlaceQ !== '' ? $primaryPlaceQ : 'Nearby') . ' GPS Trace #' . ($idx + 1));
            $desc = cleanStr($trk['description'] ?? '', 200) ?: ('Recorded OpenStreetMap public GPS track (' . count($trk['points']) . ' raw points)');
            writeGpxTempCache('osm_' . $traceKey, [
                'name' => $cleanName,
                'description' => $desc,
                'points' => $trk['points'],
            ]);
            $osmItems[] = [
                'id' => 'osm-' . $traceKey,
                'source' => 'osm-traces',
                'sourceLabel' => 'OSM GPS Traces',
                'name' => $cleanName,
                'region' => $primaryPlaceQ !== '' ? ('Near ' . $primaryPlaceQ) : 'Near map pin',
                'description' => $desc,
                'distanceKm' => $metrics['distanceKm'],
                'elevationGainM' => $metrics['elevationGainM'] > 0 ? $metrics['elevationGainM'] : null,
                'isLoop' => $metrics['isLoop'],
                'start' => $startPt,
                'distanceFromPinKm' => $distPin,
                'distanceFromGpsKm' => $distGps,
                'difficulty' => gpxInferDifficulty($metrics['distanceKm'], (float) $metrics['elevationGainM']),
                'importRef' => ['provider' => 'osm-traces', 'id' => $traceKey],
            ];
        }
        usort($osmItems, static fn(array $a, array $b): int => ($a['distanceFromPinKm'] ?? 999.0) <=> ($b['distanceFromPinKm'] ?? 999.0));
        $osmItems = array_slice($osmItems, 0, 10);
    }

    // 4. Hiking Republic (strictly within radiusKm of pin)
    $hrList = is_array($hrCached) ? $hrCached : [];
    $hrOk = is_array($hrCached);
    if (!$hrOk && !empty($ext['hr_list']['ok'])) {
        $rawHr = json_decode((string) $ext['hr_list']['body'], true);
        if (is_array($rawHr)) {
            $hrOk = true;
            foreach ($rawHr as $row) {
                if (!is_array($row)) {
                    continue;
                }
                $id = cleanStr($row['id'] ?? '', 64);
                $name = cleanStr($row['name'] ?? '', 120);
                $gpx = cleanStr($row['gpx'] ?? '', 240);
                if (!preg_match('/^[a-zA-Z0-9_-]{1,64}$/', $id) || $name === '' || !str_starts_with($gpx, 'https://hikingrepublic.org/gpx/')) {
                    continue;
                }
                $start = null;
                if (is_array($row['start'] ?? null) && is_numeric($row['start']['lat'] ?? null) && is_numeric($row['start']['lon'] ?? $row['start']['lng'] ?? null)) {
                    $start = ['lat' => (float) $row['start']['lat'], 'lng' => (float) ($row['start']['lon'] ?? $row['start']['lng'])];
                }
                $rawUrl = cleanStr($row['url'] ?? '', 240);
                $hrList[] = [
                    'id' => $id,
                    'name' => $name,
                    'region' => cleanStr($row['region'] ?? '', 100),
                    'from' => cleanStr($row['from'] ?? '', 80),
                    'to' => cleanStr($row['to'] ?? '', 80),
                    'teaser' => cleanStr($row['teaser'] ?? '', 300),
                    'loop' => !empty($row['loop']),
                    'km' => is_numeric($row['km'] ?? null) ? round((float) $row['km'], 1) : 0.0,
                    'ascent' => is_numeric($row['ascent'] ?? null) ? (int) round((float) $row['ascent']) : null,
                    'start' => $start,
                    'gpx' => $gpx,
                    'url' => str_starts_with($rawUrl, 'https://hikingrepublic.org/') ? $rawUrl : 'https://hikingrepublic.org/',
                ];
            }
            writeGpxTempCache('hiking_republic_list', $hrList);
        }
    }
    $hrItems = [];
    foreach ($hrList as $h) {
        $start = $h['start'] ?? null;
        if (!is_array($start)) {
            continue;
        }
        $exactPin = gpxHaversineKm($lat, $lng, (float) $start['lat'], (float) $start['lng']);
        if ($exactPin > $radiusKm) {
            continue;
        }
        $distPin = round($exactPin, 1);
        $distGps = $gpsCenter !== null
            ? round(gpxHaversineKm($gpsCenter['lat'], $gpsCenter['lng'], (float) $start['lat'], (float) $start['lng']), 1)
            : null;
        $km = (float) ($h['km'] ?? 0);
        $ascent = $h['ascent'] ?? null;
        $hrItems[] = [
            'id' => 'hr-' . $h['id'],
            'source' => 'hiking-republic',
            'sourceLabel' => 'Hiking Republic',
            'name' => (string) $h['name'],
            'region' => ($h['region'] ?? '') !== '' ? (string) $h['region'] : ($h['from'] . ' to ' . $h['to']),
            'description' => ($h['teaser'] ?? '') !== '' ? (string) $h['teaser'] : ($h['from'] . ' to ' . $h['to']),
            'distanceKm' => $km > 0 ? $km : null,
            'elevationGainM' => $ascent,
            'isLoop' => !empty($h['loop']),
            'start' => $start,
            'distanceFromPinKm' => $distPin,
            'distanceFromGpsKm' => $distGps,
            'difficulty' => gpxInferDifficulty($km > 0 ? $km : 8.0, (float) ($ascent ?? 200)),
            'externalUrl' => (string) $h['url'],
            'importRef' => ['provider' => 'hiking-republic', 'id' => (string) $h['id']],
        ];
    }
    usort($hrItems, static fn(array $a, array $b): int => ($a['distanceFromPinKm'] ?? 999.0) <=> ($b['distanceFromPinKm'] ?? 999.0));
    $hrItems = array_slice($hrItems, 0, 8);

    // 5. Overpass OSM relations (deduplicated against accepted Waymarked Trails IDs)
    $ovpItems = [];
    $ovpOk = !empty($ext['overpass']['ok']);
    if ($ovpOk) {
        $ovpData = json_decode((string) $ext['overpass']['body'], true);
        foreach ($ovpData['elements'] ?? [] as $el) {
            $relId = (string) ($el['id'] ?? '');
            if (!preg_match('/^\d{1,12}$/', $relId) || isset($seenWmtIds[$relId])) {
                continue;
            }
            $tags = is_array($el['tags'] ?? null) ? $el['tags'] : [];
            $name = cleanStr($tags['name'] ?? ($tags['ref'] ?? ''), 120);
            if ($name === '') {
                continue;
            }
            $center = $el['center'] ?? null;
            $start = (is_array($center) && is_numeric($center['lat'] ?? null) && is_numeric($center['lon'] ?? null))
                ? ['lat' => (float) $center['lat'], 'lng' => (float) $center['lon']]
                : null;
            $rawPin = $start !== null ? gpxHaversineKm($lat, $lng, $start['lat'], $start['lng']) : null;
            if ($rawPin !== null && $rawPin > $radiusKm) {
                continue;
            }
            $distPin = $rawPin !== null ? round($rawPin, 1) : null;
            $distGps = ($start !== null && $gpsCenter !== null)
                ? round(gpxHaversineKm($gpsCenter['lat'], $gpsCenter['lng'], $start['lat'], $start['lng']), 1)
                : null;
            $distKm = null;
            if (!empty($tags['distance'])) {
                $num = (float) preg_replace('/[^\d.]/', '', (string) $tags['distance']);
                if ($num > 0 && $num < 5000) {
                    $distKm = $num;
                }
            }
            $ovpItems[] = [
                'id' => 'ovp-' . $relId,
                'source' => 'overpass',
                'sourceLabel' => 'OpenStreetMap',
                'name' => $name,
                'region' => cleanStr($tags['network'] ?? ($tags['operator'] ?? ''), 60) ?: 'OSM Hiking Relation',
                'description' => cleanStr($tags['description'] ?? ($tags['note'] ?? ''), 200) ?: 'OpenStreetMap hiking route relation',
                'distanceKm' => $distKm,
                'elevationGainM' => null,
                'isLoop' => ($tags['roundtrip'] ?? '') === 'yes',
                'start' => $start,
                'distanceFromPinKm' => $distPin,
                'distanceFromGpsKm' => $distGps,
                'externalUrl' => 'https://www.openstreetmap.org/relation/' . $relId,
                'importRef' => ['provider' => 'overpass', 'id' => $relId],
            ];
            if (count($ovpItems) >= 10) {
                break;
            }
        }
        usort($ovpItems, static fn(array $a, array $b): int => ($a['distanceFromPinKm'] ?? 999.0) <=> ($b['distanceFromPinKm'] ?? 999.0));
    }

    // 6. VisuGPX Library (strictly within radiusKm of pin)
    $visugpxItems = [];
    $visugpxOk = !empty($ext['visugpx']['ok']);
    if ($visugpxOk) {
        $vgRaw = json_decode((string) $ext['visugpx']['body'], true);
        if (is_array($vgRaw)) {
            $vgRows = array_is_list($vgRaw) ? $vgRaw : array_values($vgRaw);
            foreach ($vgRows as $row) {
                if (!is_array($row)) {
                    continue;
                }
                $nom = cleanStr($row['nom'] ?? '', 32);
                if (!preg_match('/^[a-zA-Z0-9_-]{3,32}$/', $nom)) {
                    continue;
                }
                $rawStartLat = $row['lat'] ?? null;
                $rawStartLng = $row['lon'] ?? ($row['lng'] ?? null);
                if (!is_numeric($rawStartLat) || !is_numeric($rawStartLng)) {
                    continue;
                }
                $startLat = (float) $rawStartLat;
                $startLng = (float) $rawStartLng;
                if ($startLat < -90 || $startLat > 90 || $startLng < -180 || $startLng > 180) {
                    continue;
                }
                $exactPin = gpxHaversineKm($lat, $lng, $startLat, $startLng);
                if ($exactPin > $radiusKm) {
                    continue;
                }
                $distPin = round($exactPin, 1);
                $distGps = $gpsCenter !== null
                    ? round(gpxHaversineKm($gpsCenter['lat'], $gpsCenter['lng'], $startLat, $startLng), 1)
                    : null;
                $distMeters = is_numeric($row['dist'] ?? null) ? (float) $row['dist'] : 0.0;
                $distanceKm = ($distMeters > 0 && $distMeters < 5000000) ? round($distMeters / 1000.0, 2) : null;
                $rawDen = is_numeric($row['den'] ?? null) ? (float) $row['den'] : -1.0;
                $elevationGainM = ($rawDen >= 0 && $rawDen < 50000) ? (int) round($rawDen) : null;

                $titleText = trim(preg_replace('/\s+/', ' ', strip_tags(html_entity_decode(cleanStr($row['titre'] ?? '', 140), ENT_QUOTES | ENT_HTML5, 'UTF-8'))) ?? '');
                $descText = trim(preg_replace('/\s+/', ' ', strip_tags(html_entity_decode(cleanStr($row['descr'] ?? '', 320), ENT_QUOTES | ENT_HTML5, 'UTF-8'))) ?? '');
                $pseudo = cleanStr($row['pseudo'] ?? '', 60);
                $actCode = cleanStr($row['activite'] ?? '', 12);
                $actLabel = $actCode === 'ma' ? 'Walking' : ($actCode === 'mn' ? 'Nordic walking' : ($actCode === 'rp' ? 'Hiking' : 'Trail'));
                $region = implode(' · ', array_filter([$actLabel, $pseudo !== '' ? ('by ' . $pseudo) : 'VisuGPX library']));

                $visugpxItems[] = [
                    'id' => 'vgp-' . $nom,
                    'source' => 'visugpx',
                    'sourceLabel' => 'VisuGPX',
                    'name' => $titleText !== '' ? $titleText : ('VisuGPX #' . $nom),
                    'region' => $region,
                    'description' => $descText !== '' ? $descText : 'Community GPX route from VisuGPX library',
                    'distanceKm' => $distanceKm,
                    'elevationGainM' => $elevationGainM,
                    'isLoop' => null,
                    'start' => ['lat' => $startLat, 'lng' => $startLng],
                    'distanceFromPinKm' => $distPin,
                    'distanceFromGpsKm' => $distGps,
                    'difficulty' => gpxInferDifficulty((float) ($distanceKm ?? 8.0), (float) ($elevationGainM ?? 200)),
                    'externalUrl' => 'https://www.visugpx.com/' . rawurlencode($nom),
                    'importRef' => ['provider' => 'visugpx', 'id' => $nom],
                ];
            }
            usort($visugpxItems, static fn(array $a, array $b): int => ($a['distanceFromPinKm'] ?? 999.0) <=> ($b['distanceFromPinKm'] ?? 999.0));
            $visugpxItems = array_slice($visugpxItems, 0, 12);
        }
    }

    $sources = [
        ['source' => 'club', 'label' => 'Club Library', 'count' => count($clubItems), 'status' => count($clubItems) > 0 ? 'ok' : 'empty'],
        ['source' => 'waymarked-trails', 'label' => 'Waymarked Trails', 'count' => count($wmtItems), 'status' => $wmtOk ? (count($wmtItems) > 0 ? 'ok' : 'empty') : 'unavailable'],
        ['source' => 'visugpx', 'label' => 'VisuGPX', 'count' => count($visugpxItems), 'status' => $visugpxOk ? (count($visugpxItems) > 0 ? 'ok' : 'empty') : 'unavailable'],
        ['source' => 'osm-traces', 'label' => 'OSM GPS Traces', 'count' => count($osmItems), 'status' => $osmOk ? (count($osmItems) > 0 ? 'ok' : 'empty') : 'unavailable'],
        ['source' => 'hiking-republic', 'label' => 'Hiking Republic', 'count' => count($hrItems), 'status' => $hrOk ? (count($hrItems) > 0 ? 'ok' : 'empty') : 'unavailable'],
        ['source' => 'overpass', 'label' => 'OpenStreetMap', 'count' => count($ovpItems), 'status' => $ovpOk ? (count($ovpItems) > 0 ? 'ok' : 'empty') : 'unavailable'],
    ];

    $combined = array_merge($clubItems, $wmtItems, $visugpxItems, $osmItems, $hrItems, $ovpItems);
    $qLower = strtolower($primaryPlaceQ);
    usort($combined, static function (array $a, array $b) use ($qLower): int {
        $da = $a['distanceFromPinKm'] ?? 99999.0;
        $db = $b['distanceFromPinKm'] ?? 99999.0;
        if (abs($da - $db) > 0.05) {
            return $da <=> $db;
        }
        if (strlen($qLower) >= 2) {
            $aMatch = str_contains(strtolower((string) ($a['name'] ?? '')), $qLower) ? 1 : 0;
            $bMatch = str_contains(strtolower((string) ($b['name'] ?? '')), $qLower) ? 1 : 0;
            if ($aMatch !== $bMatch) {
                return $bMatch <=> $aMatch;
            }
        }
        return $da <=> $db;
    });
    $results = array_slice($combined, 0, 32);

    respond(200, [
        'results' => $results,
        'sources' => $sources,
        'searchCenter' => ['lat' => round($lat, 6), 'lng' => round($lng, 6)],
        'gpsCenter' => $gpsCenter !== null ? ['lat' => round($gpsCenter['lat'], 6), 'lng' => round($gpsCenter['lng'], 6)] : null,
        'radiusKm' => $radiusKm,
    ]);
}

if ($method === 'POST' && $route === '/api/gpx/import') {
    $actor = requireAnySession($dataDir);
    $body = readBody();
    $ref = is_array($body['importRef'] ?? null) ? $body['importRef'] : [];
    $provider = cleanStr($ref['provider'] ?? '', 32);
    $id = cleanStr($ref['id'] ?? '', 64);
    $regionHint = cleanStr($body['regionHint'] ?? '', 80);
    $nameHint = cleanStr($body['nameHint'] ?? '', 120);
    $uploaderName = $actor['role'] === 'admin' ? 'Admin' : (trim((string) ($actor['memberName'] ?? '')) ?: 'Club Member');

    if ($provider === 'club') {
        if (!validId($id)) {
            respond(400, ['error' => 'Invalid club route ID.']);
        }
        foreach (readJson($dataDir, 'routes.json', []) as $r) {
            if (($r['id'] ?? '') === $id) {
                respond(200, $r);
            }
        }
        respond(404, ['error' => 'Club route not found.']);
    }

    $routeName = $nameHint ?: 'Imported Trail';
    $routeRegion = $regionHint ?: 'Imported GPX route';
    $routeDescription = '';
    $rawPoints = [];
    $waypoints = [];
    $sourceFileName = $provider . '-' . $id . '.gpx';
    $linearOverride = null;

    if ($provider === 'waymarked-trails') {
        if (!preg_match('/^\d{1,12}$/', $id)) {
            respond(400, ['error' => 'Invalid Waymarked Trails relation ID.']);
        }
        $cachedWmt = readGpxTempCache('wmt_rel_' . $id, 1800);
        if (is_array($cachedWmt) && is_array($cachedWmt['points'] ?? null) && count($cachedWmt['points']) >= 2) {
            $routeName = ($cachedWmt['name'] ?? '') !== '' ? (string) $cachedWmt['name'] : $routeName;
            $routeDescription = (string) ($cachedWmt['description'] ?? '');
            if ($regionHint === '' && !empty($cachedWmt['group'])) {
                $routeRegion = 'Waymarked Trails (' . cleanStr((string) $cachedWmt['group'], 16) . ')';
            }
            if ($cachedWmt['linearOverride'] !== null) {
                $linearOverride = (bool) $cachedWmt['linearOverride'];
            }
            $rawPoints = $cachedWmt['points'];
        } else {
            $resp = fetchExternalSingle([
                'url' => 'https://hiking.waymarkedtrails.org/api/v1/details/relation/' . $id,
                'timeout' => 8,
                'accept' => 'application/json, */*;q=0.8',
            ]);
            if (empty($resp['ok'])) {
                respond(502, ['error' => 'Could not load route from Waymarked Trails: ' . ($resp['error'] ?? 'Request failed')]);
            }
            $detail = json_decode((string) $resp['body'], true);
            if (!is_array($detail)) {
                respond(502, ['error' => 'Invalid response from Waymarked Trails.']);
            }
            $routeName = cleanStr($detail['name'] ?? '', 120) ?: $routeName;
            $routeDescription = cleanStr($detail['description'] ?? '', 800);
            if ($regionHint === '' && !empty($detail['group'])) {
                $routeRegion = 'Waymarked Trails (' . cleanStr($detail['group'], 16) . ')';
            }
            if (($detail['linear'] ?? '') === 'yes') {
                $linearOverride = true;
            } elseif (($detail['linear'] ?? '') === 'no') {
                $linearOverride = false;
            }
            extractWaymarkedPointsRecursive($detail['route']['main'] ?? [], $rawPoints);
            if (count($rawPoints) < 2) {
                extractWaymarkedPointsRecursive($detail['route']['appendices'] ?? [], $rawPoints);
            }
        }
        $sourceFileName = 'waymarked-' . $id . '.gpx';
    } elseif ($provider === 'osm-traces') {
        if (!preg_match('/^[a-f0-9]{16}$/', $id)) {
            respond(400, ['error' => 'Invalid OSM trace key.']);
        }
        $cached = readGpxTempCache('osm_' . $id, 1200);
        if (!is_array($cached) || !is_array($cached['points'] ?? null)) {
            respond(404, ['error' => 'This OSM GPS trace preview expired. Click Search again to refresh.']);
        }
        $routeName = cleanStr($cached['name'] ?? '', 120) ?: $routeName;
        $routeDescription = cleanStr($cached['description'] ?? '', 800);
        $rawPoints = $cached['points'];
        $sourceFileName = 'osm-trace-' . substr($id, 0, 8) . '.gpx';
    } elseif ($provider === 'hiking-republic') {
        if (!preg_match('/^[a-zA-Z0-9_-]{1,64}$/', $id)) {
            respond(400, ['error' => 'Invalid Hiking Republic route ID.']);
        }
        $list = getHikingRepublicListPhp();
        $match = null;
        foreach ($list as $item) {
            if (($item['id'] ?? '') === $id) {
                $match = $item;
                break;
            }
        }
        if ($match === null) {
            respond(404, ['error' => 'Hiking Republic route not found.']);
        }
        $resp = fetchExternalSingle([
            'url' => (string) $match['gpx'],
            'timeout' => 7,
            'accept' => 'application/gpx+xml, application/xml, text/xml',
        ]);
        if (empty($resp['ok'])) {
            respond(502, ['error' => 'Could not download GPX from Hiking Republic.']);
        }
        $parsed = parseGpxXmlSafe((string) $resp['body']);
        $primaryTrack = $parsed['tracks'][0] ?? null;
        $routeName = (string) ($match['name'] ?: ($primaryTrack['name'] ?? $parsed['metaName']) ?: $routeName);
        $routeRegion = (string) ($match['region'] ?: $routeRegion);
        $routeDescription = (string) ($match['teaser'] ?: ($primaryTrack['description'] ?? $parsed['metaDesc']));
        $rawPoints = $primaryTrack['points'] ?? [];
        $waypoints = $parsed['waypoints'];
        $linearOverride = empty($match['loop']);
        $sourceFileName = $id . '.gpx';
    } elseif ($provider === 'visugpx') {
        if (!preg_match('/^[a-zA-Z0-9_-]{3,32}$/', $id)) {
            respond(400, ['error' => 'Invalid VisuGPX trace ID.']);
        }
        $resp = fetchExternalSingle([
            'url' => 'https://www.visugpx.com/download.php?id=' . rawurlencode($id),
            'timeout' => 8,
            'accept' => 'application/gpx+xml, application/xml, text/xml, */*;q=0.8',
            'userAgent' => VISUGPX_UA,
            'referer' => VISUGPX_REFERER,
        ]);
        if (empty($resp['ok'])) {
            respond(502, ['error' => 'Could not download GPX from VisuGPX.']);
        }
        $parsed = parseGpxXmlSafe((string) $resp['body']);
        $primaryTrack = $parsed['tracks'][0] ?? null;
        if (!is_array($primaryTrack) || count($primaryTrack['points'] ?? []) < 2) {
            respond(422, ['error' => 'Could not download GPX coordinates for this VisuGPX trace (it may be private or download-locked).']);
        }
        $routeName = $nameHint ?: (($primaryTrack['name'] ?? $parsed['metaName']) ?: $routeName);
        if ($regionHint === '') {
            $routeRegion = 'VisuGPX Library';
        }
        $routeDescription = (string) ($primaryTrack['description'] ?? $parsed['metaDesc']);
        $rawPoints = $primaryTrack['points'];
        $waypoints = $parsed['waypoints'];
        $sourceFileName = 'visugpx-' . $id . '.gpx';
    } elseif ($provider === 'overpass') {
        if (!preg_match('/^\d{1,12}$/', $id)) {
            respond(400, ['error' => 'Invalid OpenStreetMap relation ID.']);
        }
        $ql = '[out:json][timeout:8];relation(' . $id . ');out tags;way(r:' . $id . ');out geom;';
        $resp = fetchExternalSingle([
            'url' => 'https://overpass-api.de/api/interpreter',
            'method' => 'POST',
            'body' => 'data=' . rawurlencode($ql),
            'contentType' => 'application/x-www-form-urlencoded',
            'timeout' => 9,
            'accept' => 'application/json',
        ]);
        if (empty($resp['ok'])) {
            respond(502, ['error' => 'Could not load route geometry from OpenStreetMap Overpass.']);
        }
        $ovpData = json_decode((string) $resp['body'], true);
        $segments = [];
        foreach ($ovpData['elements'] ?? [] as $el) {
            if (($el['type'] ?? '') === 'relation' && is_array($el['tags'] ?? null)) {
                $routeName = cleanStr($el['tags']['name'] ?? ($el['tags']['ref'] ?? ''), 120) ?: $routeName;
                $routeDescription = cleanStr($el['tags']['description'] ?? ($el['tags']['note'] ?? ''), 800) ?: $routeDescription;
                if ($regionHint === '' && !empty($el['tags']['network'])) {
                    $routeRegion = cleanStr($el['tags']['network'], 80);
                }
            } elseif (($el['type'] ?? '') === 'way' && is_array($el['geometry'] ?? null)) {
                $seg = [];
                foreach ($el['geometry'] as $g) {
                    if (is_numeric($g['lat'] ?? null) && is_numeric($g['lon'] ?? null)) {
                        $seg[] = ['lat' => (float) $g['lat'], 'lng' => (float) $g['lon']];
                    }
                }
                if (count($seg) >= 2) {
                    $segments[] = $seg;
                }
            }
        }
        $rawPoints = stitchWaySegmentsPhp($segments);
        $sourceFileName = 'osm-relation-' . $id . '.gpx';
    } else {
        respond(400, ['error' => 'Unsupported GPX source provider.']);
    }

    if (count($rawPoints) < 2) {
        respond(422, ['error' => 'This external trail did not contain enough track coordinates to import.']);
    }

    $enriched = enrichPointsWithOpenTopoData($rawPoints);
    $metrics = computeGpxMetrics($enriched);

    $imported = [
        'id' => 'route-' . (string) round(microtime(true) * 1000) . '-' . bin2hex(random_bytes(2)),
        'name' => cleanStr($routeName, 120),
        'region' => cleanStr($routeRegion, 80),
        'description' => cleanStr($routeDescription, 800),
        'difficulty' => gpxInferDifficulty((float) $metrics['distanceKm'], (float) $metrics['elevationGainM']),
        'uploadedBy' => $uploaderName,
        'uploadedAt' => gmdate('c'),
        'sourceFileName' => cleanStr($sourceFileName, 120),
        'points' => $metrics['points'],
        'waypoints' => $waypoints,
        'distanceKm' => $metrics['distanceKm'],
        'elevationGainM' => $metrics['elevationGainM'],
        'elevationLossM' => $metrics['elevationLossM'],
        'minElevationM' => $metrics['minElevationM'],
        'maxElevationM' => $metrics['maxElevationM'],
        'estimatedMinutes' => $metrics['estimatedMinutes'],
        'isLoop' => $linearOverride !== null ? !$linearOverride : $metrics['isLoop'],
        'bounds' => $metrics['bounds'],
    ];
    respond(200, $imported);
}

if ($method === 'GET' && $route === '/api/admin/status') {
    $envPass = trim((string) (getenv('ADMIN_PASSCODE') ?: ''));
    $cred = readJson($dataDir, 'admin.json', null);
    respond(200, [
        'configured' => $envPass !== '' || (is_array($cred) && isset($cred['hash'])),
        'envOverride' => $envPass !== '',
        'authenticated' => isAuthenticated($dataDir),
    ]);
}

if ($method === 'POST' && $route === '/api/admin/setup') {
    $envPass = trim((string) (getenv('ADMIN_PASSCODE') ?: ''));
    if ($envPass !== '') {
        respond(409, ['error' => 'ADMIN_PASSCODE is already set in the environment.']);
    }
    $existing = readJson($dataDir, 'admin.json', null);
    if (is_array($existing) && isset($existing['hash'])) {
        respond(409, ['error' => 'Admin password already claimed. Please sign in.']);
    }
    $password = cleanStr(readBody()['password'] ?? '', 128);
    if (strlen($password) < 6) {
        respond(400, ['error' => 'Choose an admin password of at least 6 characters.']);
    }
    writeJsonAtomic($dataDir, 'admin.json', [
        'hash' => password_hash($password, PASSWORD_DEFAULT),
        'claimedAt' => gmdate('c'),
    ]);
    respond(201, ['token' => issueSession($dataDir)]);
}

if ($method === 'POST' && $route === '/api/admin/login') {
    $password = cleanStr(readBody()['password'] ?? '', 128);
    if ($password === '') {
        respond(400, ['error' => 'Password is required.']);
    }
    $envPass = trim((string) (getenv('ADMIN_PASSCODE') ?: ''));
    if ($envPass !== '') {
        $valid = hash_equals($envPass, $password);
    } else {
        $cred = readJson($dataDir, 'admin.json', null);
        if (!is_array($cred) || !isset($cred['hash'])) {
            respond(409, ['error' => 'No admin password has been set yet.']);
        }
        $valid = password_verify($password, (string) $cred['hash']);
    }
    if (!$valid) {
        respond(401, ['error' => 'Incorrect admin password.']);
    }
    respond(200, ['token' => issueSession($dataDir)]);
}

if ($method === 'POST' && $route === '/api/admin/logout') {
    $token = getBearerToken();
    if ($token !== '') {
        $sessions = readJson($dataDir, 'sessions.json', []);
        unset($sessions[hash('sha256', $token)]);
        writeJsonAtomic($dataDir, 'sessions.json', $sessions);
    }
    respond(200, ['ok' => true]);
}

if ($method === 'GET' && $route === '/api/admin/mail') {
    requireAdmin($dataDir);
    respond(200, formatMailConfigView(getEffectiveMailConfig($dataDir)));
}

if ($method === 'PUT' && $route === '/api/admin/mail') {
    requireAdmin($dataDir);
    $current = getEffectiveMailConfig($dataDir);
    if (!empty($current['envOverride'])) {
        respond(409, ['error' => 'Email SMTP settings are controlled by server environment variables (SMTP_HOST).']);
    }

    $body = readBody();
    $existing = getStoredMailConfig($dataDir);
    $enabled = !empty($body['enabled']);
    $rawHost = trim((string) ($body['host'] ?? ''));
    $host = $rawHost !== '' ? sanitizeSmtpHost($rawHost) : '';
    if ($enabled && $host === '') {
        respond(400, ['error' => 'Enter a valid SMTP server hostname (for example mail.artificialfiretiger.com or smtp.gmail.com).']);
    }
    if ($rawHost !== '' && $host === '') {
        respond(400, ['error' => 'SMTP hostname must be a valid public domain name (no IP addresses or URLs).']);
    }

    $port = (int) ($body['port'] ?? $existing['port']);
    if (!in_array($port, [25, 465, 587, 2525], true)) {
        respond(400, ['error' => 'SMTP port must be 465 (SSL/TLS), 587 (STARTTLS), 2525, or 25.']);
    }

    $secure = cleanStr($body['secure'] ?? $existing['secure'], 16);
    if (!in_array($secure, ['tls', 'starttls', 'none'], true)) {
        respond(400, ['error' => 'SMTP security mode must be tls, starttls, or none.']);
    }

    $user = stripHeaderBreaks(cleanStr($body['user'] ?? '', 140));
    $fromInput = trim((string) ($body['fromAddress'] ?? ''));
    $fromAddress = $fromInput !== '' ? sanitizeMailAddress($fromInput) : (sanitizeMailAddress($user) ?: ('noreply@' . resolveDefaultMailDomain()));
    if ($fromInput !== '' && $fromAddress === '') {
        respond(400, ['error' => 'Enter a valid From email address.']);
    }
    $fromName = stripHeaderBreaks(cleanStr($body['fromName'] ?? '', 80)) ?: 'Waypost Walking Group';

    $replyToInput = trim((string) ($body['replyTo'] ?? ''));
    $replyTo = $replyToInput !== '' ? sanitizeMailAddress($replyToInput) : '';
    if ($replyToInput !== '' && $replyTo === '') {
        respond(400, ['error' => 'Enter a valid Reply-To email address or leave it blank.']);
    }

    $nextPass = $existing['password'];
    if (!empty($body['clearPassword'])) {
        $nextPass = '';
    } elseif (isset($body['password']) && is_string($body['password']) && $body['password'] !== '') {
        $nextPass = substr($body['password'], 0, 256);
    }

    $stored = [
        'enabled' => $enabled,
        'host' => $host,
        'port' => $port,
        'secure' => $secure,
        'user' => $user,
        'password' => $nextPass,
        'fromAddress' => $fromAddress,
        'fromName' => $fromName,
        'replyTo' => $replyTo,
    ];
    writeJsonAtomic($dataDir, 'mail.json', $stored);
    respond(200, formatMailConfigView(getEffectiveMailConfig($dataDir)));
}

if ($method === 'POST' && $route === '/api/admin/mail/test') {
    requireAdmin($dataDir);
    $body = readBody();
    $toEmail = sanitizeMailAddress($body['toEmail'] ?? '');
    if ($toEmail === '') {
        respond(400, ['error' => 'Enter a valid recipient email address for the test email.']);
    }

    $effective = getEffectiveMailConfig($dataDir);
    $hostLabel = resolveDefaultMailDomain();
    $subject = 'Waypost test email (' . $hostLabel . ')';
    $text = implode("\n", [
        'Hello,',
        '',
        'This is a test email from your Waypost server (' . $hostLabel . ').',
        'Delivery mode: ' . ($effective['mode'] === 'smtp' ? 'Authenticated SMTP (' . $effective['smtp']['host'] . ':' . $effective['smtp']['port'] . ')' : 'PHP mail()'),
        'Sent at: ' . gmdate('c'),
        '',
        '— Waypost Walking Group',
    ]);

    $dispatch = dispatchWaypostEmails($dataDir, [$toEmail], $subject, $text);
    $ok = ((int) ($dispatch['sentCount'] ?? 0)) > 0;
    $methodUsed = (string) ($dispatch['method'] ?? 'unavailable');
    $detail = trim((string) ($dispatch['error'] ?? ''));

    respond(200, [
        'ok' => $ok,
        'method' => $methodUsed,
        'message' => $ok
            ? ('Test email accepted for delivery to ' . $toEmail . ' via ' . ($methodUsed === 'smtp' ? 'SMTP' : 'PHP mail()') . '. Check your inbox (and spam folder if using PHP mail()).')
            : ('Could not send test email to ' . $toEmail . '.'),
        ...($detail !== '' ? ['detail' => $detail] : []),
    ]);
}

if ($method === 'GET' && $route === '/api/admin/members') {
    requireAdmin($dataDir);
    respond(200, readJson($dataDir, 'members.json', []));
}

if ($method === 'POST' && $route === '/api/admin/members') {
    requireAdmin($dataDir);
    $body = readBody();
    $name = cleanStr($body['name'] ?? '', 80);
    $email = strtolower(cleanStr($body['email'] ?? '', 140));
    $id = cleanStr($body['id'] ?? '', 32);

    if (strlen($name) < 2) {
        respond(400, ['error' => 'Please enter the member name.']);
    }
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
        respond(400, ['error' => 'Please enter a valid email address.']);
    }
    if ($id !== '' && !validId($id)) {
        respond(400, ['error' => 'Member ID can only contain letters, numbers, hyphens, or underscores.']);
    }

    $members = readJson($dataDir, 'members.json', []);
    foreach ($members as $m) {
        if (strtolower((string) ($m['email'] ?? '')) === $email) {
            respond(409, ['error' => 'A member with this email already exists.']);
        }
    }

    if ($id === '') {
        do {
            $id = (string) random_int(1000, 9999);
            $exists = false;
            foreach ($members as $m) {
                if ((string) ($m['id'] ?? '') === $id) {
                    $exists = true;
                    break;
                }
            }
        } while ($exists);
    } else {
        foreach ($members as $m) {
            if (strtolower((string) ($m['id'] ?? '')) === strtolower($id)) {
                respond(409, ['error' => 'Member ID is already in use.']);
            }
        }
    }

    $member = [
        'id' => $id,
        'name' => $name,
        'email' => $email,
        'createdAt' => gmdate('c'),
    ];
    $members[] = $member;
    writeJsonAtomic($dataDir, 'members.json', $members);
    respond(201, $member);
}

if ($method === 'PUT' && preg_match('#^/api/admin/members/([a-zA-Z0-9_-]{1,48})$#', $route, $m)) {
    requireAdmin($dataDir);
    $currentId = $m[1];
    $body = readBody();
    $nextId = cleanStr($body['id'] ?? '', 32);
    $name = cleanStr($body['name'] ?? '', 80);
    $email = strtolower(cleanStr($body['email'] ?? '', 140));

    if ($nextId === '' || !validId($nextId)) {
        respond(400, ['error' => 'Member ID can only contain letters, numbers, hyphens, or underscores.']);
    }
    if (strlen($name) < 2) {
        respond(400, ['error' => 'Please enter the member name.']);
    }
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
        respond(400, ['error' => 'Please enter a valid email address.']);
    }

    $members = readJson($dataDir, 'members.json', []);
    $targetIdx = null;
    foreach ($members as $idx => $row) {
        if ((string) ($row['id'] ?? '') === $currentId) {
            $targetIdx = $idx;
            break;
        }
    }
    if ($targetIdx === null) {
        respond(404, ['error' => 'Member not found.']);
    }

    foreach ($members as $idx => $row) {
        if ($idx === $targetIdx) {
            continue;
        }
        if (strtolower((string) ($row['email'] ?? '')) === $email) {
            respond(409, ['error' => 'A member with this email already exists.']);
        }
        if (strtolower((string) ($row['id'] ?? '')) === strtolower($nextId)) {
            respond(409, ['error' => 'Member ID is already in use.']);
        }
    }

    $prevMember = $members[$targetIdx];
    $prevId = (string) ($prevMember['id'] ?? $currentId);
    $prevName = (string) ($prevMember['name'] ?? '');
    $updatedMember = [
        'id' => $nextId,
        'name' => $name,
        'email' => $email,
        'createdAt' => (string) ($prevMember['createdAt'] ?? gmdate('c')),
    ];
    $members[$targetIdx] = $updatedMember;
    writeJsonAtomic($dataDir, 'members.json', $members);

    if ($prevId !== $nextId || $prevName !== $name) {
        $sessions = readJson($dataDir, 'sessions.json', []);
        $sessionsChanged = false;
        foreach ($sessions as $hash => $sess) {
            if (($sess['role'] ?? '') === 'member' && (string) ($sess['memberId'] ?? '') === $prevId) {
                $sessions[$hash]['memberId'] = $nextId;
                $sessions[$hash]['memberName'] = $name;
                $sessionsChanged = true;
            }
        }
        if ($sessionsChanged) {
            writeJsonAtomic($dataDir, 'sessions.json', $sessions);
        }

        $walks = readJson($dataDir, 'walks.json', []);
        $walksChanged = false;
        foreach ($walks as $wIdx => $walk) {
            $changed = false;
            if ((string) ($walk['createdById'] ?? '') === $prevId) {
                $walk['createdById'] = $nextId;
                if ($prevName !== $name && (string) ($walk['createdBy'] ?? '') === $prevName) {
                    $walk['createdBy'] = $name;
                }
                $changed = true;
            }
            if (is_array($walk['comments'] ?? null)) {
                foreach ($walk['comments'] as $cIdx => $comment) {
                    if ((string) ($comment['authorId'] ?? '') === $prevId) {
                        $walk['comments'][$cIdx]['authorId'] = $nextId;
                        if ($prevName !== $name && (string) ($comment['authorName'] ?? '') === $prevName) {
                            $walk['comments'][$cIdx]['authorName'] = $name;
                        }
                        $changed = true;
                    }
                }
            }
            if (is_array($walk['history'] ?? null)) {
                foreach ($walk['history'] as $hIdx => $hist) {
                    if ((string) ($hist['actorId'] ?? '') === $prevId) {
                        $walk['history'][$hIdx]['actorId'] = $nextId;
                        if ($prevName !== $name && (string) ($hist['actorName'] ?? '') === $prevName) {
                            $walk['history'][$hIdx]['actorName'] = $name;
                        }
                        $changed = true;
                    }
                }
            }
            if ($changed) {
                $walks[$wIdx] = $walk;
                $walksChanged = true;
            }
        }
        if ($walksChanged) {
            writeJsonAtomic($dataDir, 'walks.json', $walks);
        }
    }

    respond(200, $updatedMember);
}

if ($method === 'DELETE' && preg_match('#^/api/admin/members/([a-zA-Z0-9_-]{1,48})$#', $route, $m)) {
    requireAdmin($dataDir);
    $members = readJson($dataDir, 'members.json', []);
    $next = array_values(array_filter($members, static fn(array $row): bool => (string) ($row['id'] ?? '') !== $m[1]));
    if (count($next) === count($members)) {
        respond(404, ['error' => 'Member not found.']);
    }
    writeJsonAtomic($dataDir, 'members.json', $next);
    respond(200, ['ok' => true]);
}

function sanitizeImportedMembers(array $rawList): array
{
    $out = [];
    $seenIds = [];
    $seenEmails = [];
    foreach ($rawList as $raw) {
        if (!is_array($raw)) {
            continue;
        }
        $id = cleanStr($raw['id'] ?? '', 32);
        $name = cleanStr($raw['name'] ?? '', 80);
        $email = strtolower(cleanStr($raw['email'] ?? '', 140));
        if ($id === '' || !validId($id) || strlen($name) < 2 || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            continue;
        }
        $idKey = strtolower($id);
        if (isset($seenIds[$idKey]) || isset($seenEmails[$email])) {
            continue;
        }
        $seenIds[$idKey] = true;
        $seenEmails[$email] = true;
        $rawCreated = cleanStr($raw['createdAt'] ?? '', 40);
        $ts = $rawCreated !== '' ? strtotime($rawCreated) : false;
        $createdAt = $ts !== false ? gmdate('c', $ts) : gmdate('c');
        $out[] = [
            'id' => $id,
            'name' => $name,
            'email' => $email,
            'createdAt' => $createdAt,
        ];
    }
    return $out;
}

if ($method === 'POST' && $route === '/api/import') {
    requireAdmin($dataDir);
    $body = readBody();
    if (!is_array($body['walks'] ?? null) || !is_array($body['routes'] ?? null)) {
        respond(400, ['error' => 'Backup JSON must include walks and routes arrays.']);
    }
    if (array_key_exists('members', $body) && !is_array($body['members'])) {
        respond(400, ['error' => 'Backup members field must be an array when provided.']);
    }
    $walks = [];
    foreach ($body['walks'] as $rawWalk) {
        if (is_array($rawWalk)) {
            $clean = sanitizeWalk($rawWalk);
            if ($clean !== null) {
                $walks[] = $clean;
            }
        }
    }
    $routes = [];
    foreach ($body['routes'] as $rawRoute) {
        if (is_array($rawRoute)) {
            $cleanRoute = sanitizeRoute($rawRoute);
            if ($cleanRoute !== null) {
                $routes[] = $cleanRoute;
            }
        }
    }
    $hasMembers = array_key_exists('members', $body);
    $members = $hasMembers
        ? sanitizeImportedMembers($body['members'])
        : readJson($dataDir, 'members.json', []);
    writeJsonAtomic($dataDir, 'walks.json', $walks);
    writeJsonAtomic($dataDir, 'routes.json', $routes);
    if ($hasMembers) {
        writeJsonAtomic($dataDir, 'members.json', $members);
    }
    respond(200, ['walks' => $walks, 'routes' => $routes, 'members' => $members]);
}

if ($method === 'POST' && $route === '/api/admin/reset-samples') {
    requireAdmin($dataDir);
    $seedWalks = readSeedJson($seedDir, 'walks.json');
    $seedRoutes = readSeedJson($seedDir, 'routes.json');
    $seedMembers = readSeedJson($seedDir, 'members.json');
    $walks = is_array($seedWalks) ? $seedWalks : [];
    $routes = is_array($seedRoutes) ? $seedRoutes : [];
    $members = is_array($seedMembers) ? $seedMembers : seedDefaultMembers();
    writeJsonAtomic($dataDir, 'walks.json', $walks);
    writeJsonAtomic($dataDir, 'routes.json', $routes);
    writeJsonAtomic($dataDir, 'members.json', $members);
    $publicMembers = array_map(
        static fn(array $m): array => ['id' => $m['id'], 'name' => $m['name']],
        $members
    );
    respond(200, [
        'walks' => $walks,
        'routes' => $routes,
        'members' => $publicMembers,
        'memberCount' => count($publicMembers),
    ]);
}

respond(404, ['error' => 'Endpoint not found.', 'route' => $route]);
