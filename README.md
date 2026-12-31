# The Daily Essence — ZimaBoard edition

Personal e-ink newspaper. Essence + source link up front, full text in an
appendix at the end as fallback.

- **Move**: colour PDF pushed with `rmapi` to `/DailyEssence`, old issues (>7d) cleaned up.
- **X4 (CrossPoint)**: EPUB via OPDS pull only. Japanese renders with the
  BIZ UDP `.cpfont` installed on the device; the EPUB embeds no font.
- **Kindle**: weekly edition only, EPUB emailed to Send to Kindle.
- **Archive**: SQLite (structured tables + search) and per-issue folders with
  `issue.json`, artifacts and `archive.md` under `data/`.
- **Feedback**: QR short URLs (`/r/DE-MMDD-NN`) redirect to the source;
  `/r/DE-MMDD-NN/mark/essence|question|try|not_for_me` records ◎/？/→/×.

## Editorial paths

1. Primary: Muse's English newsletter digest posts `issue.json` to
   `POST /api/issues` (Bearer `API_TOKEN`). See `examples/issue.json`.
2. Fallback: at 06:50 the app ingests RSS (`config/feeds.json`), Hacker News
   and Lobsters; at 07:50, if no daily issue exists, it publishes one itself
   (LLM editor when `LLM_PROVIDER`/`LLM_API_KEY` are set, otherwise a
   deterministic interest scorer).
3. Saturday 07:00: weekly edition compiled from the week's deep items,
   ranked by feedback marks, delivered to Move + Kindle + OPDS.

## Deploy on ZimaBoard

```bash
git clone <this repo> daily-essence && cd daily-essence
cp .env.example .env   # edit BASE_URL, API_TOKEN, Kindle/SMTP, Pocket Alert
mkdir -p data secrets/rmapi
docker compose up -d --build
curl http://localhost:8787/health
```

`BASE_URL` must be reachable from the X4 and your phone (Tailscale MagicDNS
name or LAN hostname). Do not expose the port to the public internet.

### rmapi auth (once)

```bash
docker compose run --rm daily-essence rmapi   # follow the one-time code flow
docker compose run --rm daily-essence rmapi ls /
```

The token persists in `secrets/rmapi/`.

### X4 OPDS (once)

CrossPoint: Settings → Connectivity → OPDS Servers → add
`http://<BASE_URL host>:8787/opds`. Then open the catalog on the X4 and
download the day's issue. Install the BIZ UDP `.cpfont` package first and
select BIZUDPGothic/BIZUDPMincho as the reader font.

### Kindle (once)

1. Find the Kindle's Send to Kindle address and add `SMTP_FROM` to the
   Approved Personal Document Email List (Amazon → Manage Your Content and
   Devices → Preferences → Personal Document Settings).
2. Test: `docker compose exec daily-essence bun run src/cli.ts publish-weekly`

### Muse digest handoff

```bash
curl -X POST "$BASE_URL/api/issues" \
  -H "Authorization: Bearer $API_TOKEN" -H 'content-type: application/json' \
  -d @issue.json
```

## Operations

- Admin/status page: `GET /` (issues + delivery ledger).
- Search archive: `GET /api/search?q=...`
- Retry a failed issue: `POST /api/issues/:id/retry` (Bearer token).
- Failures notify via Pocket Alert when `POCKETALERT_TOKEN` is set;
  delivery retries run at 08:30 (max 3 attempts).
- Backup: copy `data/` (SQLite + issue folders). It is self-contained.
- Schedule (Asia/Tokyo): 06:50 ingest, 07:50 daily fallback publish,
  Sat 07:00 weekly, 08:30 delivery retry, 03:00 Move cleanup.

## Local development

```bash
bun install
bun test
DATA_DIR=/tmp/de-test RMAPI_ENABLED=0 bun run src/cli.ts publish-file examples/issue.json
DATA_DIR=/tmp/de-test bun run src/app.ts
```

Renderer needs Python with `weasyprint segno pillow trafilatura` and Noto CJK
fonts (the Docker image installs them).
