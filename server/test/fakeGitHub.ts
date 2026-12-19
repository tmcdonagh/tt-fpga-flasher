/** A small GitHub with the same reply shapes the real API gave on 2026-12-19. */
export interface FakeRun {
  id: number; sha: string; status?: string; conclusion?: string | null; event?: string;
  jobs?: Record<string, string>; artifacts?: { id: number; name: string; expired?: boolean }[]; headRepo?: string;
}
export interface FakeRepo {
  fullName: string; branch: string; head: string; private?: boolean;
  workflows: Record<string, FakeRun[]>;
}

export class FakeGitHub {
  requests: { url: string; headers: Headers }[] = [];
  zips = new Map<number, Uint8Array>();
  /** Runs after each reply, so a test can change the world mid-check. */
  after: (path: string) => void = () => {};
  override: ((url: URL) => Response | null | Promise<Response | null>) | null = null;
  constructor(public repos: Record<string, FakeRepo>) {}

  paths() { return this.requests.map((r) => new URL(r.url).pathname); }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    this.requests.push({ url: String(url), headers });
    const res = (await this.override?.(url)) ?? this.answer(url);
    this.after(url.pathname);
    if (res.status !== 200 || url.hostname !== 'api.github.com') return res;
    const body = await res.text();
    const etag = `"${hash(body)}"`;
    if (headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
    return new Response(body, { headers: { etag } });
  };

  private answer(url: URL): Response {
    if (url.hostname === 'blob.example') {
      const zip = this.zips.get(Number(url.pathname.slice(1)));
      return zip ? new Response(zip.slice().buffer) : new Response('', { status: 404 });
    }
    const notFound = Response.json({ message: 'Not Found' }, { status: 404 });
    const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname);
    const repo = m && this.repos[m[1]!.toLowerCase()];
    if (!repo) return notFound;
    const rest = m![2] ?? '';
    if (rest === '') return Response.json({ full_name: repo.fullName, default_branch: repo.branch, private: !!repo.private });
    if (rest === `/commits/${repo.branch}`) return new Response(repo.head);
    let p = /^\/actions\/workflows\/([^/]+)\/runs$/.exec(rest);
    if (p) {
      const runs = repo.workflows[p[1]!];
      if (!runs) return notFound;
      const sha = url.searchParams.get('head_sha');
      const status = url.searchParams.get('status');
      return Response.json({ workflow_runs: runs
        .filter((r) => (!sha || r.sha === sha) && (!status || [r.status ?? 'completed', r.conclusion === undefined ? 'success' : r.conclusion].includes(status)))
        .map((r) => ({ id: r.id, head_sha: r.sha, event: r.event ?? 'push', status: r.status ?? 'completed',
          conclusion: r.conclusion === undefined ? 'success' : r.conclusion,
          html_url: `https://github.com/${repo.fullName}/actions/runs/${r.id}`,
          head_repository: { full_name: r.headRepo ?? repo.fullName } })) });
    }
    const all = Object.values(repo.workflows).flat();
    p = /^\/actions\/runs\/(\d+)\/(jobs|artifacts)$/.exec(rest);
    if (p) {
      const run = all.find((r) => r.id === Number(p![1]))!;
      if (p[2] === 'jobs')
        return Response.json({ jobs: Object.entries(run.jobs ?? {}).map(([name, c]) => ({ name, status: c === 'running' ? 'in_progress' : 'completed', conclusion: c === 'running' ? null : c })) });
      return Response.json({ artifacts: (run.artifacts ?? []).map((a) => ({ ...a, expired: !!a.expired })) });
    }
    p = /^\/actions\/artifacts\/(\d+)\/zip$/.exec(rest);
    if (p) return new Response(null, { status: 302, headers: { location: `https://blob.example/${p[1]}` } });
    return notFound;
  }
}

function hash(s: string) {
  let h = 0;
  for (const ch of s) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return h.toString(16);
}

export const SHA_A = 'a'.repeat(40);
export const SHA_B = 'b'.repeat(40);
export const PEDAL_JOBS = { gds: 'success', precheck: 'success', gl_test: 'success', viewer: 'success' };

/** The pedal repo as it stood after its FPGA Action ran. Each call is a fresh copy. */
export function pedalRepo(): FakeRepo {
  return {
    fullName: 'tmcdonagh/tt26d-guitar-pedal', branch: 'main', head: SHA_A,
    workflows: {
      'gds.yaml': [{ id: 1, sha: SHA_A, jobs: { ...PEDAL_JOBS } }],
      'fpga.yaml': [{ id: 2, sha: SHA_A, event: 'workflow_dispatch', artifacts: [{ id: 77, name: 'fpga_bitstream' }] }],
    },
  };
}
