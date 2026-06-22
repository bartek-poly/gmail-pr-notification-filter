/** Pure helpers for parsing GitHub notification identifiers. No I/O — unit-tested. */

export interface Ref {
  owner: string;
  repo: string;
  number: number;
  type: 'pull' | 'issues';
  isRoot: boolean;
}

// <Owner/Repo/pull/123@github.com>            → thread root (PR opened)
// <Owner/Repo/pull/123/c456@github.com>       → issue comment
// <Owner/Repo/pull/123/review/789@github.com> → review / review comment
const MSG_ID_RE = /^<?([^/\s]+)\/([^/\s]+)\/(pull|issues)\/(\d+)(\/[^@>]*)?@github\.com>?$/i;

export function parseRef(messageId: string | null | undefined): Ref | null {
  if (!messageId) return null;
  const m = messageId.trim().match(MSG_ID_RE);
  if (!m) return null;
  return {
    owner: m[1],
    repo: m[2],
    type: m[3].toLowerCase() as 'pull' | 'issues',
    number: Number(m[4]),
    isRoot: !m[5],
  };
}

export interface CheckSuiteRef {
  owner: string;
  repo: string;
  checkSuiteId: string;
}

// <Owner/Repo/check-suites/CS_kwDO…/1782130610@github.com>  → CI / Actions notification
const CHECK_SUITE_RE = /^<?([^/\s]+)\/([^/\s]+)\/check-suites\/([^/\s]+)\/\d+@github\.com>?$/i;

export function parseCheckSuite(messageId: string | null | undefined): CheckSuiteRef | null {
  if (!messageId) return null;
  const m = messageId.trim().match(CHECK_SUITE_RE);
  return m ? { owner: m[1], repo: m[2], checkSuiteId: m[3] } : null;
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True if `text` @-mentions `login` as a whole GitHub handle (handles use [A-Za-z0-9-]). */
export function isMentioned(text: string | null | undefined, login: string): boolean {
  if (!text) return false;
  return new RegExp(`(?<![A-Za-z0-9-])@${escapeRegExp(login)}(?![A-Za-z0-9-])`, 'i').test(text);
}

/** Extract owner/repo/number from a github.com/.../pull|issues/N link (used by mute). */
export function prLinkRef(text: string): { owner: string; repo: string; number: string } | null {
  const m = text.match(/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:pull|issues)\/(\d+)/i);
  return m ? { owner: m[1], repo: m[2], number: m[3] } : null;
}
