# Supabox backend notes

Step-by-step setup (env vars, running the migration, creating the first admin,
and starting the Google Colab worker) is in the root `README.md`. This file
covers how auth, storage, compute, and security work.

## Auth model

- Sign-in is **email + password** (`supabase.auth.signInWithPassword`).
- Public sign-up is off. Accounts are created by an admin, either in the
  Supabase dashboard (Authentication → Users → Add user) or in-app at
  `/admin/users` (`POST /api/admin/users`, which uses the service role and
  creates the user pre-confirmed).
- Trigger `on_auth_user_created` on `auth.users` inserts a `public.profiles`
  row with `role = 'labeler'`. The migration also backfills profiles for users
  that existed before it ran.
- Promote to admin by setting `profiles.role = 'admin'` (Table Editor, SQL, or
  the "Make admin" button in `/admin/users`).

## Storage & Compute Architecture (Google Colab + Google Drive)

By default, Supabox requires **no Supabase credentials or `.env.local` setup**.
All datasets, classes, image metadata, bounding-box annotations, uploaded images,
YOLO `.txt` labels, exported zips, and trained ONNX models are stored in your
Google Drive via your **Google Colab Worker** (`colab_worker.ipynb` / `colab_worker.py`):

- **Google Drive layout**: `/content/drive/MyDrive/Colab/supabox/`
  - `supabox.json` — full dataset, class, image, and bounding-box index (auto-loaded on connect and auto-saved on every edit)
  - `.api_token` — persisted high-entropy Bearer token (delete to rotate)
  - `inputs/<datasetId>/` — uploaded JPEGs and thumbnails (`thumbs/`)
  - `labels/<datasetId>/` — auto-synced YOLOv8 `.txt` label files and `classes.txt`
  - `outputs/<datasetId>/` — exported YOLOv8 `.zip` archives
  - `models/<datasetId>/` — trained `best.onnx`, `meta.json`, and YOLO runs
- **Colab Worker API** (exposed via `cloudflared tunnel --url http://localhost:8000`):
  - `GET /health` — tunnel health, GPU info, and optional Bearer token verification
  - `GET /files` — lists files across `inputs/`, `labels/`, `outputs/`, and `models/`
  - `GET /files/{category}/{path}` — streams an authenticated Drive file
  - `POST /process` — handles multipart image uploads (`action=upload`), Drive DB &
    YOLO label persistence (`action=db_load`, `action=db_save`), Drive cleanup
    (`action=delete`, `action=delete_dataset`), YOLOv8 zip packaging (`action=export`),
    and background GPU training (`action=train`, `action=train_status`, `action=stop_train`)
- Users download `colab_worker.ipynb` directly from `/api/colab-notebook` (or the
  **Colab Worker** panel), run it in Google Colab, and paste the printed Cloudflare
  Tunnel URL and Bearer API Token into **Colab Compute Settings** (`/admin/compute`,
  `/admin`, or the header dialog). Both are saved in `localStorage` and sent directly
  from the browser using `Authorization: Bearer <token>`.
- **Optional Supabase mode**: If `NEXT_PUBLIC_SUPABASE_URL` and
  `NEXT_PUBLIC_SUPABASE_ANON_KEY` are configured, Supabox switches its metadata and
  authentication layer to Supabase Postgres + Auth while continuing to route all file
  storage and GPU training to the Colab Worker.

## Security model

- Every Postgres table has RLS (`is_member()` and `is_admin()`).
- Users can edit their own profile but cannot change their own `role`
  (policy `profiles_update_self`). Only admins change roles.
- Labelers can only update `status`, `labeled_by` and `labeled_at` on images
  (trigger `guard_image_update`).
- `SUPABASE_SERVICE_ROLE_KEY` is used only in `src/lib/supabase/admin.ts`
  (`server-only`), always after an admin check.
- `src/proxy.ts` redirects signed-out users to `/login`, returns 401 for
  `/api/*`, and keeps non-admins out of `/admin`. Real authorization is RLS.
- The Colab FastAPI worker enforces constant-time Bearer token verification
  (`secrets.compare_digest`) and strict `Path.resolve()` confinement on every
  file operation.

## Admin API (Next.js / Postgres)

| Route | Purpose |
|---|---|
| `GET /api/admin/users` | list users (profiles + last sign-in) |
| `POST /api/admin/users` `{email, password, role?}` | create account |
| `PATCH /api/admin/users` `{id, role}` | change role |
| `DELETE /api/admin/users?id=` | delete account |
| `GET /api/admin/usage` | Postgres DB usage + image/box totals |
| `POST /api/admin/upload-urls` | atomically allocate sequential image numbers and Drive paths |
| `DELETE /api/admin/images/[id]` | delete image metadata row (cascades annotations) |
| `DELETE /api/admin/datasets/[id]` | delete dataset metadata rows |
| `POST /api/datasets/[id]/reset` | reset dataset rows and return paths for Drive cleanup |
| `GET /api/export/[datasetId]` | return YOLOv8 JSON manifest (`data.yaml` + labels) for Colab |
| `POST /api/export/[datasetId]` | mark dataset as exported in Postgres |
