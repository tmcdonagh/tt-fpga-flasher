export type RepoRef = { owner: string; repo: string };

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

function checked(owner = '', repo = ''): RepoRef | { error: 'bad_link' } {
  const name = repo.replace(/\.git$/i, '');
  if (!OWNER.test(owner) || !REPO.test(name) || /^\.+$/.test(name)) return { error: 'bad_link' };
  return { owner, repo: name };
}

/** Turns whatever somebody pasted into a GitHub owner and repo. */
export function parseRepoRef(text: string): RepoRef | { error: 'bad_link' | 'wokwi_link' } {
  const input = text.trim();
  if (!input || input.length > 500) return { error: 'bad_link' };

  const ssh = /^git@github\.com:([^/]+)\/([^/]+?)\/?$/i.exec(input);
  if (ssh) return checked(ssh[1], ssh[2]);

  const short = /^([^/:\s]+)\/([^/\s]+)$/.exec(input);
  if (short && !short[1]!.includes('.')) return checked(short[1], short[2]);

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return { error: 'bad_link' };
  }
  const host = url.hostname.replace(/^www\./, '');
  if (host === 'wokwi.com') return { error: 'wokwi_link' };
  if (host !== 'github.com') return { error: 'bad_link' };
  const [, owner, repo] = url.pathname.split('/');
  return checked(owner, repo);
}
