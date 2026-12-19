import type { CommitStatus, FpgaStatus, GdsStatus, RepoStatus } from '../../shared/types.ts';
import { FlasherError, type GitHub } from './github.ts';

interface Run {
  id: number;
  head_sha: string;
  event: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  head_repository: { full_name: string } | null;
}
interface Job { name: string; conclusion: string | null }
interface Artifact { id: number; name: string; expired: boolean }

/** Publishes a web page about the chip; says nothing about whether the chip is sound. */
const VIEWER_JOB = 'viewer';
const ARTIFACT = 'fpga_bitstream';

/** Runs of a workflow, newest first, or null if the repo doesn't have that workflow. */
async function workflowRuns(gh: GitHub, owner: string, repo: string, name: 'gds' | 'fpga', query: string) {
  for (const file of [`${name}.yaml`, `${name}.yml`]) {
    try {
      const { workflow_runs } = await gh.json<{ workflow_runs: Run[] }>(
        `/repos/${owner}/${repo}/actions/workflows/${file}/runs?${query}`,
        (reply) => ({ workflow_runs: reply.workflow_runs.map(({ id, head_sha, event, status, conclusion, html_url, head_repository }) =>
          ({ id, head_sha, event, status, conclusion, html_url, head_repository: head_repository && { full_name: head_repository.full_name } })) }));
      const runs = workflow_runs.filter((r) =>
        (r.event === 'push' || r.event === 'workflow_dispatch') &&
        r.head_repository?.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase());
      return { file, runs };
    } catch (e) {
      if (!(e instanceof FlasherError && e.code === 'not_found')) throw e;
    }
  }
  return null;
}

async function gdsStatus(gh: GitHub, owner: string, repo: string, sha: string): Promise<GdsStatus> {
  const none = { failedJobs: [], runUrl: null, viewerUrl: null };
  const found = await workflowRuns(gh, owner, repo, 'gds', `head_sha=${sha}&per_page=20`);
  if (!found) return { state: 'missing', ...none };
  const run = found.runs[0];
  if (!run) return { state: 'never_run', ...none };
  if (run.status !== 'completed') return { ...none, state: 'running', runUrl: run.html_url };

  const { jobs } = await gh.json<{ jobs: Job[] }>(`/repos/${owner}/${repo}/actions/runs/${run.id}/jobs?per_page=100`,
    (reply) => ({ jobs: reply.jobs.map(({ name, conclusion }) => ({ name, conclusion })) }));
  const checks = jobs.filter((j) => j.name !== VIEWER_JOB);
  const notPassed = checks.filter((j) => j.conclusion !== 'success');
  // Jobs after a broken one are skipped; naming those too would hide the real cause.
  const broken = notPassed.filter((j) => j.conclusion !== 'skipped');
  const failedJobs = (broken.length ? broken : notPassed).map((j) => j.name);
  if (!checks.some((j) => j.name === 'gds')) failedJobs.unshift('gds');
  const viewer = jobs.find((j) => j.name === VIEWER_JOB)?.conclusion === 'success';
  return {
    state: failedJobs.length ? 'failed' : 'passed',
    failedJobs,
    runUrl: run.html_url,
    viewerUrl: viewer ? `https://${owner.toLowerCase()}.github.io/${repo}/` : null,
  };
}

async function fpgaStatus(gh: GitHub, owner: string, repo: string, sha: string): Promise<{ status: FpgaStatus; artifactId: number | null }> {
  const page = (file: string) => `https://github.com/${owner}/${repo}/actions/workflows/${file}`;
  const found = await workflowRuns(gh, owner, repo, 'fpga', `head_sha=${sha}&per_page=20`);
  if (!found) return { status: { state: 'missing', runUrl: null, workflowUrl: page('fpga.yaml') }, artifactId: null };

  const result = (state: FpgaStatus['state'], run?: Run, artifactId: number | null = null) =>
    ({ status: { state, runUrl: run?.html_url ?? null, workflowUrl: page(found.file) }, artifactId });

  const good = found.runs.filter((r) => r.status === 'completed' && r.conclusion === 'success');
  for (const run of good.slice(0, 3)) {
    const { artifacts } = await gh.json<{ artifacts: Artifact[] }>(`/repos/${owner}/${repo}/actions/runs/${run.id}/artifacts?per_page=100`,
      (reply) => ({ artifacts: reply.artifacts.map(({ id, name, expired }) => ({ id, name, expired })) }));
    const file = artifacts.find((a) => a.name === ARTIFACT && !a.expired);
    if (file) return result('passed', run, file.id);
  }
  const running = found.runs.find((r) => r.status !== 'completed');
  if (running) return result('running', running);
  if (good[0]) return result('expired', good[0]);
  return found.runs[0] ? result('failed', found.runs[0]) : result('never_run');
}

export type CheckedCommit = CommitStatus & { artifactId: number | null };

/** Whether this exact commit may be flashed. */
export async function getCommitStatus(gh: GitHub, owner: string, repo: string, sha: string): Promise<CheckedCommit> {
  const [gds, fpga] = await Promise.all([gdsStatus(gh, owner, repo, sha), fpgaStatus(gh, owner, repo, sha)]);
  return { sha, gds, fpga: fpga.status, artifactId: fpga.artifactId, ready: gds.state === 'passed' && fpga.status.state === 'passed' };
}

async function findOlderReady(gh: GitHub, owner: string, repo: string, branch: string, skip: string) {
  const query = `branch=${encodeURIComponent(branch)}`;
  const [gds, fpga] = await Promise.all([
    // Not only successes: a failed viewer job makes GitHub call the whole run a failure.
    workflowRuns(gh, owner, repo, 'gds', `${query}&status=completed&per_page=20`),
    workflowRuns(gh, owner, repo, 'fpga', `${query}&status=success&per_page=50`),
  ]);
  const built = new Set(fpga?.runs.map((r) => r.head_sha));
  const shas = new Set(gds?.runs.map((r) => r.head_sha).filter((sha) => sha !== skip && built.has(sha)));
  for (const sha of [...shas].slice(0, 10)) {
    // The GDS answer alone rules most of them out.
    if ((await gdsStatus(gh, owner, repo, sha)).state !== 'passed') continue;
    const status = await getCommitStatus(gh, owner, repo, sha);
    if (status.ready) return status;
  }
  return null;
}

export interface CheckedRepo extends Omit<RepoStatus, 'design' | 'saved' | 'latest' | 'olderReady'> {
  latest: CheckedCommit;
  olderReady: CheckedCommit | null;
}

/** Refuses private repos, even if our login happens to be able to see them. */
export async function publicRepo(gh: GitHub, owner: string, repo: string) {
  const about = await gh.json<{ full_name: string; default_branch: string; private: boolean }>(`/repos/${owner}/${repo}`,
    (reply) => ({ full_name: reply.full_name, default_branch: reply.default_branch, private: reply.private }));
  if (about.private) throw new FlasherError('not_found', "GitHub can't find that repo. Check the link, and that the repo is public.");
  // GitHub follows renames, so use the name it answers with.
  const [realOwner, realRepo] = about.full_name.split('/') as [string, string];
  return { owner: realOwner, repo: realRepo, branch: about.default_branch };
}

export async function getRepoStatus(gh: GitHub, askedOwner: string, askedRepo: string): Promise<CheckedRepo> {
  const { owner, repo, branch } = await publicRepo(gh, askedOwner, askedRepo);
  // Everything after this asks about one commit, even if somebody pushes meanwhile.
  const sha = await gh.newestCommit(owner, repo, branch);
  const latest = await getCommitStatus(gh, owner, repo, sha);
  const olderReady = latest.ready ? null : await findOlderReady(gh, owner, repo, branch, sha);
  return { owner, repo, latest, olderReady };
}
