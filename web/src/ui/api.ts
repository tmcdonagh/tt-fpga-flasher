import type { ApiError, RepoStatus, WokwiDesign } from '../../../shared/types.ts';

export class ApiProblem extends Error {
  constructor(readonly code: ApiError['code'], message: string) { super(message); }
}

export interface Api {
  repo(link: string): Promise<RepoStatus>;
  examples(): Promise<string[]>;
  bitstream(owner: string, repo: string, sha: string): Promise<{ bin: Uint8Array; sha256: string }>;
  wokwi(link: string): Promise<WokwiDesign>;
}

async function ask(path: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path);
  } catch {
    throw new ApiProblem('github_down', "This page can't reach its server. Check your internet connection.");
  }
  if (res.ok) return res;
  const problem = await res.json().catch(() => null) as ApiError | null;
  const when = problem?.retryAt ? ` Try again after ${new Date(problem.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : '';
  throw new ApiProblem(problem?.code ?? 'github_down', (problem?.message ?? 'Something went wrong on our side. Try again in a minute.') + when);
}

export const serverApi: Api = {
  repo: async (link) => (await ask(`/api/repo?link=${encodeURIComponent(link)}`)).json(),
  wokwi: async (link) => (await ask(`/api/wokwi?link=${encodeURIComponent(link)}`)).json(),
  examples: async () => (await ask('/api/examples')).json(),
  async bitstream(owner, repo, sha) {
    const res = await ask(`/api/repos/${owner}/${repo}/${sha}/bitstream`);
    return { bin: new Uint8Array(await res.arrayBuffer()), sha256: res.headers.get('x-content-sha256') ?? '' };
  },
};
