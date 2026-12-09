# REHANVIP CODE

Coding AI powered by **Google AI Studio (Gemini)**. Chat with an AI coding partner, generate complete
projects, edit files, preview them live and download a ZIP — all from one local web app.

The app has a **professional landing page** at `/` and the studio at `/app` (also `/studio`).
Local: `http://127.0.0.1:8000/` → home, `http://127.0.0.1:8000/app` → studio.

SEO extras: meta description/Open Graph, JSON-LD, dynamic `/robots.txt` and `/sitemap.xml`.

- **7 Gemini models** selectable from the top bar (Gemini 3.5 Flash-Lite — the default, fastest on
  the free tier — plus 3.1 Flash-Lite, 4 Hydrogen, 4 Neon, 4 Carbon, 3.8 Flash and 3.6 Flash).
  Model access is plan-wise: **Free 1 · Starter 3 · Pro 5 · Max/Annual all 7** (see the
  coins/plans section).
- **Build mode** writes complete project files (`index.html`, CSS, JS, …) straight into the workspace.
- **Chat mode** explains code, reviews it, fixes bugs and answers questions.
- **Live preview** for generated HTML/CSS/JS projects, with a page switcher for every `.html` file
  and in-preview navigation between pages.
- **Auto-fix** — if the preview throws an error (or references a missing CSS/JS file), the app sends
  the error + project to Gemini, applies the corrected files and reloads the preview. It retries up
  to 6 times, stops early if the AI returns unchanged code or the same error keeps coming, then shows
  the error with a Retry button. Can be turned off in Settings.
- **ZIP / file upload** — drag a ZIP on the workspace (or use **📤 Upload**). The server extracts it
  safely (zip-slip/junk folders ignored), replaces the project and checks the code.
- **Code check** — every upload is scanned for JS syntax errors, invalid JSON and missing local
  CSS/JS/image references. Issues are shown in the preview panel and auto-fix starts on them.
- **One-click deploy** — **🚀 Deploy** publishes the project to **Netlify**, **Vercel** or
  **GitHub Pages** using your own hosting token. Tokens stay in your browser's localStorage and are
  never written to the server or logs.
- **Accounts (optional)** — `/login` page with email + password. Passwords are hashed with PBKDF2
  (120k iterations) and sessions use signed HttpOnly cookies. Guest mode still works — `/app` opens
  without login.
- **Premium plans** — pricing section on the home page (₹199 / ₹399 / ₹799 / ₹1199) with a UPI QR
  payment modal. QR is generated in the browser from the UPI ID (no external service), with copy and
  "Pay in UPI app" deep links.
- **Filename-mismatch fallback** — if `index.html` links `game-styles.css` but the project actually
  has `game.css`, preview inlines the existing stylesheet instead of showing a broken/blank page.
- **ZIP download** of the whole project.
- **Zero-install backend**: only Python's standard library is used (no pip packages, no Node build).

## 1. Run it

```bash
cd backend
python3 app/main.py
```

Open <http://127.0.0.1:8000> — landing page at `/`, studio at `/app`, optional login at `/login`.

On Android/Termux this works out of the box with the pre-installed Python — nothing to install.

From the project root you can also use `./start.sh` to run and `./stop.sh` to stop the server.

### Keep it always online (auto-restart)

`./online.sh` starts the server **and** a watchdog:

```bash
cd /data/user/0/ai.antigem/files/home/projects/rehanvip-code-ai
./online.sh
```

- `keepalive.sh` checks `/health` every 15 seconds and restarts the server automatically if it
  stops responding (logs: `data/keepalive.log`).
- It also takes an Android **wake-lock** so the CPU does not sleep while hosting locally.
- A boot hook is installed at `~/.termux/boot/rehanvip-code.sh` — install the **Termux:Boot** app
  and open it once so the server starts when the phone reboots.
- `online.sh` is also hooked into `~/.zshrc` / `~/.bashrc`, so opening a terminal brings the server
  back automatically.
- For Android to keep it alive, disable battery optimisation for this app
  (Settings → Apps → Antigem/Termux → Battery → Unrestricted).

Note: `127.0.0.1` is reachable only from this device. To open the app from another device on the
same Wi-Fi, start with `HOST=0.0.0.0 ./online.sh` and use the phone's LAN IP.

### Share it on the internet (free public URL)

`./online.sh` also starts a free **localhost.run** SSH tunnel and its own watchdog
(`tunnel.sh`). The current public URL is written to `data/public-url.txt`:

```bash
cat data/public-url.txt
```

The tunnel restarts automatically if it drops, but the free domain **rotates** — after a restart
you get a new URL. For a permanent address, deploy the app itself to a free host.

### Permanent free hosting (Render)

A `Dockerfile` and `render.yaml` are included, so the app can run 24/7 on
[Render](https://render.com) free tier:

1. Push this folder to a GitHub repo (or use **New → Blueprint** in Render and point it at the repo).
2. Render → **New → Web Service** → Docker → pick the repo. `render.yaml` already sets
   `plan: free`, `healthCheckPath: /health` and `HOST=0.0.0.0`.
3. Add the `GEMINI_API_KEY` environment variable (Render prompts for it).
4. Open `https://<service-name>.onrender.com`.

Free Render services sleep after ~15 minutes without traffic and take ~1 minute to wake up.
`settings.json` is not persistent there, so keep the API key in the `GEMINI_API_KEY` env var.
Sleeping **also wipes `data/`**, which logs everyone out and deletes accounts. `keepalive.sh` pings
the Render URL every 10 minutes to keep the free instance awake while the local device is running.

### Free permanent accounts (no paid disk)

Render's free disk is ephemeral, so accounts, coins and payments are mirrored to a **private
GitHub data repo** instead of a paid disk. The backend pulls `users.json` + `payments.json` on
boot and pushes them after every change (debounced), so a redeploy or sleep/wake restores
everything.

1. Create a **private** repo, e.g. `your-name/rehanvip-code-data`.
2. Add these env vars to the Render service:

| Variable | Meaning |
| --- | --- |
| `DATA_REPO` | `owner/private-repo` (e.g. `anadilanadil562-sudo/rehanvip-code-data`) |
| `DATA_REPO_TOKEN` | GitHub token with `repo` scope (or a fine-grained token limited to that one repo) |
| `DATA_REPO_BRANCH` | optional, defaults to `main` |

Leave `DATA_REPO` unset for local use — `data/` then stays the source of truth. The data repo
stays private and only holds `users.json` + `payments.json` (PBKDF2 password hashes, never plain
passwords). If you'd rather use a paid persistent disk, mount it at `/app/data` and skip this.

Optional environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8000` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` to allow other devices on your Wi-Fi) |
| `GEMINI_API_KEY` | – | Use a key from env instead of the Settings screen |
| `ADMIN_TOKEN` | generated file | Password for `/admin` (payment approval panel) |
| `SESSION_SECRET` | `data/secret.key` | Stable cookie signing key (32+ chars) so sessions survive a redeploy |
| `DATA_REPO` | – | `owner/private-repo` for free permanent state |
| `DATA_REPO_TOKEN` | – | GitHub token used to read/write the data repo |
| `DATA_REPO_BRANCH` | `main` | Branch of the data repo |

## 2. Add your Google AI Studio key

1. Open <https://aistudio.google.com/app/apikey> and create a free API key.
2. In the app click **API Key** (top-right) or the settings dialog that opens on first run.
3. Paste the key, choose a default model and press **Test connection**, then **Save**.

The key is stored only on this device in `data/settings.json` (file mode `600`) and is never
returned in full by the API. You can remove it any time from the same dialog.

## 3. Use it

- Select a model in the top bar.
- Pick **Chat** for questions/reviews or **Build** for full project generation.
- Example prompts:
  - `Ek todo app banao with dark UI, filters aur localStorage.`
  - `Mera React component slow hai, isko optimize karo.`
  - `Yeh error kya hai: "Cannot read properties of undefined"?`
- Generated files appear in the workspace automatically in **both** Chat and Build modes — no need to
  press "Add to project".
- The parser accepts `===FILE: path===` blocks **and** ordinary markdown like `### index.html` +
  a code fence, so files still apply when the model forgets the marker format.
- Asking for a **new** project/app/site (`naya game banao`, `new landing page create karo`) clears the
  old files + old chat first, then builds from scratch — purana code preview me nahi rehta.
  Small changes (`navbar add karo`, `bug fix karo`) still merge into the existing project.
- **🆕 New project** button (top bar, double-tap) clears files + chat manually.
- In **Preview**, use the page dropdown (top-right) to open any generated `.html` page; local links
  inside the preview also navigate between pages.
- Click any HTML file in the file list to switch the preview to that page, or use **Files → ▶ Preview**.
- **↗ Open** opens the whole project in a new browser tab with working relative links (`about.html`,
  `style.css`, `app.js` sab chalte hain).
- If the preview errors, **Auto-fix** kicks in automatically (Settings → Auto-fix toggle).

### Upload an existing project

1. Click **📤 Upload** (or drag a file onto the workspace).
2. Choose a `.zip` of your project or individual source files.
3. The old project is replaced, the ZIP is unpacked (single top-level folder is flattened, junk like
   `__MACOSX`, `.git`, `node_modules` is skipped, binary assets are skipped) and the preview opens.
4. **🔍 Check** runs the code check again any time. If errors are found and Auto-fix is ON, Gemini
   patches the files automatically.

### Deploy to hosting

1. Click **🚀 Deploy**.
2. Pick **Netlify**, **Vercel** or **GitHub Pages**.
3. Paste a personal access token (the dialog has a direct link for each provider), press
   **Login / Verify** to confirm the account, then **🚀 Deploy now**.
4. The live URL appears in the dialog. Netlify remembers the site id so the next deploy updates the
   same site; GitHub remembers the repo name. Tokens are stored only in localStorage on this device
   (uncheck "Token is device par yaad rakho" to skip saving).

## Coins, plans & admin

Chat is coin-based. Plans (see `PLANS` in `backend/app/main.py`):

| Plan | Price | Coins |
| --- | --- | --- |
| Free | ₹0 | 20 / month + 100 daily for the first 7 login days |
| Starter | ₹199 / 1 month | 300 |
| Pro | ₹399 / 3 months | 1,200 |
| Max | ₹799 / 6 months | 3,000 |
| Annual | ₹1199 / 12 months | 8,000 |

- **Daily login bonus:** the first request of each IST day adds 100 coins, for the first 7 login
  days (max 700 bonus coins). It is idempotent — reloading or chatting again the same day never
  grants it twice. Signup includes the day-1 bonus, so a new account starts with 20 + 100 = 120.
- 1 chat message = 1 coin, build mode = 2 coins, auto-fix is free.
- **Plan-wise model lock:** each model has a `minPlan` / `minRank` in `backend/app/main.py`, and the
  plan rank is `free 0 · starter 1 · pro 2 · max 3 · annual 4`.

  | Plan | Models | Build / Agent |
  | --- | --- | --- |
  | Free | 1 — Gemini 3.5 Flash-Lite | 🔒 |
  | Starter | 3 — + 3.1 Flash-Lite, 3.6 Flash | ✅ |
  | Pro | 5 — + 3.8 Flash, 4 Hydrogen | ✅ |
  | Max | 7 — + 4 Neon, 4 Carbon | ✅ |
  | Annual | 7 — all models | ✅ |

  A locked model returns HTTP 403 (`needPremium: true`) with the required plan; the studio greys it
  out with a 🔒 badge that names the plan (e.g. `🔒 Pro+`) and falls back to the best model the
  current plan can use. Build/Agent needs at least Starter. Auto-fix is free on every plan and
  silently uses a model the plan can access. Enforcement is server-side, so it cannot be bypassed
  from the browser.
- Coins are checked and deducted **server-side** before the Gemini stream starts; a failed request
  with no tokens is refunded. Guests cannot chat — signup gives 20 coins + the day-1 bonus.
- Payment: QR / UPI ID `mddilmohamad01@ybl` → user enters the 12-digit UTR in the pricing dialog →
  claim appears in `/admin` → **Approve & activate** adds the plan's coins and extends the plan.
  (True automatic activation needs a payment gateway with a webhook, e.g. Razorpay/Cashfree.)

Set `ADMIN_TOKEN` in the environment (or read the generated `data/admin-token.txt`) and open
`/admin`. The token is sent as the `X-Admin-Token` header, never in the URL.

## Project layout

```
backend/app/main.py   zero-dependency HTTP server + Gemini streaming proxy
web/                  UI (home, studio, login, admin + CSS/JS)
data/settings.json    local API key + model (auto-created, git-ignored)
data/users.json       accounts, plans and coins (PBKDF2 hashes, git-ignored)
data/payments.json    UPI UTR claims for admin approval (git-ignored)
legacy/               original Firebase starter files (kept for reference)
firebase/             optional legacy database rules
```

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | server + key status |
| `GET` | `/api/models` | the 7 Gemini models |
| `GET` | `/api/settings` | masked settings |
| `PUT` | `/api/settings` | save key/model |
| `GET` | `/api/plans` | plans + coin costs |
| `POST` | `/api/auth/signup` | create account (20 free coins) |
| `POST` | `/api/auth/login` | login (sets signed cookie) |
| `POST` | `/api/auth/logout` | clear session |
| `GET` | `/api/auth/me` | current user, plan and coin balance |
| `POST` | `/api/payment/claim` | submit a UPI UTR for plan activation |
| `GET` | `/api/admin/payments` | pending claims (needs `X-Admin-Token`) |
| `POST` | `/api/admin/approve` | activate a plan + add coins |
| `POST` | `/api/admin/reject` | reject a claim |
| `POST` | `/api/settings/test` | verify the key with a tiny request |
| `POST` | `/api/chat` | SSE token stream (`meta/token/coins/error/done`) |
| `POST` | `/api/upload` | extract a base64 ZIP (or text files) into project files |
| `POST` | `/api/preview` | store a project for the new-tab preview |
| `POST` | `/api/deploy/verify` | validate a Netlify/Vercel/GitHub token |
| `POST` | `/api/deploy` | publish project files to a static host |
| `POST` | `/api/download` | ZIP of provided project files |

The Gemini API is called server-side, so the key never reaches the browser.
