# Running Datapad on your own Cloudflare account

Datapad is personal: it holds your projects, notes and people. Everything
below keeps it reachable by you and nobody else. Allow about 20 minutes.

## Prerequisites

- A Cloudflare account with Zero Trust enabled (the free plan covers up to
  50 users; you need one).
- Node 22+, [bun](https://bun.sh), and this repository cloned.
- `npx cf auth login` done once on your machine.

## What it costs

A personal Datapad fits in the free plans: Workers Free includes
SQLite-backed Durable Objects, R2 has a free tier that holds years of
nightly backups (an export is kilobytes to a few megabytes), and Zero
Trust is free for up to 50 users. There is no third-party service and no
API key: summaries run in the browser. If you would rather be sure, set a
spend notification under Billing → Notifications; nothing in this app
needs a paid plan.

## 1. Make the config yours

`cloudflare.config.ts` ships with the author's own Access values. Before the
first deploy, replace them with yours, or blank `ACCESS_AUD` until step 4:

```ts
// DEPLOYMENTS.production
accessAud: '',
// worker.env
ACCESS_TEAM_DOMAIN: bindings.text(''),
BACKUP_HOUR: bindings.text('3'),
BACKUP_TIME_ZONE: bindings.text('America/New_York'),
BEFORE_COPIES_MAX_DAYS: bindings.text(''),
```

Both Access values are public, so they live here and not in a secret. The
app has no secrets at all; the only one you will create is the API token
GitHub Actions deploys with (below). `name` is the Worker's name and
`bucket` the backups bucket; change either if you like.

## 2. Create the backups bucket

```bash
npx wrangler@4 r2 bucket create datapad-backups
```

`cloudflare.config.ts` binds the bucket as `BACKUPS`, and a deploy whose bucket
does not exist fails, so this comes first. The bucket stays private;
nothing serves it publicly. Each user gets a folder named by their email:
the `main` space's backups sit directly in it
(`<email>/datapad-YYYY-MM-DD.json`), and every other space's in a
subfolder named by its id (`<email>/<spaceId>/datapad-YYYY-MM-DD.json`).

When the backup runs is two values in `cloudflare.config.ts`: `BACKUP_HOUR` (0–23,
default `3`) and `BACKUP_TIME_ZONE` (an IANA zone, default
`America/New_York`). Each user's Durable Object books its own alarm for that
hour. See [data.md § Backups](data.md#backups) for retention and restoring.

The copies written before an erase, a space's deletion, an import or a
restore (`before-*.json`) are kept until you delete them. To give them an
age limit instead, set `BEFORE_COPIES_MAX_DAYS` to a number of days; the
nightly alarm then deletes older ones. Empty (the default) keeps them all.

## 3. Deploy the Worker

```bash
bun install
npm run deploy
```

This publishes `datapad` at `https://datapad.<your-subdomain>.workers.dev`.
With `ACCESS_AUD` empty in `cloudflare.config.ts`, the Worker answers **401 to
everything**: it fails closed until Access is set up. That is expected.

`DEV_ACCESS_EMAIL` only ever lives in `.dev.vars`, which is never deployed,
and it is ignored whenever `ACCESS_AUD` is set, and on any hostname but
`localhost`. Do not add it as a var or secret in the dashboard.

This first deploy from your machine is the only one that may go out
without Access. The GitHub Actions deploy (below) runs
`bun scripts/check-deploy.ts` first and fails when `cloudflare.config.ts` has an
empty `ACCESS_AUD` or `ACCESS_TEAM_DOMAIN`, or any `DEV_ACCESS_EMAIL`. Run
it yourself before a manual deploy if you like.

## 4. Put Cloudflare Access in front

### On the workers.dev URL (one click)

The Zero Trust "Add public hostname" form only lists domains that are zones
in your account, and `workers.dev` is not one. Workers has its own switch:
1. Dashboard → **Workers & Pages** → **datapad** → **Settings** →
   **Domains & Routes**.
2. On the `workers.dev` row, select **Enable Cloudflare Access**.
3. The dialog shows two values. Copy both:
   - `POLICY_AUD`, the application's AUD tag;
   - `TEAM_DOMAIN`, `https://<team>.cloudflareaccess.com`.
4. Select **Manage Cloudflare Access** and make the policy allow exactly
   one email, yours. Login with One-time PIN is enough; add Google or
   another identity provider if you prefer.
5. Optional but recommended: on the application's **Additional settings**
   → **Cookie settings**, turn on HttpOnly and set SameSite to Lax.
6. Put the two values in `cloudflare.config.ts` (they are public). The Worker
   accepts the team domain with or without `https://`:

   ```ts
   // DEPLOYMENTS.production
   accessAud: '<POLICY_AUD>',
   // worker.env
   ACCESS_TEAM_DOMAIN: bindings.text('<team>.cloudflareaccess.com'),
   ```

   Set them here, not under the Worker's Settings → Variables: every deploy
   replaces dashboard vars with the ones in `cloudflare.config.ts`.
7. Deploy again (`npm run deploy`, or push to `main` with the workflow
   below).

### On a custom domain

Zero Trust → **Access controls** → **Applications** → **Create new
application** → **Self-hosted and private** → **Add public hostname**, pick
the domain, add the same one-email Allow policy, and copy the AUD tag from
the application's overview. If both hostnames are in use, they need the
same AUD (one application covering both) because the Worker checks one.

### Check it

- In a private window, open the app. You should land on the Access login.
- Sign in. The app loads, and Settings → Account shows your email.
- In the browser's developer tools, the `/ws` request should show `101`.
- `curl -i https://datapad.<subdomain>.workers.dev/` without a cookie gets
  Access's redirect; with a made-up `Cf-Access-Jwt-Assertion` header the
  Worker itself answers `401`.
- On a phone, add Datapad to the home screen (Safari: Share → Add to Home
  Screen; Chrome: ⋮ → Add to home screen or Install app). The icon should
  be the notepad mark. The icons are embedded in the page and manifest, so
  Access needs no change for them; a phone that installed it before may
  have kept a letter "D", so remove the icon and add it again. See
  [security.md § The home-screen icon](security.md#the-home-screen-icon)
  if it still shows a letter.

Sign out is in the account menu (and Settings → Account), which goes to
`/cdn-cgi/access/logout`.

### More than one person

Each email the policy allows gets its own Durable Object, empty at first,
and nothing is shared between them: add a colleague to the Access policy
and they get a Datapad of their own in your account, with their own
backups folder. Sharing one Datapad between emails is not a feature.

## 5. MCP clients

Datapad is an MCP server at `/mcp` ([mcp.md](mcp.md)). An MCP client
cannot sign in with Access, so it gets an OAuth token from Datapad
instead, and two things make that work.

**The `OAUTH_KV` namespace.** `cloudflare.config.ts` binds it without an id, and
the first deploy creates it (named `datapad-oauth-kv`) and
reuses it after. To make it yourself instead:

```bash
npx wrangler@4 kv namespace create OAUTH_KV
```

and put the `id` it prints on the binding:
`OAUTH_KV: bindings.kv({ id: '<id>' })`. The id is not
a secret. The namespace holds registered clients and grants, and tokens and
codes only as hashes.

**The `REGISTER_LIMIT` rate limiter.** `/oauth/register` is open to
anyone and each registration is a KV write, so `cloudflare.config.ts` binds a
[rate limiter](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
that allows five a minute per client IP; the next gets `429`. Nothing to
create: the deploy sets it up. Its `registerLimit` (`'225'`) is any
positive integer you choose, and must not be one another Worker in your
account uses for a different limiter; change it if it is. A registered
client nobody approves expires from `OAUTH_KV` after 60 days by itself.
For a harder cap, add a WAF rate-limiting rule on `/oauth/register` at the
zone (Security → WAF → Rate limiting rules).

**A Bypass application for the OAuth paths.** Access must let these paths
through to the Worker without a sign-in, because the client calls them
with no Access cookie:
- `/mcp`
- `/oauth/token`
- `/oauth/register`
- `/.well-known/oauth-authorization-server`
- `/.well-known/oauth-protected-resource`

Zero Trust → **Access controls** → **Applications** → **Create new
application** → **Self-hosted and private**. Add a public hostname for
each path above on Datapad's hostname (the path field takes the path; add
`/.well-known/oauth-protected-resource/*` too, for the `/mcp` document),
and give it one policy with the action **Bypass** and the selector
**Everyone**. A more specific path wins over the main application, so
everything else stays behind sign-in. Leave `/oauth/authorize` out: it is
the sign-in, and must stay behind the main application.

On the one-click workers.dev application, open it with **Manage Cloudflare
Access** and check the Zero Trust form lets you type the workers.dev
hostname with a path; if it does not, put Datapad on a custom domain for
MCP.

This does not open the data. The Worker sends exactly those paths to the
OAuth provider before its Access check, and the provider admits nothing
without a credential it issued: discovery is public metadata,
registration stores a client that can do nothing until you approve it on
the consent page (behind Access), the token endpoint wants a code or
refresh token it issued with PKCE, and `/mcp` wants a bearer it issued.
Every other path, `/oauth/authorize` included, is still checked against
Access in the Worker and answers `401` without it.

**Check it**, after a deploy:

```bash
curl -i https://<host>/.well-known/oauth-protected-resource/mcp   # 200, JSON
curl -i -X POST https://<host>/mcp                                 # 401 from the Worker, WWW-Authenticate: Bearer …
curl -i https://<host>/oauth/authorize                             # Access's sign-in redirect
claude mcp add --transport http datapad https://<host>/mcp
```

Then, in Claude Code, ask for `whoami`: it answers with your email.

## Summaries

Nothing to configure. Summaries run in the browser on a local WebLLM model;
there is no API key. The browser needs WebGPU (recent Chrome, Edge, Safari
or Firefox on most hardware); without it Summarize says so and does
nothing else. If you serve the assets somewhere other than Workers, keep
the CSP from `public/_headers`: the model needs `'wasm-unsafe-eval'` and
its download hosts in `connect-src`.

## Custom domain

Add a custom domain to the Worker (Workers & Pages → datapad → Settings →
Domains & Routes), then cover it with Access as above. The Worker checks
the AUD, so a hostname that Access does not cover gets 401.

## Deploy from GitHub Actions

`.github/workflows/ci.yml` runs on every pull request and on `main` and
`staging`: Biome, knip, type check, build, Vitest in workerd with
coverage, then Playwright + axe (desktop and phone) against `vite
preview`, split across four runners on the Playwright container image.
The `check` job also runs `bun audit` and fails on a known advisory of
moderate severity or above, and checks every installed package's license
against an allowlist. Each of these fails the job:
- **Licenses** (`npm run licenses`, `scripts/licenses.ts`): every package
  in `node_modules` carries an allowed license, or is named in its
  exceptions with the reason.
- **knip** (`npm run knip`, `knip.jsonc`): no unused file, export or
  dependency. Delete what is unused; ignore something only with a reason
  in `knip.jsonc`.
- **Coverage** (`npm run test:coverage`, `vitest.config.ts`): floors on
  `shared/` and `worker/`, just under where the suite is. Raise them as
  it grows. `.github/workflows/codeql.yml`
runs CodeQL (security-extended queries) over the TypeScript and over the
workflows themselves, on every pull request, on `main` and `staging`,
and weekly. `.github/workflows/deploy.yml` deploys `main` to production
after a green CI run, and `staging` to staging (below).
1. Create an API token from the **Edit Cloudflare Workers** template (it
   includes Workers KV Storage, which the first deploy needs to create
   `OAUTH_KV`).
2. In the repository: Settings → Secrets and variables → Actions, add
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. Settings → Environments → create `production` (add yourself as a
   required reviewer if you want a manual gate).
4. Settings → Branches (or Rules) → protect `main`: require the `check`
   and `e2e` status checks. The browser suite runs as four
   `e2e shard n/4` jobs; `e2e` is the one job that passes only when all of
   them do, so require it, not the shards. GitHub only offers a check once
   it has run. That is what this repository requires today. Recommended
   on top: require `codeql (javascript-typescript)` and `codeql (actions)`
   too, so a CodeQL finding blocks a merge, and require a pull request, so
   nothing reaches `main` (and so deploys) without one.
5. Settings → Advanced Security: turn on secret scanning and push
   protection (a push that contains a recognised credential is refused).

Without the secret the deploy job is skipped and the run stays green, so
forks and fresh clones are safe.

The e2e job signs in with the dev bypass (it writes a `.dev.vars` with
`DEV_ACCESS_EMAIL` and an empty `ACCESS_AUD` for the suite's own `--mode e2e` build
only). It
never uses real credentials.

### Staging

Staging is a lasting place to try changes before production. The
`staging` branch deploys to a second Worker, `datapad-v2`. It is the
`staging` entry of `DEPLOYMENTS` in `cloudflare.config.ts`, and it shares nothing with
production: its own Worker (and so its own Durable Objects), backups
bucket, `OAUTH_KV`, `REGISTER_LIMIT` counter and Access application. Its
names date from when staging was the v2 trunk; they stay, because
renaming the Worker or the bucket would leave staging's data behind.

The usual flow:
- A feature branch merges into `staging`. CI runs, then staging deploys
  by itself. Try the change there.
- `staging` merges into `main`. CI runs, then production deploys.
- A small fix can go straight to `main`. Merge `main` back into
  `staging` afterward so the two do not drift.

`.github/workflows/deploy.yml` picks the target from the branch. A
successful CI run on `main` deploys production. One on `staging` builds with `--mode staging` (the Vite plugin then writes the
staging config that `cf deploy --prebuilt` ships) and deploys `datapad-v2`
under the GitHub environment `staging`. `bun scripts/check-deploy.ts`
checks production's config and staging's, so it refuses an empty
`ACCESS_AUD` or `ACCESS_TEAM_DOMAIN`, or any `DEV_ACCESS_EMAIL`, in
either.

To set it up once:
1. Create the bucket: `npx wrangler@4 r2 bucket create datapad-v2-backups`.
2. Create an Access application for the staging hostname
   (`datapad-v2.<subdomain>.workers.dev`), with the same Allow policy as
   production, as in [step 4](#4-put-cloudflare-access-in-front). Put its
   audience tag in `DEPLOYMENTS.staging.accessAud`. Every Access rule holds
   unchanged; never add a Bypass for the whole Worker.
3. Give `DEPLOYMENTS.staging` a `registerLimit` of its own (production
   uses `225`, staging `327`), so the two Workers do not share a counter.
4. Leave the `OAUTH_KV` binding without an id. The first staging deploy
   creates the Worker's own namespace. Check under Storage & Databases →
   KV that it is not production's.
5. Protect `staging` like `main`: require `check` and `e2e`. CI and
   CodeQL run on pushes to `staging` as well as `main`.
6. Push to `staging`. GitHub creates the `staging` environment on the first
   deploy.

MCP on staging is optional. To use it, add a Bypass application for
exactly the OAuth paths on the staging hostname, as in
[step 5](#5-mcp-clients).

**Data.** Staging starts empty. To try it on your own data, once:
1. On production, open each space and Settings → Data → **Export**.
2. On staging, sign in, create the same spaces (Settings → Spaces), and in
   each one Settings → Data → **Import…** that space's file.

Import replaces a document with the same id and keeps everything else,
so repeating it is safe.
Nothing on staging writes back to production. Changes made on staging
stay there, and production's data is never touched by it.

### Pull request previews: off

Holocron deploys a Worker per pull request. Datapad does not, because a
preview Worker on a new hostname would not be behind Access. The Worker's
JWT check means it would answer 401 rather than leak, but it would also be
useless. To turn previews on later:
1. Create an Access application for the wildcard
   `datapad-pr-*.<subdomain>.workers.dev` with the same policy, and confirm
   the previews' tokens carry an AUD the Worker accepts (one application, or
   the preview's own AUD set as its var).
2. Port holocron's `.github/workflows/preview.yml`, naming Workers
   `datapad-pr-<number>`.
3. Remember each preview has its own, empty Durable Objects.

### Dependency updates

Dependabot opens grouped monthly pull requests for npm packages (via bun)
and GitHub Actions, labeled `dependencies`. They run CI like any other PR
and never deploy until merged. The policy:
- **Minors and patches** arrive as one grouped PR. Merge it once CI is
  green.
- **Majors** arrive one PR each. Review them by hand: read the release
  notes, run the app (`npm run dev`) and the full `npm run e2e`, and
  update the code and docs that the change touches in the same PR.
- **Actions** are pinned to a commit SHA with a `# vX.Y.Z` comment, and
  Dependabot moves both together. `test/workflows.test.ts` fails on any
  `uses:` that is not pinned that way, on one action pinned to two
  versions, and on `pull_request_target`. To add an action, resolve its
  tag with `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`.
- **Bun** is one version: `packageManager` in `package.json`. setup-bun
  reads it (`bun-version-file`) and the e2e container installs exactly
  it; `test/workflows.test.ts` fails if a workflow does otherwise. Move
  it by changing that one field.
- **The Playwright image** is pinned by digest, with its tag in a
  comment; the tag must match `@playwright/test` (pinned exactly). When
  that moves, resolve the new digest with `docker buildx imagetools
  inspect mcr.microsoft.com/playwright:v<version>-noble` and update both.
  `test/workflows.test.ts` checks the pin and the match.
- **The summary model** is pinned in `src/lib/summary-pins.ts`: its
  WebGPU library to a commit, its weights to a Hugging Face revision,
  with the integrity hashes WebLLM checks. A WebLLM update that changes
  its libraries fails `test/summary-pins.test.ts` until the pins move;
  the file says how.
- **Advisories.** `bun audit --audit-level=moderate` in CI fails on any
  known advisory in the installed packages, moderate and up, including
  ones published after the lockfile last changed. Fix it with an update,
  or, for a package only a dependency pulls in, an `overrides` entry in
  `package.json` (as `undici` and `zod` have now). If no fixed release
  exists yet, skip that one advisory with `--ignore=GHSA-…` in `ci.yml`
  and a comment saying why, and remove it once a fix ships. Low-severity
  advisories are reported but do not fail CI.

## Local development

```bash
cp .dev.vars.example .dev.vars   # DEV_ACCESS_EMAIL=dev@example.com
npm run dev
```

Change `DEV_ACCESS_EMAIL` to get a fresh, empty Datapad. Local data lives
in `.cloudflare/state`; delete that folder to start over.

## Observability

Workers observability is on in `cloudflare.config.ts`. The Worker logs one JSON
line per error (the path, the request id and the error's message, never an
email or content), one per crash a browser reports, one per security event
and one per backup. `npm run tail` streams live logs;
[architecture.md](architecture.md#logs) says what each line means. A 500
names its request (`requestId`, also the `x-request-id` header and the
request's `cf-ray`): search the logs for it.

`GET /api/health` (behind Access, like everything) answers
`{ "ok": true, "version": "0.1.0", "commit": "a1b2c3d" }` when your object
is reachable: which build is running. Settings → Account and Help → About
show the same.

### Alerts

Nothing pages you by default. Two alerts are worth setting up once:
1. **Error rate.** Dashboard → **Notifications** → **Add**, choose the
   Workers notification for errors (Cloudflare lists it under **Workers**;
   pick the `datapad` Worker if asked) and send it to your email. Where
   your plan offers it, Workers & Pages → `datapad` → **Observability**
   can also alert on a query; there, alert when `$metadata.level = "error"`
   lines exceed a handful in 15 minutes.
2. **A failed nightly backup.** In Workers & Pages → `datapad` →
   **Observability**, save a query for lines where `what = "backup"` and
   `level = "error"` (the Durable Object's backup failures, which carry
   `retryAt`), and add an alert on it that fires on any match. Settings →
   Backups also says so in `warn` when the latest attempt failed or a space
   has gone two days without a backup, so check it now and then even with
   the alert in place.

Cloudflare's dashboard moves; if a menu above is named differently, look
for Notifications (account level) and the Worker's Observability tab.

## Updating

Pull, `bun install`, `npm run check && npm run build && npm test`, then
deploy. The Durable Object class is declared under `exports` in
`cloudflare.config.ts`; never rename or remove it. The object's own schema (`SCHEMA_VERSION` in
`worker/datapad.ts`) upgrades itself on the first wake after a deploy, in
one transaction, and a failed upgrade leaves the old layout whole.

Releases are tags on `main` (`v0.1.0`, …) with a GitHub release each;
[CHANGELOG.md](../CHANGELOG.md) says what changed and whether the export
format did. Every release imports every earlier export and backup.

## Rolling back

Every deploy is a Worker version. List them, then put an earlier one back
in seconds:

```bash
npx wrangler@4 deployments list --name datapad  # what was deployed, newest first
npx wrangler@4 versions list --name datapad     # every uploaded version, with its id
npx wrangler@4 rollback --name datapad          # the previous version
npx wrangler@4 rollback <version-id> --name datapad
```

The dashboard does the same (Workers & Pages → your Worker → Deployments).
A rollback changes the code only: your data in the Durable Object and the
backups in R2 stay as they are.

**Within one schema** that is all there is to it.

**Across a schema bump** it is not. The first wake after a deploy that
raised `SCHEMA_VERSION` (in `worker/datapad.ts`) upgraded your object's
storage, and older code cannot read the newer layout. So it does not try:
the object refuses to start, reads and writes nothing (the nightly backup
does not run either), and every call and the socket answer 503 "This
Datapad's data is from a newer version; deploy that version again".
`GET /api/health` answers `{ "ok": false, "error": "…" }` with the same
words, the log has `"what":"startup"` lines, and the app shows Offline.
Nothing is lost. Either:

- **Redeploy forward:** `npx wrangler@4 rollback <newer-version-id> --name datapad`, or
  deploy that commit again. The app reconnects on its own. Then fix
  forward from there.
- **Restore a backup taken before the bump,** if the newer version is the
  problem with your data rather than with its code: redeploy forward
  first, then Settings → Data → Backups → Restore the day before the
  upgrade (or import that file). Every release imports every earlier
  export, so the newer code reads the older backup; the reverse is not
  promised, so keep the backups from before a bump until you are sure.

Running older code over data already upgraded is not supported: the only
way back to an older schema is a fresh object (see
[data.md § Deleting everything](data.md#deleting-everything)) with an
older backup imported into it.
