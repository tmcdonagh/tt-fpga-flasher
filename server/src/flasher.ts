import type { CommitStatus, RepoStatus } from '../../shared/types.ts';
import { readBundle, type Bundle } from './bundle.ts';
import type { BundleCache, StoredDesign } from './cache.ts';
import { FlasherError, type GitHub } from './github.ts';
import { getCommitStatus, getRepoStatus, publicRepo, type CheckedCommit } from './status.ts';

const MAX_ZIP = 20 * 1024 * 1024;
const DOWNLOADS_AT_ONCE = 2;
const REUSE_MS = 15_000;
const MAX_REMEMBERED = 1000;

/** Answers "may this repo be flashed?" and hands out files that may. */
export class Flasher {
  private readonly answers = new Map<string, { until: number; status: Promise<RepoStatus> }>();
  private readonly fetching = new Map<string, Promise<Bundle>>();
  private downloading = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly github: GitHub, private readonly cache: BundleCache, private readonly now: () => number) {}

  status(owner: string, repo: string): Promise<RepoStatus> {
    const name = `${owner}/${repo}`.toLowerCase();
    const known = this.answers.get(name);
    if (known && known.until > this.now()) return known.status;
    const status = this.check(owner, repo);
    this.answers.delete(name);
    this.answers.set(name, { until: this.now() + REUSE_MS, status });
    const oldest = this.answers.keys().next().value;
    if (this.answers.size > MAX_REMEMBERED && oldest) this.answers.delete(oldest);
    return status;
  }

  /** The file for one commit. Applies the GDS rule itself instead of trusting whoever asks. */
  async bundle(owner: string, repo: string, sha: string): Promise<Bundle> {
    const stored = await this.cache.get({ owner, repo, sha });
    if (stored) return stored;
    const real = await publicRepo(this.github, owner, repo);
    const commit = await getCommitStatus(this.github, real.owner, real.repo, sha);
    return this.fetchBundle(real.owner, real.repo, commit);
  }

  private async check(owner: string, repo: string): Promise<RepoStatus> {
    let live;
    try {
      live = await getRepoStatus(this.github, owner, repo);
    } catch (e) {
      const unreachable = e instanceof FlasherError && (e.code === 'github_down' || e.code === 'github_busy');
      const stored = unreachable && await this.cache.newestOf(owner, repo);
      if (!stored) throw e;
      return { owner: stored.owner, repo: stored.repo, latest: stored.commit, olderReady: null, design: stored.info, saved: true };
    }

    const found = { owner: live.owner, repo: live.repo, saved: false };
    const { latest } = live;
    const ready = latest.ready ? latest : live.olderReady;
    if (ready) {
      const { info } = await this.fetchBundle(live.owner, live.repo, ready);
      return { ...found, latest: shown(latest), olderReady: latest.ready ? null : shown(ready), design: info };
    }

    // GitHub deletes these files after 90 days; a copy we checked earlier is still good.
    if (latest.gds.state === 'passed' && latest.fpga.state === 'expired') {
      const copy = await this.cache.get({ owner: live.owner, repo: live.repo, sha: latest.sha });
      if (copy) {
        const commit = { ...shown(latest), ready: true, fpga: { ...latest.fpga, state: 'passed' as const } };
        return { ...found, latest: commit, olderReady: null, design: copy.info };
      }
    }
    const stored: StoredDesign | null = await this.cache.newestOf(live.owner, live.repo);
    const older = stored && stored.commit.sha !== latest.sha ? stored : null;
    return { ...found, latest: shown(latest), olderReady: older?.commit ?? null, design: older?.info ?? null };
  }

  /** Downloads, checks and stores a ready commit's file; people asking together share one download. */
  private async fetchBundle(owner: string, repo: string, commit: CheckedCommit): Promise<Bundle> {
    if (!commit.ready || commit.artifactId === null) {
      throw new FlasherError('not_ready', "This commit can't be loaded: it needs a passing GDS and a finished FPGA file.");
    }
    const key = { owner, repo, sha: commit.sha };
    const artifactId = commit.artifactId;
    const name = `${owner}/${repo}/${commit.sha}`.toLowerCase();
    const already = this.fetching.get(name);
    if (already) return already;
    const work = (async () => {
      const stored = await this.cache.get(key);
      if (stored) return stored;
      const bundle = await this.inTurn(async () => readBundle(await this.github.artifactZip(owner, repo, artifactId, MAX_ZIP)));
      await this.cache.put(key, bundle, shown(commit));
      return bundle;
    })();
    this.fetching.set(name, work);
    try {
      return await work;
    } finally {
      this.fetching.delete(name);
    }
  }

  private async inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (this.downloading >= DOWNLOADS_AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    else this.downloading++;
    try {
      return await work();
    } finally {
      // Hand the slot straight to the next in line, or give it up.
      const next = this.waiting.shift();
      if (next) next();
      else this.downloading--;
    }
  }
}

/** Leaves out what is only for us. */
function shown({ artifactId: _, ...commit }: CheckedCommit): CommitStatus {
  return commit;
}
