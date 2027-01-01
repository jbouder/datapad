import { describe, expect, it } from 'vitest';
import config from '../cloudflare.config';
import {
  DEPLOY_MODES,
  deployProblems,
  type WorkerEnv,
} from '../scripts/deploy-config';

/*
 * Every action the workflows use is pinned to a full commit SHA. A tag such
 * as `@v4` can be moved to different code by whoever controls the action's
 * repository; a SHA cannot. The trailing `# vX.Y.Z` comment is what
 * Dependabot reads and rewrites, so an update stays one reviewable pull
 * request that changes the SHA and the comment together. (After holotable's
 * test/workflow-pins.test.ts.)
 */

// Read at build time: the tests run in workerd, which has no file system.
const WORKFLOWS = import.meta.glob<string>(
  '../.github/workflows/*.{yml,yaml}',
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

const PACKAGE = JSON.parse(
  Object.values(
    import.meta.glob<string>('../package.json', {
      query: '?raw',
      import: 'default',
      eager: true,
    }),
  )[0] ?? '{}',
) as {
  packageManager?: string;
  devDependencies?: Record<string, string>;
};

const PINNED = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/;

function usesLines(): { file: string; line: number; ref: string }[] {
  return Object.entries(WORKFLOWS).flatMap(([file, text]) =>
    text.split('\n').flatMap((line, i) => {
      const match = /^\s*(?:-\s+)?uses:\s*(.+?)\s*$/.exec(line);
      return match?.[1]
        ? [{ file: file.replace(/^\.\.\//, ''), line: i + 1, ref: match[1] }]
        : [];
    }),
  );
}

describe('workflows', () => {
  it('are found, and use actions', () => {
    expect(Object.keys(WORKFLOWS)).toEqual(
      expect.arrayContaining([
        '../.github/workflows/ci.yml',
        '../.github/workflows/codeql.yml',
        '../.github/workflows/deploy.yml',
      ]),
    );
    expect(usesLines().length).toBeGreaterThan(0);
  });

  it('pin every action to a commit SHA with its version in a comment', () => {
    const unpinned = usesLines()
      .filter(({ ref }) => !ref.startsWith('./') && !PINNED.test(ref))
      .map(({ file, line, ref }) => `${file}:${line} ${ref}`);
    expect(
      unpinned,
      'pin each to `owner/repo@<40-hex sha> # vX.Y.Z` (resolve the tag with `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`)',
    ).toEqual([]);
  });

  it('pin one action to one version everywhere it is used', () => {
    const pins = new Map<string, Set<string>>();
    for (const { ref } of usesLines()) {
      // `github/codeql-action/init` and `/analyze` are one action.
      const [path = '', pin] = ref.split('@');
      if (!pin) continue;
      const action = path.split('/').slice(0, 2).join('/');
      pins.set(action, (pins.get(action) ?? new Set()).add(pin));
    }
    const split = [...pins].filter(([, p]) => p.size > 1).map(([a]) => a);
    expect(split, 'every use of an action carries the same pin').toEqual([]);
  });

  it('use the one bun version package.json names', () => {
    // `packageManager` is the version: setup-bun reads it through
    // `bun-version-file`, and the e2e container installs exactly it.
    expect(PACKAGE.packageManager).toMatch(/^bun@\d+\.\d+\.\d+$/);
    const offenders: string[] = [];
    for (const [file, text] of Object.entries(WORKFLOWS)) {
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        const where = `${file.replace(/^\.\.\//, '')}:${i + 1}`;
        if (/uses:\s*oven-sh\/setup-bun@/.test(line)) {
          // The step's own `with:` block: the lines indented past `uses:`.
          const indent = line.search(/\S/) + 2;
          const block: string[] = [];
          for (const next of lines.slice(i + 1)) {
            if (next.trim() && next.search(/\S/) < indent) break;
            block.push(next);
          }
          const step = block.join('\n');
          if (
            !/^\s*bun-version-file:\s*package\.json\s*$/m.test(step) ||
            /^\s*bun-version:/m.test(step)
          ) {
            offenders.push(`${where} setup-bun without bun-version-file`);
          }
        }
        if (
          /install\s+(?:--global|-g)\s+["']?bun\b/.test(line) &&
          !line.includes('packageManager')
        ) {
          offenders.push(`${where} installs bun without packageManager`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('pin the Playwright image by digest, at the @playwright/test version', () => {
    const images = Object.values(WORKFLOWS).flatMap((text) =>
      [...text.matchAll(/^\s*image:\s*(.+?)\s*$/gm)].map((m) => m[1] ?? ''),
    );
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      // A tag can be pushed again; a digest cannot. The comment keeps the
      // tag, so a reader (and the check below) knows which one it is.
      expect(image).toMatch(/^[\w./-]+@sha256:[0-9a-f]{64} # \S+$/);
    }
    const playwright = images.find((i) =>
      i.startsWith('mcr.microsoft.com/playwright@'),
    );
    expect(
      playwright,
      'the e2e job runs in the Playwright image',
    ).toBeDefined();
    const version = PACKAGE.devDependencies?.['@playwright/test'];
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(playwright).toMatch(new RegExp(` # v${version}-\\w+$`));
  });

  it('never use pull_request_target', () => {
    // It runs fork PRs with a write token and the repository's secrets.
    const offenders = Object.entries(WORKFLOWS)
      .filter(([, text]) => /^\s*pull_request_target\s*:/m.test(text))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });
});

/** The Worker as cloudflare.config.ts configures it in a mode. */
function worker(mode: string | undefined) {
  return config({ mode, isPreview: false }).worker;
}

describe('the deploy (#232)', () => {
  const deploy = WORKFLOWS['../.github/workflows/deploy.yml'] ?? '';

  it('checks Access is configured before it builds or deploys', () => {
    const check = deploy.indexOf('run: bun scripts/check-deploy.ts');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(deploy.indexOf('run: bun run build'));
    expect(check).toBeLessThan(deploy.indexOf('run: bunx cf deploy'));
  });

  it('passes the cloudflare.config.ts in this repository, staging included', () => {
    for (const mode of DEPLOY_MODES) {
      expect(deployProblems(mode, worker(mode).env)).toEqual([]);
    }
  });

  it('fails an empty ACCESS_AUD or team domain, and a DEV_ACCESS_EMAIL', () => {
    const text = (value: string) => ({ type: 'text', value });
    const good: WorkerEnv = {
      ACCESS_TEAM_DOMAIN: text('rebels.cloudflareaccess.com'),
      ACCESS_AUD: text('aud'),
    };
    const problems = (env: WorkerEnv) => deployProblems('staging', env);
    expect(problems(good)).toEqual([]);
    expect(problems({ ...good, ACCESS_AUD: text(' ') })).toEqual([
      expect.stringContaining('staging: ACCESS_AUD is empty'),
    ]);
    // A secret's value is not in the config, so it cannot be vouched for.
    expect(problems({ ...good, ACCESS_AUD: { type: 'secret' } })).toEqual([
      expect.stringContaining('staging: ACCESS_AUD is empty'),
    ]);
    expect(problems({ ...good, ACCESS_TEAM_DOMAIN: text('') })).toEqual([
      expect.stringContaining('staging: ACCESS_TEAM_DOMAIN is empty'),
    ]);
    for (const type of ['text', 'secret']) {
      expect(
        problems({ ...good, DEV_ACCESS_EMAIL: { type, value: 'dev@x.test' } }),
      ).toEqual([expect.stringContaining('DEV_ACCESS_EMAIL is set')]);
    }
    expect(problems({})).toHaveLength(2);
  });

  it('keeps the dev bypass to local builds, which cannot pass as a deploy', () => {
    for (const mode of ['development', 'e2e']) {
      const local = worker(mode);
      expect(local.env).toHaveProperty('DEV_ACCESS_EMAIL');
      expect(local.name).toBe('datapad-local');
      expect(deployProblems(mode, local.env)).not.toEqual([]);
    }
    // Any mode not named as local builds production's config.
    for (const mode of [undefined, 'production', 'test', 'other']) {
      expect(worker(mode).env).not.toHaveProperty('DEV_ACCESS_EMAIL');
      expect(worker(mode).name).toBe('datapad');
    }
  });
});

describe('staging (#327)', () => {
  const production = worker('production');
  const staging = worker('staging');
  const deploy = WORKFLOWS['../.github/workflows/deploy.yml'] ?? '';

  it('is its own Worker, so its own Durable Object namespace', () => {
    expect(production.name).toBe('datapad');
    expect(staging.name).toBe('datapad-v2');
    for (const w of [production, staging]) {
      expect(w.env.DATAPAD).toMatchObject({
        worker: w.name,
        exportName: 'DatapadObject',
      });
      expect(w.exports).toEqual({
        DatapadObject: { type: 'durable-object', storage: 'sqlite' },
      });
    }
  });

  it('shares no bucket, KV namespace, rate limiter or Access app', () => {
    expect(production.env.BACKUPS.name).toBe('datapad-backups');
    expect(staging.env.BACKUPS.name).toBe('datapad-v2-backups');

    // No id lets the first deploy create the Worker's own namespace; an id
    // must not be production's.
    const id = staging.env.OAUTH_KV.id;
    if (id) expect(id).not.toBe(production.env.OAUTH_KV.id);

    expect(staging.env.REGISTER_LIMIT.namespace).not.toBe(
      production.env.REGISTER_LIMIT.namespace,
    );

    expect(staging.env.ACCESS_AUD).not.toEqual(production.env.ACCESS_AUD);
    expect(Object.keys(staging.env).sort()).toEqual(
      Object.keys(production.env).sort(),
    );
  });

  it('deploys staging from staging, and main to production', () => {
    expect(deploy).toMatch(/branches: \[main, staging\]/);
    expect(deploy).toMatch(/main\)\s+echo "environment=production"/);
    expect(deploy).toMatch(/staging\)\s+echo "environment=staging"/);
    expect(deploy).toContain("github.ref == 'refs/heads/staging'");
    expect(deploy).toContain("head_branch == 'staging'");
    expect(deploy).not.toMatch(/refs\/heads\/v2|head_branch == 'v2'/);
    expect(deploy).toContain(
      'DEPLOY_MODE: ${{ needs.gate.outputs.environment }}',
    );
    expect(deploy).toContain('run: bun run build --mode "$DEPLOY_MODE"');
    for (const file of ['ci.yml', 'codeql.yml']) {
      expect(WORKFLOWS[`../.github/workflows/${file}`]).toMatch(
        /push:\s+branches: \[main, staging\]/,
      );
    }
  });
});
