/**
 * What the deploy workflow checks in cloudflare.config.ts before it ships
 * (#232), pure so test/workflows.test.ts can run it: Access must be
 * configured, and the dev bypass must not be. With `ACCESS_AUD` empty the
 * Worker refuses everything (worker/access.ts), so a deploy like that is a
 * broken app at best; this makes it a failed deploy instead.
 */

/** The modes a deployment is built in: production and staging (#327). */
export const DEPLOY_MODES = ['production', 'staging'] as const;

/** The part of a Worker's config the check reads. */
export interface WorkerEnv {
  [name: string]: { type: string; value?: unknown } | undefined;
}

/** Every problem with one deployment's `env`; none is ready to ship. */
export function deployProblems(mode: string, env: WorkerEnv): string[] {
  const problems: string[] = [];
  // Only a plain text value counts: a secret here would be one the config
  // cannot vouch for.
  const value = (name: string) => {
    const binding = env[name];
    return binding?.type === 'text' && typeof binding.value === 'string'
      ? binding.value.trim()
      : '';
  };
  if (!value('ACCESS_AUD')) {
    problems.push(
      `${mode}: ACCESS_AUD is empty: set it to the Access application's audience tag (docs/self-hosting.md)`,
    );
  }
  if (!value('ACCESS_TEAM_DOMAIN')) {
    problems.push(
      `${mode}: ACCESS_TEAM_DOMAIN is empty: set it to <team>.cloudflareaccess.com`,
    );
  }
  if ('DEV_ACCESS_EMAIL' in env) {
    problems.push(
      `${mode}: DEV_ACCESS_EMAIL is set: it belongs in .dev.vars only, never in a deployment`,
    );
  }
  return problems;
}
