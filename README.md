# Taiwan Dispatch

A private daily digest of Taiwan news. It is a plain static site: one page (`index.html`), a small data layer (`db.js`), and JSON files under `data/`. There is no framework, no build step and no database; this repository is the data store. A daily editor run commits new JSON files, and each commit redeploys the site.

The site is unlisted: `robots.txt` disallows everything and the page carries a `noindex` tag. Anyone with the link can read it.

## Files

| Path | Purpose |
| --- | --- |
| `index.html` | The page: Today, Week, Links and Watchlist tabs, plus search. |
| `db.js` | Gives the page the database interface it expects, backed by `data/`, `localStorage` and `api/state`. |
| `api/state.js` | Vercel serverless function that records the reader's watchlist choices and questions in this repository. |
| `data/` | All content (see below). |
| `manifest.webmanifest`, `icons/` | Lets the site be added to a phone home screen. |
| `robots.txt`, `vercel.json` | Keep the site out of search engines. |

To preview locally, run this in the repository folder and open http://localhost:8000 :

```bash
python3 -m http.server 8000
```

Locally there is no `api/state`, so watchlist changes and questions stay on the device.

## Data file formats

All files are UTF-8 JSON. Dates are `YYYY-MM-DD` in Taiwan time. A `week` is the date of that week's Monday. Only `https://` URLs are turned into links; anything else is shown as plain text.

### `data/index.json` (manifest)

The page never lists a directory; it reads this file first.

```json
{
  "editions": ["2026-11-27"],
  "linkdays": ["2026-11-27"],
  "weekly": [],
  "stories": { "2026-11-27": ["election-eve-final-rallies", "..."] }
}
```

- `editions`: dates that have `data/editions/{date}.json`, newest first.
- `linkdays`: dates that have `data/linkdays/{date}.json`, newest first. If absent, `editions` is used.
- `weekly`: Mondays that have `data/weekly/{week}.json`, newest first.
- `stories`: story ids per edition date, in edition order.

### `data/editions/{date}.json`

```json
{
  "date": "2026-11-27",
  "week": "2026-11-23",
  "sentence": "The day in a sentence.",
  "source_count": 97,
  "blocked": ["Outlet or page that could not be read (reason)"],
  "stories": [
    { "id": "story-slug", "beat": "politics", "headline": "…", "headline_zh": "…", "context": "…", "camps": ["independent", "green", "blue", "international"] }
  ]
}
```

`beat` is one of `politics`, `cross-strait`, `world`, `economy`, `energy`, `society`, `culture`. `camps` and `lean` values are `green`, `blue`, `independent`, `international`, `prc`, `official`.

### `data/stories/{date}--{id}.json`

```json
{
  "id": "story-slug", "date": "2026-11-27", "beat": "politics",
  "headline": "…", "headline_zh": "…", "context": "…",
  "sections": [ { "label": "What happened", "paragraphs": ["Text with numbered references. [1][2]"] } ],
  "framing": [ { "camp": "green", "outlets": "Outlet A, Outlet B", "text": "…" } ],
  "sources": [ { "n": 1, "outlet": "…", "lean": "independent", "title": "原文標題", "title_en": "English title", "url": "https://…", "date": "2026-11-27" } ],
  "chart": { "title": "…", "subtitle": "…", "rows": [ { "label": "KMT", "value": 14, "party": "kmt" } ], "source": "…", "source_url": "https://…" }
}
```

`[n]` in a paragraph links to the source whose `n` matches. `chart` may be `null`; `party` is `kmt`, `dpp`, `tpp`, `ind` or omitted. The chart is drawn after the first section.

### `data/linkdays/{date}.json`

```json
{
  "date": "2026-11-27", "week": "2026-11-23",
  "summaries": { "all": "…", "politics": "…", "cross-strait": "…" },
  "links": [ { "url": "https://…", "title": "…", "title_en": "…", "outlet": "…", "lean": "independent", "beat": "politics", "date": "2026-11-27", "note": "…" } ]
}
```

The Links tab shows the link days whose date falls in the week of the edition being read.

### `data/weekly/{week}.json`

```json
{
  "week": "2026-11-23", "range": "Nov. 23 to Nov. 29, 2026",
  "takeaways": [ { "title": "…", "text": "…", "beat": "politics", "sources": [ { "outlet": "…", "url": "https://…" } ] } ],
  "changed": ["What changed since last week"],
  "next": ["What to watch next week"]
}
```

### `data/watchlist.json`

Every issue, as written by the editor.

```json
{ "issues": [ { "id": "issue-slug", "name": "…", "beat": "economy", "why": "…", "status": "steady", "priority": false, "active": true, "ask": false, "latest": "…", "updated": "2026-11-27", "added_by": "claude" } ] }
```

`status` is `heating`, `steady`, `cooling` or `new`. `ask: true` shows the reader a "Still tracking this?" prompt.

### `data/status.json`

A note from the last run. The page does not read it.

```json
{ "last_edition": "2026-11-27", "last_run": "2026-11-27T14:05:00Z" }
```

## Reader state

- **Saved links** are kept in `localStorage` on each device and never leave it.
- **Watchlist changes** (prioritise, stop or resume tracking, add an issue, answering "Still tracking this?") and **"Look into this" questions** are sent to `api/state`, which commits them to the two files below. If the function is not set up, the write key is missing or wrong, or the call fails, the change is kept on the device, the page says "Saved on this device only.", and it is retried on later visits.

The page asks for the write key the first time a change is made and remembers it on that device. To enter or replace the key later, open the site once with `#setkey` at the end of the address.

### `data/reader/watchlist-overrides.json`

```json
{
  "issues": {
    "issue-slug": { "active": false, "priority": false, "ask": false, "updated": "2026-11-28T01:02:03.000Z" },
    "typhoon-recovery-mabc123": { "name": "Typhoon recovery", "added_by": "reader", "active": true, "priority": true, "created": "…", "updated": "…" }
  }
}
```

When rendering, the page starts from `data/watchlist.json` and applies `active`, `priority` and `ask` from the matching entry here. Entries with `added_by: "reader"` whose id is not yet in `data/watchlist.json` are shown as new issues awaiting background.

### `data/reader/queue.json`

```json
{ "questions": [ { "id": "…", "date": "2026-11-27", "story_id": "story-slug", "headline": "…", "question": "…", "status": "open", "created": "2026-11-28T01:02:03.000Z" } ] }
```

`status` is `open` until the editor answers it.

## Hosting on Vercel

Import this repository as a new Vercel project with these settings:

- **Framework Preset:** Other
- **Root Directory:** `./`
- **Build Command:** leave empty
- **Output Directory:** leave empty
- **Install Command:** leave empty

Then add three environment variables (Project → Settings → Environment Variables, Production):

| Name | Value |
| --- | --- |
| `GITHUB_TOKEN` | A fine-grained personal access token for this repository (below). |
| `GITHUB_REPO` | This repository as `owner/name`, for example `your-account/taiwan-dispatch`. |
| `WRITE_KEY` | A long passphrase you make up. Whoever knows it can change the watchlist and queue questions. |

Redeploy after adding or changing variables. Without them the site still works; reader changes just stay on each device.

Every commit redeploys the site, including the small commits the function makes for reader changes.

### Creating the GitHub token

1. On GitHub: Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.
2. Resource owner: the account that owns this repository.
3. Repository access: **Only select repositories**, and choose this repository only.
4. Repository permissions: **Contents → Read and write**. (Metadata read-only is added automatically.) Nothing else.
5. Pick an expiry, generate, and paste the token into Vercel as `GITHUB_TOKEN`. Do not commit it anywhere. When it expires, create a new one and update the variable.

## Contract for the daily editor

Each daily run must commit, to the default branch:

1. `data/editions/{date}.json` for the new edition.
2. `data/stories/{date}--{id}.json` for every story listed in that edition.
3. `data/linkdays/{date}.json` with that day's links and section summaries. `week` must be the Monday of that date's week.
4. `data/index.json`: add the date to the front of `editions` and `linkdays`, add its story ids under `stories`, and on Sundays add the week to the front of `weekly`.
5. `data/watchlist.json`: all issues, with `latest`, `updated`, `status` and `ask` brought up to date. Before writing it, read `data/reader/watchlist-overrides.json`:
   - Treat the reader's `active` and `priority` there as the truth for what to follow and what to prioritise.
   - For entries with `added_by: "reader"` not yet in the watchlist, add the issue to `data/watchlist.json` under the same id and fill in `beat`, `why` and `latest`.
6. `data/weekly/{week}.json` on Sundays.
7. `data/status.json`.
8. `data/reader/queue.json`: read the `open` questions, answer them in the edition, and mark each one answered by setting `status` to `"answered"` and adding `answered_in` with the edition date. Do not remove or reword the reader's questions.

The editor must **never change the reader's `active` and `priority` choices** in `data/reader/watchlist-overrides.json`, and must not delete entries from it. The one permitted edit there: when the editor sets `ask: true` on an issue again in `data/watchlist.json`, it removes the `ask` key from that issue's entry in the overrides file so the prompt shows again.

Everything else stays as it is: never rewrite past editions, stories or link days except to correct an error. Sources are always linked with `https://` URLs. No social media posts as sources and no news photographs.
