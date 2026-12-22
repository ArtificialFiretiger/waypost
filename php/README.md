# Waypost PHP JSON Backend

This directory contains a complete drop-in **PHP 8+** backend (`api.php`) implementing the same REST API and server-side JSON file format (`data/walks.json`, `data/routes.json`, `data/members.json`) used by the Node/Express runtime (`server.ts`).

## Why both files exist
The live preview container runs Node.js (`server.ts`) without PHP installed, so `server.ts` serves the live JSON-backed API here. When deploying to a PHP web host (Apache, Nginx + PHP-FPM, or cPanel), deploy `/php/api.php` alongside the built `dist/` frontend and copy the `data/` directory into `php/data/` (ensure it is writable by PHP and blocked from direct web downloads).

## Deploying to a subdirectory (e.g. `artificialfiretiger.com/waypost/`)
1. Run `npm run build` — this automatically bundles `dist/.htaccess`, `dist/php/api.php`, `dist/php/.htaccess`, and initial first-run seed data in `dist/php/seed/` (excluding `admin.json` and `sessions.json`).
2. Upload the entire contents of `dist/` (including dotfiles like `.htaccess` and the `php/` subfolder) to `/waypost/`. Existing live files inside `/waypost/php/data/` are never overwritten on redeploy.
3. Ensure Apache `mod_rewrite` is enabled and `/waypost/php/` is writable by PHP so `/waypost/api/*` routes automatically to `/waypost/php/api.php` and creates `php/data/*.json` on first run.
   - If your host does not enable `mod_rewrite`, set `VITE_API_BASE=/waypost/php/api.php?route=` before running `npm run build`.

## Environment Configuration
Set `ADMIN_PASSCODE` in your PHP environment to protect member management endpoints. If unset, the first visitor to the **Admin** tab can claim an admin password once (`admin.json`, stored as a salted hash via `password_hash`).

## Email Delivery (Walk Updates & Cancellations)
On PHP hosts, `php/api.php` supports both **authenticated SMTP** (recommended for reliable inbox delivery to Gmail/Outlook) and PHP `mail()` fallback:
- Configure SMTP directly in **Admin -> Email delivery** (saved server-side in `php/data/mail.json`, blocked from web downloads by `.htaccess`) and use **Send test email** to verify delivery.
- Or set `SMTP_HOST`, `SMTP_PORT` (`465` SSL / `587` STARTTLS), `SMTP_SECURE` (`tls` / `starttls`), `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` in the server environment.
- If using PHP `mail()` without SMTP, ensure the **From address** is a real mailbox on your domain (not a non-existent `noreply@www...` address) so SPF/DMARC and cPanel Exim do not reject the message.

## Endpoints
- `GET /api/bootstrap` — returns `walks`, `routes`, and public member summaries (`id`, `name`)
- `POST /api/walks` — create walk in `walks.json`
- `PUT /api/walks/{id}` — update walk
- `DELETE /api/walks/{id}` — delete walk
- `POST /api/walks/{id}/interest` — toggle member interest
- `POST /api/routes` — save GPX route in `routes.json`
- `PUT /api/routes/{id}` — update GPX route
- `DELETE /api/routes/{id}` — delete GPX route
- `GET /api/admin/status`, `POST /api/admin/setup`, `POST /api/admin/login`, `POST /api/admin/logout`
- `GET /api/admin/mail`, `PUT /api/admin/mail`, `POST /api/admin/mail/test`
- `GET /api/admin/members`, `POST /api/admin/members`, `PUT /api/admin/members/{id}`, `DELETE /api/admin/members/{id}`
