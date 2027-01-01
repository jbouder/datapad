/**
 * `bun scripts/check-deploy.ts`: the deploy workflow's check before it
 * builds and deploys (#232). Fails when cloudflare.config.ts would ship
 * without Access (an empty `ACCESS_AUD` or `ACCESS_TEAM_DOMAIN`) or with the
 * dev bypass (`DEV_ACCESS_EMAIL`), in production and in staging (#327),
 * whichever one is deploying. The rules are in deploy-config.ts.
 */
import config from '../cloudflare.config.ts';
import { DEPLOY_MODES, deployProblems } from './deploy-config.ts';

const problems = DEPLOY_MODES.flatMap((mode) =>
  deployProblems(mode, config({ mode, isPreview: false }).worker.env),
);
if (problems.length > 0) {
  for (const problem of problems) console.error(`::error::${problem}`);
  process.exit(1);
}
console.log(
  'cloudflare.config.ts: Access is configured, no dev bypass, in every deployment.',
);
