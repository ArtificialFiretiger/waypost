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

const ALLOWED_FILES = ['walks.json', 'routes.json', 'members.json', 'admin.json', 'sessions.json'];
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

function isAuthenticated(string $baseDir): bool
{
    $token = getBearerToken();
    if ($token === '') {
        return false;
    }
    $sessions = readJson($baseDir, 'sessions.json', []);
    if (!is_array($sessions)) {
        return false;
    }
    $now = time();
    foreach ($sessions as $storedHash => $expiresAt) {
        if ($expiresAt >= $now && hash_equals($storedHash, hash('sha256', $token))) {
            return true;
        }
    }
    return false;
}

function requireAdmin(string $baseDir): void
{
    if (!isAuthenticated($baseDir)) {
        respond(401, ['error' => 'Admin sign-in required.']);
    }
}

function issueSession(string $baseDir): string
{
    $token = bin2hex(random_bytes(32));
    $sessions = readJson($baseDir, 'sessions.json', []);
    $now = time();
    $cleaned = [];
    if (is_array($sessions)) {
        foreach ($sessions as $hash => $exp) {
            if ($exp >= $now) {
                $cleaned[$hash] = $exp;
            }
        }
    }
    $cleaned[hash('sha256', $token)] = $now + SESSION_TTL_SECONDS;
    writeJsonAtomic($baseDir, 'sessions.json', $cleaned);
    return $token;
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

    $dist = max(0.1, min(500.0, (float) ($obj['distanceKm'] ?? 5.0)));
    $ele = max(0, min(15000, (int) round((float) ($obj['elevationGainM'] ?? 0))));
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
        'distanceKm' => round($dist, 2),
        'elevationGainM' => $ele,
        'estimatedMinutes' => $estMin,
        'description' => cleanStr($obj['description'] ?? '', 1000),
        'interestedMembers' => array_slice($interested, 0, 200),
        'createdBy' => cleanStr($obj['createdBy'] ?? '', 80) ?: $leader,
        'createdAt' => cleanStr($obj['createdAt'] ?? '', 40) ?: gmdate('c'),
    ];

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
        'distanceKm' => round(max(0.1, min(500.0, (float) ($body['distanceKm'] ?? 1.0))), 2),
        'elevationGainM' => max(0, min(15000, (int) round((float) ($body['elevationGainM'] ?? 0)))),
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

    if (!empty($body['isSample'])) {
        $route['isSample'] = true;
    }

    return $route;
}

// Route resolution works in subdirectories (e.g. /waypost/api/walks),
// PATH_INFO (/php/api.php/api/walks), or query param (?route=/api/walks).
$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$rawRoute = $_GET['route'] ?? ($_SERVER['PATH_INFO'] ?? parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH));
$route = (string) $rawRoute;
$apiPos = strpos($route, '/api/');
if ($apiPos !== false) {
    $route = substr($route, $apiPos);
}
$route = '/' . ltrim($route, '/');

if ($method === 'GET' && $route === '/api/bootstrap') {
    $walks = readJson($dataDir, 'walks.json', []);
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

if ($method === 'GET' && $route === '/api/walks') {
    respond(200, readJson($dataDir, 'walks.json', []));
}

if ($method === 'POST' && $route === '/api/walks') {
    $walk = sanitizeWalk(readBody());
    if ($walk === null) {
        respond(400, ['error' => 'Invalid walk details.']);
    }
    $walks = readJson($dataDir, 'walks.json', []);
    $next = array_values(array_filter($walks, static fn(array $w): bool => ($w['id'] ?? '') !== $walk['id']));
    array_unshift($next, $walk);
    writeJsonAtomic($dataDir, 'walks.json', $next);
    respond(201, $walk);
}

if ($method === 'PUT' && preg_match('#^/api/walks/([a-zA-Z0-9_-]{1,48})$#', $route, $m)) {
    $walk = sanitizeWalk(readBody(), $m[1]);
    if ($walk === null) {
        respond(400, ['error' => 'Invalid walk details.']);
    }
    $walks = readJson($dataDir, 'walks.json', []);
    $found = false;
    foreach ($walks as $idx => $existing) {
        if (($existing['id'] ?? '') === $m[1]) {
            $walks[$idx] = $walk;
            $found = true;
            break;
        }
    }
    if (!$found) {
        respond(404, ['error' => 'Walk not found.']);
    }
    writeJsonAtomic($dataDir, 'walks.json', $walks);
    respond(200, $walk);
}

if ($method === 'DELETE' && preg_match('#^/api/walks/([a-zA-Z0-9_-]{1,48})$#', $route, $m)) {
    $walks = readJson($dataDir, 'walks.json', []);
    $next = array_values(array_filter($walks, static fn(array $w): bool => ($w['id'] ?? '') !== $m[1]));
    if (count($next) === count($walks)) {
        respond(404, ['error' => 'Walk not found.']);
    }
    writeJsonAtomic($dataDir, 'walks.json', $next);
    respond(200, ['ok' => true]);
}

if ($method === 'POST' && preg_match('#^/api/walks/([a-zA-Z0-9_-]{1,48})/interest$#', $route, $m)) {
    $body = readBody();
    $memberName = cleanStr($body['memberName'] ?? '', 80);
    if ($memberName === '') {
        respond(400, ['error' => 'Member name is required.']);
    }
    $walks = readJson($dataDir, 'walks.json', []);
    foreach ($walks as $idx => $walk) {
        if (($walk['id'] ?? '') === $m[1]) {
            $list = is_array($walk['interestedMembers'] ?? null) ? $walk['interestedMembers'] : [];
            if (in_array($memberName, $list, true)) {
                $list = array_values(array_filter($list, static fn(string $n): bool => $n !== $memberName));
            } else {
                $list[] = $memberName;
            }
            $walks[$idx]['interestedMembers'] = $list;
            writeJsonAtomic($dataDir, 'walks.json', $walks);
            respond(200, $walks[$idx]);
        }
    }
    respond(404, ['error' => 'Walk not found.']);
}

if ($method === 'GET' && $route === '/api/routes') {
    respond(200, readJson($dataDir, 'routes.json', []));
}

if ($method === 'POST' && $route === '/api/routes') {
    $sanitized = sanitizeRoute(readBody());
    if ($sanitized === null) {
        respond(400, ['error' => 'Invalid GPX route payload. Need a name and at least two valid track points.']);
    }

    $routes = readJson($dataDir, 'routes.json', []);
    $next = array_values(array_filter($routes, static fn(array $r): bool => ($r['id'] ?? '') !== $sanitized['id']));
    array_unshift($next, $sanitized);
    writeJsonAtomic($dataDir, 'routes.json', $next);
    respond(201, $sanitized);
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

if ($method === 'POST' && $route === '/api/import') {
    requireAdmin($dataDir);
    $body = readBody();
    if (!is_array($body['walks'] ?? null) || !is_array($body['routes'] ?? null)) {
        respond(400, ['error' => 'Backup JSON must include walks and routes arrays.']);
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
    writeJsonAtomic($dataDir, 'walks.json', $walks);
    writeJsonAtomic($dataDir, 'routes.json', $routes);
    respond(200, ['walks' => $walks, 'routes' => $routes]);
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
