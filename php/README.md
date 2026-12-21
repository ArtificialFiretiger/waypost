# Waypost PHP JSON Backend

This directory contains a complete drop-in **PHP 8+** backend (`api.php`) implementing the same REST API and server-side JSON file format (`data/walks.json`, `data/routes.json`, `data/members.json`) used by the Node/Express runtime (`server.ts`).

## Why both files exist
The live preview container runs Node.js (`server.ts`) without PHP installed, so `server.ts` serves the live JSON-backed API here. When deploying to a PHP web host (Apache, Nginx + PHP-FPM, or cPanel), deploy `/php/api.php` alongside the built `dist/` frontend and copy the `data/` directory into `php/data/` (ensure it is writable by PHP and blocked from direct web downloads).

## Deploying to a subdirectory (e.g. `artificialfiretiger.com/waypost/`)
1. Run `npm run build` and upload the contents of `dist/` (including `.htaccess`) to `/waypost/`.
2. Upload the `php/` folder to `/waypost/php/` and copy `data/` to `/waypost/php/data/` (writable by PHP).
3. Ensure Apache `mod_rewrite` is enabled so `/waypost/api/*` routes automatically to `/waypost/php/api.php`.
   - If your host does not enable `mod_rewrite`, set `VITE_API_BASE=/waypost/php/api.php?route=` before running `npm run build`.

## Environment Configuration
Set `ADMIN_PASSCODE` in your PHP environment to protect member management endpoints. If unset, the first visitor to the **Admin** tab can claim an admin password once (`admin.json`, stored as a salted hash via `password_hash`).

## Endpoints
- `GET /api/bootstrap` — returns `walks`, `routes`, and public member summaries (`id`, `name`)
- `POST /api/walks` — create walk in `walks.json`
- `PUT /api/walks/{id}` — update walk
- `DELETE /api/walks/{id}` — delete walk
- `POST /api/walks/{id}/interest` — toggle member interest
- `POST /api/routes` — save GPX route in `routes.json`
- `DELETE /api/routes/{id}` — delete GPX route
- `GET /api/admin/status`, `POST /api/admin/setup`, `POST /api/admin/login`, `POST /api/admin/logout`
- `GET /api/admin/members`, `POST /api/admin/members`, `DELETE /api/admin/members/{id}`
