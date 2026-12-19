import type { CommitStatus, DesignInfo, RepoStatus } from '../../shared/types.ts';
import { readBundle, type Bundle } from './bundle.ts';
import type { BundleCache, BundleKey, StoredDesign } from './cache.ts';
import { FlasherError, type GitHub } from './github.ts';
import { Turns } from './turns.ts';
import type { Wokwi, WokwiClock } from './wokwi.ts';
import { getCommitStatus, getRepoStatus, publicRepo, type CheckedCommit } from './status.ts';

const MAX_ZIP = 20 * 1024 * 1024;
const WOKWI_PAUSE_MS = 60_000;
const BAD_FILE_MS = 10 * 60_000;
const DOWNLOADS_AT_ONCE = 2;
const REUSE_MS = 15_000;
const MAX_REMEMBERED = 1000;

interface RealCommit { owner: string; repo: string; commit: CheckedCommit }

const tooBusy = (e: unknown) => e instanceof FlasherError && (e.code === 'slow_down' || e.code === 'github_busy');

/** Answers "may this repo be flashed?" and hands out files that may. */
export class Flasher {
  private readonly answers = new Map<string, { until: number; status: Promise<RepoStatus> }>();
  private readonly commits = new Map<string, { until: number; commit: Promise<RealCommit> }>();
  private readonly fetching = new Map<string, Promise<Bundle>>();
  private readonly downloads = new Turns(DOWNLOADS_AT_ONCE, 50);
  /** Artifacts that turned out to be unusable, so they aren't fetched over and over. */
  private readonly badFiles = new Map<number, { until: number; problem: FlasherError }>();
  /** Until when not to ask Wokwi, per project; '' is Wokwi as a whole. */
  private readonly wokwiPauses = new Map<string, number>();

  constructor(private readonly github: GitHub, private readonly cache: BundleCache, private readonly wokwi: Wokwi, private readonly now: () => number) {}

  status(owner: string, repo: string): Promise<RepoStatus> {
    const name = `${owner}/${repo}`.toLowerCase();
    const known = this.answers.get(name);
    if (known && known.until > this.now()) return known.status;
    // "Too busy" can be about one visitor, so nobody else should get that answer.
    const forget = () => this.answers.delete(name);
    const status = this.check(owner, repo, forget);
    remember(this.answers, name, { until: this.now() + REUSE_MS, status });
    return status;
  }

  /** The file for one commit. Applies the GDS rule itself instead of trusting whoever asks. */
  async bundle(owner: string, repo: string, sha: string): Promise<Bundle> {
    const stored = await this.cached({ owner, repo, sha });
    if (stored) return stored;
    const name = `${owner}/${repo}/${sha}`.toLowerCase();
    let known = this.commits.get(name);
    if (!known || known.until <= this.now()) {
      known = { until: this.now() + REUSE_MS, commit: this.realCommit(owner, repo, sha) };
      remember(this.commits, name, known);
    }
    try {
      const real = await known.commit;
      return await this.fetchBundle(real.owner, real.repo, real.commit);
    } catch (e) {
      if (tooBusy(e)) this.commits.delete(name);
      throw e;
    }
  }

  private async realCommit(owner: string, repo: string, sha: string): Promise<RealCommit> {
    const real = await publicRepo(this.github, owner, repo);
    return { owner: real.owner, repo: real.repo, commit: await getCommitStatus(this.github, real.owner, real.repo, sha) };
  }

  private async check(owner: string, repo: string, forget: () => void): Promise<RepoStatus> {
    let live;
    try {
      live = await getRepoStatus(this.github, owner, repo);
    } catch (e) {
      const unreachable = tooBusy(e) || (e instanceof FlasherError && e.code === 'github_down');
      if (tooBusy(e)) forget();
      const stored = unreachable && await this.newest(owner, repo);
      if (!stored) throw e;
      return { owner: stored.owner, repo: stored.repo, latest: stored.commit, olderReady: null, design: stored.info, saved: true };
    }

    const found = { owner: live.owner, repo: live.repo, saved: false };
    const { latest } = live;
    const ready = latest.ready ? latest : live.olderReady;
    if (ready) {
      try {
        const { info } = await this.fetchBundle(live.owner, live.repo, ready);
        return { ...found, latest: shown(latest), olderReady: latest.ready ? null : shown(ready), design: info };
      } catch (e) {
        // Trouble with an older commit's file must not hide how the newest one did.
        if (tooBusy(e)) forget();
        if (latest.ready || !(e instanceof FlasherError)) throw e;
      }
    }

    // GitHub deletes these files after 90 days; a copy we checked earlier is still good.
    if (latest.gds.state === 'passed' && latest.fpga.state === 'expired') {
      const copy = await this.cached({ owner: live.owner, repo: live.repo, sha: latest.sha });
      if (copy) {
        const commit = { ...shown(latest), ready: true, fpga: { ...latest.fpga, state: 'passed' as const } };
        return { ...found, latest: commit, olderReady: null, design: copy.info };
      }
    }
    const stored: StoredDesign | null = await this.newest(live.owner, live.repo);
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
      const stored = await this.cached(key);
      if (stored) return stored;
      const downloaded = await this.download(owner, repo, artifactId);
      const bundle = await this.addClock(downloaded);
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

  private async download(owner: string, repo: string, artifactId: number): Promise<Bundle> {
    const bad = this.badFiles.get(artifactId);
    if (bad && this.now() < bad.until) throw bad.problem;
    try {
      return await this.downloads.take(async () => readBundle(await this.github.artifactZip(owner, repo, artifactId, MAX_ZIP)));
    } catch (e) {
      if (e instanceof FlasherError && e.code === 'bad_bundle') remember(this.badFiles, artifactId, { until: this.now() + BAD_FILE_MS, problem: e });
      throw e;
    }
  }

  private async cached(key: BundleKey): Promise<Bundle | null> {
    const stored = await this.cache.get(key);
    return stored && this.retryClock(key, stored);
  }

  private async newest(owner: string, repo: string): Promise<StoredDesign | null> {
    const stored = await this.cache.newestOf(owner, repo);
    return stored && this.retryClock({ owner: stored.owner, repo: stored.repo, sha: stored.commit.sha }, stored);
  }

  private async addClock(bundle: Bundle): Promise<Bundle> {
    // A positive info.yaml value always wins; other languages have no diagram to ask about.
    if (bundle.info.clockHz > 0 || !bundle.wokwiId) return bundle;
    const clock = await this.askWokwi(bundle.wokwiId);
    return { ...bundle, info: { ...bundle.info, ...clock } };
  }

  /** Only an unreachable answer is retried. A real "no clock" answer stays cached. */
  private async retryClock<T extends { info: DesignInfo; wokwiId?: string }>(key: BundleKey, stored: T): Promise<T> {
    if (stored.info.clockFrom !== 'unreachable' || !stored.wokwiId) return stored;
    const clock = await this.askWokwi(stored.wokwiId);
    if (clock.clockFrom === 'unreachable') return stored;
    const info = { ...stored.info, ...clock };
    await this.cache.updateInfo(key, info);
    return { ...stored, info };
  }

  private async askWokwi(wokwiId: string): Promise<WokwiClock> {
    const paused = (what: string) => this.now() < (this.wokwiPauses.get(what) ?? 0);
    if (paused('') || paused(wokwiId)) return { clockHz: 0, clockFrom: 'unreachable' };
    const { clockHz, clockFrom, outage } = await this.wokwi.clock(wokwiId);
    // A silent Wokwi costs its full timeout, so one visitor a minute finds out for
    // everybody. Trouble with one project only pauses that project.
    if (clockFrom === 'unreachable') remember(this.wokwiPauses, outage ? '' : wokwiId, this.now() + WOKWI_PAUSE_MS);
    return { clockHz, clockFrom };
  }
}

/** Adds to a list that forgets its oldest entries. */
function remember<K, V>(list: Map<K, V>, key: K, value: V) {
  list.delete(key);
  list.set(key, value);
  if (list.size > MAX_REMEMBERED) list.delete(list.keys().next().value!);
}

/** Leaves out what is only for us. */
function shown({ artifactId: _, ...commit }: CheckedCommit): CommitStatus {
  return commit;
}
