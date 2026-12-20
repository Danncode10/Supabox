<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg">
  <img alt="Supabox: label on any device, train YOLO in one click" src="docs/assets/banner-dark.svg" width="100%">
</picture>

<br>
<br>

<p>
  <a href="#self-host-in-15-minutes"><img alt="Self-host" src="https://img.shields.io/badge/self--host-15_minutes-c6f24e?style=flat-square&labelColor=0b0d10"></a>
  <a href="https://nextjs.org"><img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-0b0d10?style=flat-square&logo=nextdotjs&logoColor=white"></a>
  <a href="https://supabase.com"><img alt="Supabase" src="https://img.shields.io/badge/Supabase-Postgres_%2B_Auth-0b0d10?style=flat-square&logo=supabase&logoColor=3ECF8E"></a>
  <a href="https://colab.research.google.com"><img alt="Google Colab" src="https://img.shields.io/badge/Google_Colab-GPU_%2B_Drive-0b0d10?style=flat-square&logo=googlecolab&logoColor=F9AB00"></a>
  <a href="https://docs.ultralytics.com"><img alt="YOLOv8" src="https://img.shields.io/badge/YOLOv8-Ultralytics-0b0d10?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-0b0d10?style=flat-square"></a>
</p>

<p>
  <a href="#self-host-in-15-minutes"><b>Self-host</b></a>
  &nbsp;&middot;&nbsp;
  <a href="#features"><b>Features</b></a>
  &nbsp;&middot;&nbsp;
  <a href="#google-colab-compute--drive-storage"><b>Colab worker</b></a>
  &nbsp;&middot;&nbsp;
  <a href="#export-format"><b>Export format</b></a>
  &nbsp;&middot;&nbsp;
  <a href="#faq"><b>FAQ</b></a>
</p>

</div>

<br>

Training a computer vision model is the easy part. **Getting hundreds of labeled images is the hard part.**
Most labeling tools keep your images on someone else's servers, and many are painful to use on anything but a desktop.

**Supabox** is a website, so it works on any device with a browser: phone, tablet or laptop. Upload photos straight to **Google Drive** via your **Google Colab Worker**, draw bounding boxes with a finger or a mouse (autosaved to Drive as `supabox.json` + standard YOLOv8 `.txt` label files), and train YOLOv8 on a **Colab GPU** with one click.

**No Supabase account or `.env.local` secrets required.** Everything — datasets, images, YOLO `.txt` labels, exported zips, and trained `best.onnx` models — lives in your own Google Drive under `/content/drive/MyDrive/Colab/supabox/`. (Multi-user Supabase Postgres + Auth remains supported optionally if you ever configure those environment variables.)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workflow-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/workflow-light.svg">
  <img alt="Workflow: upload, label, export or train, test" src="docs/assets/workflow-dark.svg" width="100%">
</picture>

<br>

## Who it's for

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>Research teams</h3>
      Spread labeling across the whole lab. Everyone labels on whatever they have: a laptop at their desk or a phone in the field.
    </td>
    <td width="33%" valign="top">
      <h3>Thesis groups and classes</h3>
      Nobody needs special hardware or software to contribute. Split the work by sections of 50 and watch progress fill in.
    </td>
    <td width="33%" valign="top">
      <h3>Teams that own their data</h3>
      Self-hosted on your accounts. No third-party labeling service, no vendor lock-in, MIT licensed.
    </td>
  </tr>
</table>

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>Labeler for any screen</h4>
      Touch-friendly on phones and tablets (one-finger boxes, pinch to zoom), with mouse and keyboard shortcuts on laptops. Every box autosaves.
    </td>
    <td width="50%" valign="top">
      <h4>YOLOv8 export, ready to train</h4>
      One click downloads <code>images/</code>, <code>labels/</code> (normalized <code>class cx cy w h</code>) and <code>data.yaml</code>, split into train, val and test.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>One-click Google Colab GPU training</h4>
      Connect your Cloudflare Tunnel URL and API token once per session, then train Ultralytics YOLOv8 on a Colab GPU with live progress, ETA, and a stop button. No local Python needed.
    </td>
    <td valign="top">
      <h4>Live model testing</h4>
      Loads your trained <code>best.onnx</code> straight from Google Drive and runs it in the browser with ONNX Runtime and WebGPU. Test on an uploaded photo or live camera.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>Google Drive file storage</h4>
      JPEG, PNG, WebP and iPhone HEIC are converted in the browser to compressed JPEG (max 1280px) with thumbnails and stored under <code>MyDrive/Colab/supabox/</code> — no Supabase Storage bucket required.
    </td>
    <td valign="top">
      <h4>Sections of 50</h4>
      Large datasets are grouped into sections so teams can divide the work. Finish one and "Proceed to Section N" takes you to the next.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>Roles and security</h4>
      Admins manage datasets, users, and exports; labelers label. Enforced by Postgres Row Level Security and Bearer token auth on the Colab FastAPI worker.
    </td>
    <td valign="top">
      <h4>Drive &amp; DB overview</h4>
      Live Google Drive file browser (<code>inputs/</code>, <code>outputs/</code>, <code>models/</code>), consistent sequential naming (<code>image_2103</code>, <code>image_2104</code>, ...), and safe dataset reset.
    </td>
  </tr>
</table>

<br>

## Quick start (Zero Supabase required)

> **You need:** a Google account (Google Colab + Google Drive) and Node.js 20 or newer. No `.env.local` keys or Supabase project required.

<details open>
<summary><b>1. Run Supabox</b></summary>
<br>

```bash
git clone https://github.com/Danncode10/Supabox.git
cd Supabox
npm install
npm run dev
```

Open [localhost:3000](http://localhost:3000) (or deploy straight to Vercel with zero environment variables).

</details>

<details open>
<summary><b>2. Launch the Google Colab Worker</b></summary>
<br>

1. Click **Colab Worker** in the Supabox header (or open **Admin &rarr; Colab Compute**) and click **Download `colab_worker.ipynb`**.
2. Upload `colab_worker.ipynb` to [Google Colab](https://colab.research.google.com/) (once uploaded, Colab saves a copy in your Google Drive so next time you can just reopen it).
3. Select **Runtime &rarr; Change runtime type &rarr; T4 GPU** and click **Runtime &rarr; Run all**.
4. Approve the Google Drive mount prompt. The final cell prints your **Colab Worker URL** (`https://xxx.trycloudflare.com`) and **API Token**.

</details>

<details open>
<summary><b>3. Connect, upload, label, and train</b></summary>
<br>

1. Paste the **Colab Worker URL** and **API Token** into **Colab Compute Settings** and click **Save &amp; Connect**.
2. Any previous datasets, images, and labels already in `/content/drive/MyDrive/Colab/supabox/` load automatically.
3. Create a dataset, drop in images (saved straight to Drive `inputs/`), draw bounding boxes (automatically synced to Drive `supabox.json` and `labels/<datasetId>/*.txt`), and click **Start training** to train YOLOv8 on the Colab GPU and test `best.onnx` live in the browser.

</details>

<details>
<summary><b>Optional: Multi-user Supabase Postgres + Auth mode</b></summary>
<br>

If you want role-based team accounts backed by Supabase Postgres, set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` in `.env.local` and apply `supabase/migrations/20261008000000_init_supabox.sql`. Even in Supabase mode, all binary images, zips, and GPU training stay on your Google Colab Worker + Google Drive.

</details>

<br>

## Google Colab Compute &amp; Drive Storage

Supabox does not rely on local machine Python compute or Supabase Storage. All datasets, uploaded images, YOLO `.txt` labels, exported zips, and trained ONNX models live in your Google Drive, served and processed by [`colab_worker.ipynb`](colab_worker.ipynb) (and [`colab_worker.py`](colab_worker.py)).

<table>
  <tr>
    <td width="25%" valign="top"><b>1. Open in Colab</b><br>Download <code>colab_worker.ipynb</code> from the app, upload to Google Colab, choose <b>T4 GPU</b>, and run all cells.</td>
    <td width="25%" valign="top"><b>2. Copy credentials</b><br>The notebook mounts Google Drive, reuses your saved Drive <code>.api_token</code>, and prints your Cloudflare Tunnel URL + API Token.</td>
    <td width="25%" valign="top"><b>3. Connect in Supabox</b><br>Open <b>Colab Worker</b>, paste the URL + API Token, and click <b>Save &amp; Connect</b> to auto-load your Drive datasets.</td>
    <td width="25%" valign="top"><b>4. Upload, label &amp; train</b><br>Images and YOLO <code>.txt</code> labels save to Drive automatically; training runs on the Colab GPU and exports <code>best.onnx</code>.</td>
  </tr>
</table>

Google Drive folder layout created automatically by the worker:

```text
/content/drive/MyDrive/Colab/supabox/
├── supabox.json             datasets, classes, image index, and bounding-box database
├── .api_token               reusable Bearer token (delete to rotate)
├── inputs/                  uploaded JPEGs and thumbnails (<datasetId>/)
├── labels/                  auto-synced YOLOv8 .txt label files & classes.txt (<datasetId>/)
├── outputs/                 exported YOLOv8 .zip archives (<datasetId>/)
└── models/                  trained best.onnx, meta.json, and YOLO runs (<datasetId>/)
```

Worker endpoints exposed over Cloudflare Tunnel:

- `GET /health` — verifies tunnel reachability, GPU availability, Drive mount, and Bearer token validity.
- `GET /files` — lists all saved `inputs/`, `labels/`, `outputs/`, and `models/` stored in Google Drive.
- `GET /files/{category}/{path}` — streams an authenticated Drive file to the browser.
- `POST /process` — handles multipart image uploads (`action=upload`), Drive DB + YOLO label sync (`action=db_load`, `action=db_save`), Drive cleanup (`action=delete`, `action=delete_dataset`), YOLOv8 zip packaging (`action=export`), and GPU training (`action=train`, `action=train_status`, `action=stop_train`).

> [!TIP]
> Cloudflare Quick Tunnel URLs (`https://xxx.trycloudflare.com`) change whenever a Colab runtime restarts, while your API Token is automatically reused from Google Drive. Re-run `colab_worker.ipynb` and paste the new URL into **Colab Compute Settings** — all your datasets, images, labels, and trained models reappear right where you left off.

<br>

## Export format

<table>
<tr>
<td width="50%" valign="top">

```text
MyDataset.zip
├── data.yaml
├── images/
│   ├── train/image_2103.jpg
│   ├── val/
│   └── test/
└── labels/
    ├── train/image_2103.txt
    ├── val/
    └── test/
```

</td>
<td width="50%" valign="top">

```yaml
# data.yaml
path: .
train: images/train
val: images/val
nc: 2
names:
  0: "phone"
  1: "charger"
```

```text
# labels/train/image_2103.txt
# class  cx     cy     w      h   (0-1)
0  0.4194 0.5279 0.2473 0.2885
```

</td>
</tr>
</table>

Classes are renumbered to `0..N-1` in index order, so the export always matches what Ultralytics expects.

<br>

## Built with

<table>
  <tr>
    <td valign="top"><b>App</b><br>Next.js 16 (App Router, Cache Components, Turbopack), React 19, Tailwind CSS 4</td>
    <td valign="top"><b>Backend</b><br>Supabase Postgres (Row Level Security + Auth) + Google Colab FastAPI Worker &amp; Google Drive</td>
    <td valign="top"><b>Vision</b><br>Ultralytics YOLOv8 (Colab GPU), onnxruntime-web (WebGPU, WASM fallback), heic-to</td>
  </tr>
</table>

<details>
<summary><b>Project structure</b></summary>
<br>

```text
src/
├── app/                   routes: /login, /admin, /admin/compute, /label, API routes
├── components/
│   ├── admin/             dashboard, colab-settings, uploader, export, testing, training
│   ├── annotator/         the touch-first labeling workspace
│   └── ui/                shared UI primitives
└── lib/
    ├── colab/             Colab Worker config store & HTTP client (/health, /process, /files)
    ├── supabase/          server and browser Postgres/Auth clients, Colab blob URL cache
    └── yolo/              export manifest builder, YOLOv8 decode and NMS (tested)
colab_worker.ipynb         Google Colab notebook (Drive mount + FastAPI + cloudflared)
colab_worker.py            standalone Python FastAPI worker module
supabase/migrations/       the database schema & RLS policies in SQL
```

</details>

<details>
<summary><b>npm scripts</b></summary>
<br>

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server on `0.0.0.0:3000`, reachable from phones on your Wi-Fi |
| `npm run build` / `start` | Production build and server |
| `npm run lint` / `typecheck` | ESLint and `tsc --noEmit` |
| `npm run test:yolo` | YOLO export tests |
| `npm run test:detect` | YOLO decode and NMS tests |
| `npm run db:link` | Link the repo to your Supabase project (once) |
| `npm run db:migrate` | Push `supabase/migrations/` |
| `npm run db:generate` | Create a migration from schema changes |
| `npm run db:pull` / `db:compare` | Pull the remote schema / diff against it |
| `npm run db:types` | Regenerate `src/types/supabase.ts` |

</details>

<br>

## Security

- Row Level Security on every Postgres table. Labelers read and label; only admins manage datasets, users and exports.
- Every Colab Worker endpoint (`/process`, `/files`) requires a high-entropy `Authorization: Bearer <token>` verified with constant-time comparison.
- All Google Drive file operations enforce `Path.resolve()` containment inside `/content/drive/MyDrive/Colab/supabox/`.
- `SUPABASE_SERVICE_ROLE_KEY` is used only in server routes and never reaches the browser.
- Public sign-up is off. Accounts are created by an admin.

More detail in [`docs/SETUP.md`](docs/SETUP.md).

<br>

## FAQ

<details>
<summary><b>What devices does it work on?</b></summary>
<br>
Any device with a modern browser: phone, tablet or laptop. Open the deployed URL in any browser, sign in, paste the active Colab Worker URL &amp; API Token, and start drawing boxes.
</details>

<details>
<summary><b>Is it free?</b></summary>
<br>
The software is MIT licensed. You don't even need a Supabase account — just Google Colab and Google Drive (15 GB free Drive storage and free T4 GPUs), plus optional Vercel Hobby hosting.
</details>

<details>
<summary><b>Where are my images, labels, and trained models stored?</b></summary>
<br>
Everything lives in your own Google Drive under <code>/content/drive/MyDrive/Colab/supabox/</code>: <code>supabox.json</code> (dataset/label database), <code>inputs/</code> (images), <code>labels/</code> (YOLO <code>.txt</code> files), <code>outputs/</code> (exported zips), and <code>models/</code> (trained <code>best.onnx</code>).
</details>

<details>
<summary><b>Can I train from the deployed Vercel site?</b></summary>
<br>
Yes. Because training runs on your Google Colab Worker via Cloudflare Tunnel rather than localhost, you can trigger GPU training and download trained ONNX models from any device.
</details>

<details>
<summary><b>Does it support segmentation or classification?</b></summary>
<br>
Bounding-box detection only for now. Contributions are welcome.
</details>

<br>

## Roadmap

- [ ] Model-assisted labeling: pre-fill boxes with your latest model
- [ ] Per-labeler stats and a review queue
- [ ] Segmentation masks
- [ ] Docker setup for fully self-hosted Supabase

Have an idea? [Open an issue](https://github.com/Danncode10/Supabox/issues).

## Contributing

Pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup and the checks to run before you open one.

<br>

<div align="center">
<sub>MIT License &copy; 2026 Lester Dann Lopez. If Supabox helps your research, a star on the repo helps others find it.</sub>
</div>
