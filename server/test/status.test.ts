import { beforeEach, describe, expect, test, vi } from 'vitest';
import { GitHub } from '../src/github.ts';
import { getCommitStatus, getRepoStatus } from '../src/status.ts';
import { FakeGitHub, pedalRepo, SHA_A, SHA_B, type FakeRepo, type FakeRun } from './fakeGitHub.ts';

const TOKEN = 'test-token-value';
let repo: FakeRepo;
let fake: FakeGitHub;
let gh: GitHub;
let gds: FakeRun;
let fpga: FakeRun;
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  repo = pedalRepo();
  fake = new FakeGitHub({ 'tmcdonagh/tt26d-guitar-pedal': repo });
  gh = new GitHub({ token: TOKEN, fetch: fake.fetch });
  gds = repo.workflows['gds.yaml']![0]!;
  fpga = repo.workflows['fpga.yaml']![0]!;
});
const check = () => getRepoStatus(gh, 'tmcdonagh', 'tt26d-guitar-pedal');
const latest = async () => (await check()).latest;

describe('GDS rule', () => {
  test('passes with gds, precheck and gl_test', async () => {
    const s = await latest();
    expect(s).toMatchObject({ sha: SHA_A, ready: true, gds: { state: 'passed', failedJobs: [] }, fpga: { state: 'passed' } });
  });
  test('passes a Wokwi repo without gl_test', async () => {
    gds.jobs = { gds: 'success', precheck: 'success', viewer: 'success' };
    expect((await latest()).gds.state).toBe('passed');
  });
  test('passes an IHP Wokwi repo without precheck', async () => {
    gds.jobs = { gds: 'success', viewer: 'success' };
    expect((await latest()).gds.state).toBe('passed');
  });
  test('fails when gl_test failed', async () => {
    gds.conclusion = 'failure';
    gds.jobs!.gl_test = 'failure';
    const s = await latest();
    expect(s.gds).toMatchObject({ state: 'failed', failedJobs: ['gl_test'] });
    expect(s.ready).toBe(false);
  });
  test('names only the job that broke, not the ones skipped after it', async () => {
    gds.conclusion = 'failure';
    gds.jobs = { gds: 'failure', precheck: 'skipped', gl_test: 'skipped', viewer: 'skipped' };
    expect((await latest()).gds).toMatchObject({ state: 'failed', failedJobs: ['gds'] });
  });
  test('a skipped check is not a pass', async () => {
    gds.jobs!.precheck = 'skipped';
    expect((await latest()).gds).toMatchObject({ state: 'failed', failedJobs: ['precheck'] });
  });
  test('a failed viewer does not matter, but there is no 3D link', async () => {
    gds.conclusion = 'failure';
    gds.jobs!.viewer = 'failure';
    expect((await latest()).gds).toMatchObject({ state: 'passed', viewerUrl: null });
  });
  test('a published viewer is linked', async () => {
    expect((await latest()).gds.viewerUrl).toBe('https://tmcdonagh.github.io/tt26d-guitar-pedal/');
  });
  test('a run without a gds job is not a pass', async () => {
    gds.jobs = { lint: 'success' };
    expect((await latest()).gds.state).toBe('failed');
  });
  test('running, never run and missing are told apart', async () => {
    gds.status = 'in_progress'; gds.conclusion = null;
    expect((await latest()).gds.state).toBe('running');
    repo.workflows['gds.yaml'] = [];
    expect((await latest()).gds.state).toBe('never_run');
    delete repo.workflows['gds.yaml'];
    expect((await latest()).gds.state).toBe('missing');
  });
  test('the newest run decides', async () => {
    repo.workflows['gds.yaml']!.unshift({ id: 9, sha: SHA_A, conclusion: 'failure', jobs: { gds: 'failure' } });
    expect((await latest()).gds.state).toBe('failed');
  });
  test('ignores pull request runs and runs from forks', async () => {
    repo.workflows['gds.yaml']!.unshift(
      { id: 9, sha: SHA_A, event: 'pull_request', conclusion: 'failure', jobs: { gds: 'failure' } },
      { id: 10, sha: SHA_A, headRepo: 'someone/else', conclusion: 'failure', jobs: { gds: 'failure' } });
    expect((await latest()).gds.state).toBe('passed');
  });
  test('accepts workflow files ending in .yml', async () => {
    repo.workflows = { 'gds.yml': [gds], 'fpga.yml': [fpga] };
    const s = await latest();
    expect(s.ready).toBe(true);
    expect(s.fpga.workflowUrl).toBe('https://github.com/tmcdonagh/tt26d-guitar-pedal/actions/workflows/fpga.yml');
  });
});

describe('FPGA rule', () => {
  test('a failed run that still uploaded a file is a failure', async () => {
    fpga.conclusion = 'failure';
    expect(await latest()).toMatchObject({ ready: false, fpga: { state: 'failed' } });
  });
  test('a file from another commit does not count', async () => {
    fpga.sha = SHA_B;
    expect(await latest()).toMatchObject({ ready: false, fpga: { state: 'never_run' } });
  });
  test('an expired file says so', async () => {
    fpga.artifacts![0]!.expired = true;
    expect(await latest()).toMatchObject({ ready: false, fpga: { state: 'expired' } });
  });
  test('an earlier good run still counts after a later failed one', async () => {
    repo.workflows['fpga.yaml']!.unshift({ id: 9, sha: SHA_A, conclusion: 'failure' });
    expect((await latest()).fpga.state).toBe('passed');
  });
  test('running, never run and missing link to the Action page', async () => {
    fpga.status = 'queued'; fpga.conclusion = null;
    expect((await latest()).fpga.state).toBe('running');
    repo.workflows['fpga.yaml'] = [];
    expect((await latest()).fpga).toMatchObject({ state: 'never_run', workflowUrl: 'https://github.com/tmcdonagh/tt26d-guitar-pedal/actions/workflows/fpga.yaml' });
    delete repo.workflows['fpga.yaml'];
    expect((await latest()).fpga.state).toBe('missing');
  });
  test('gives the artifact to download', async () => {
    expect((await getCommitStatus(gh, 'tmcdonagh', 'tt26d-guitar-pedal', SHA_A)).artifactId).toBe(77);
  });
});

describe('which commit', () => {
  test('offers an older ready commit', async () => {
    repo.head = SHA_B;
    const s = await check();
    expect(s.latest).toMatchObject({ sha: SHA_B, ready: false });
    expect(s.olderReady).toMatchObject({ sha: SHA_A, ready: true });
  });
  test('offers nothing older when the newest is ready', async () => {
    expect((await check()).olderReady).toBeNull();
  });
  test('a push during the check does not mix commits', async () => {
    fake.after = (p) => { if (p.endsWith('/commits/main')) repo.head = SHA_B; };
    const s = await check();
    expect(s.latest).toMatchObject({ sha: SHA_A, ready: true });
    for (const r of fake.requests.filter((r) => r.url.includes('head_sha'))) expect(r.url).toContain(SHA_A);
  });
  test('uses the current name of a renamed repo', async () => {
    fake.repos['old/name'] = repo;
    expect(await getRepoStatus(gh, 'old', 'name')).toMatchObject({ owner: 'tmcdonagh', repo: 'tt26d-guitar-pedal', latest: { ready: true } });
  });
});

describe('GitHub problems', () => {
  test('a missing or private repo is not found', async () => {
    await expect(getRepoStatus(gh, 'no', 'body')).rejects.toMatchObject({ code: 'not_found' });
    repo.private = true;
    await expect(check()).rejects.toMatchObject({ code: 'not_found' });
  });
  test('an empty repo says it is empty', async () => {
    fake.override = (url) => url.pathname.includes('/commits/') ? new Response('{}', { status: 409 }) : null;
    await expect(check()).rejects.toMatchObject({ code: 'not_found', message: expect.stringContaining('empty') });
  });
  test('a rate limit says when to come back', async () => {
    fake.override = () => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1798000000' } });
    await expect(check()).rejects.toMatchObject({ code: 'github_busy', retryAt: new Date(1798000000_000).toISOString() });
  });
  test('outages and refused tokens are GitHub being down', async () => {
    fake.override = () => { throw new TypeError('fetch failed'); };
    await expect(check()).rejects.toMatchObject({ code: 'github_down' });
    for (const status of [401, 500, 502]) {
      fake.override = () => new Response('<html>', { status });
      await expect(check()).rejects.toMatchObject({ code: 'github_down' });
    }
  });
  test('reuses unchanged replies', async () => {
    const first = await check();
    const n = fake.requests.length;
    expect(await check()).toEqual(first);
    expect(fake.requests.slice(n).every((r) => r.headers.has('if-none-match'))).toBe(true);
  });
});

describe('downloading', () => {
  test('does not send the token to the download host', async () => {
    fake.zips.set(77, new Uint8Array([1, 2, 3]));
    expect(await gh.artifactZip('tmcdonagh', 'tt26d-guitar-pedal', 77, 100)).toEqual(new Uint8Array([1, 2, 3]));
    const [api, blob] = fake.requests;
    expect(api!.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(blob!.headers.has('authorization')).toBe(false);
  });
  test('stops an oversized download', async () => {
    let sent = 0;
    fake.override = (url) => url.hostname !== 'blob.example' ? null : new Response(new ReadableStream({
      pull(c) { sent += 1000; c.enqueue(new Uint8Array(1000)); if (sent > 1e6) c.close(); } }));
    await expect(gh.artifactZip('tmcdonagh', 'tt26d-guitar-pedal', 77, 5000)).rejects.toMatchObject({ code: 'bad_bundle' });
    expect(sent).toBeLessThan(20_000);
  });
});
