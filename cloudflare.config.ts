import { bindings, defineConfig, exports } from 'cf/config';

/**
 * What differs between the deployments. Nothing here is a secret.
 *
 * Staging (#327) is where changes are tried before production, deployed by
 * .github/workflows/deploy.yml after CI passes on a push to the `staging`
 * branch, built with `--mode staging`. Nothing is shared with production:
 * its own Worker (and so its own DATAPAD namespace), backups bucket,
 * OAUTH_KV, rate limiter and Access application. See docs/self-hosting.md
 * § Staging. The `datapad-v2` names date from when staging was the v2
 * trunk. Keep them: renaming the Worker or the bucket would leave staging's
 * data behind in the old ones.
 */
const DEPLOYMENTS = {
  production: {
    name: 'datapad',
    bucket: 'datapad-backups',
    registerLimit: '225',
    accessAud:
      'd62a172b799c1ce9fc8be3e15256b4546a79684dfef02e7d491491d112b3f1c2',
  },
  staging: {
    name: 'datapad-v2',
    bucket: 'datapad-v2-backups',
    registerLimit: '327',
    accessAud:
      '2c401460ff80c4fc90db77c3fd0aad67a3952e534f2832d72cdc867142e075ae',
  },
};

/** The modes that run on this machine or in CI only, never deployed. */
const LOCAL_MODES = ['development', 'e2e'];

export default defineConfig(({ mode }) => {
  const local = LOCAL_MODES.includes(mode ?? '');
  const deployment =
    mode === 'staging' ? DEPLOYMENTS.staging : DEPLOYMENTS.production;
  // A local build has its own name, so deploying one by mistake could never
  // replace production.
  const name = local ? 'datapad-local' : deployment.name;

  return {
    worker: {
      name,
      entrypoint: './worker/index.ts',
      compatibilityDate: '2026-10-01',
      compatibilityFlags: ['nodejs_compat'],

      // Every request reaches the Worker first, assets included, so the
      // Access check in worker/access.ts covers index.html too. Unknown paths
      // fall back to the single-page app, so deep links like /projects/abc
      // load it.
      assets: {
        notFoundHandling: 'single-page-application',
        runWorkerFirst: true,
      },

      // One Durable Object per signed-in user, named by the verified email.
      // Its SQLite storage *is* the database. Nothing is ever wiped.
      exports: {
        DatapadObject: exports.durableObject({ storage: 'sqlite' }),
      },

      env: {
        ASSETS: bindings.assets(),
        DATAPAD: bindings.durableObject({
          worker: name,
          exportName: 'DatapadObject',
        }),

        // Nightly backups: each object writes its export here at BACKUP_HOUR
        // in BACKUP_TIME_ZONE and keeps the latest 30. Create the bucket once
        // (docs/self-hosting.md).
        BACKUPS: bindings.r2({ name: deployment.bucket }),

        // MCP clients' OAuth state (#152): registered clients, grants, and
        // tokens and codes stored only as hashes. Without an id, the first
        // deploy creates the namespace and later ones keep using it
        // (docs/self-hosting.md).
        OAUTH_KV: bindings.kv(),

        // `/oauth/register` is open to anyone (an MCP client cannot sign in
        // with Access), and every registration is a KV write. This caps it
        // per client IP (#225, worker/mcp/oauth.ts). `namespace` is any
        // positive integer of your choosing, unique among the rate limiters
        // in your account.
        REGISTER_LIMIT: bindings.rateLimit({
          namespace: deployment.registerLimit,
          simple: { limit: 5, period: 60 },
        }),

        // Cloudflare Access (Zero Trust). Both values are public. With
        // ACCESS_AUD empty the Worker answers 401 to everything, unless
        // .dev.vars sets DEV_ACCESS_EMAIL for local development. See
        // docs/self-hosting.md.
        ACCESS_TEAM_DOMAIN: bindings.text(
          'broad-term-b836.cloudflareaccess.com',
        ),
        // The Vite plugin reads .dev.vars only for bindings declared as
        // secrets, so the dev sign-in is declared in the local modes, and
        // only there. scripts/check-deploy.ts refuses it anywhere else.
        ...(local
          ? {
              ACCESS_AUD: bindings.secret(),
              DEV_ACCESS_EMAIL: bindings.secret(),
            }
          : { ACCESS_AUD: bindings.text(deployment.accessAud) }),

        BACKUP_HOUR: bindings.text('3'),
        BACKUP_TIME_ZONE: bindings.text('America/New_York'),
        // Days to keep the before-* copies written before an erase, delete,
        // import or restore; the nightly backup deletes older ones. Empty
        // (the default) keeps them until you delete them. See docs/data.md.
        BEFORE_COPIES_MAX_DAYS: bindings.text(''),
      },

      observability: { enabled: true },
    },
  };
});
