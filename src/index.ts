/**
 * GitHub → Gmail notification filter (Cloudflare Email Worker)
 *
 * Inbound routes (all on your Email Routing domain):
 *   github@  → filter pipeline: forward keepers to OWNER_EMAIL, silently drop noise
 *   mute@    → mute a PR (kill switch); forward the unwanted notification here
 *   unmute@  → lift a mute
 *
 * Keep rule: new PRs · PRs you authored/commented/reviewed · anything where you're @mentioned.
 * CI/Actions mail is resolved to its PR and treated the same way. A muted PR is always dropped.
 * Any error fails OPEN (forwards), so a real email is never lost.
 */
import PostalMime from 'postal-mime';
import { createMimeMessage } from 'mimetext';
import { EmailMessage } from 'cloudflare:email';
import { parseRef, parseCheckSuite, isMentioned, prLinkRef, type Ref, type CheckSuiteRef } from './refs';

export interface Env {
  PR_FLAGS: KVNamespace;
  GITHUB_TOKEN: string;
  /** Your GitHub login, e.g. "bartek-poly" (matches X-GitHub-Recipient). */
  GH_LOGIN: string;
  /** Verified forward destination AND the only address allowed to mute/unmute. */
  OWNER_EMAIL: string;
  /** Email-sending binding for mute/unmute confirmations (see wrangler.jsonc). */
  SEB: SendEmail;
}

export default {
  async email(message, env, _ctx): Promise<void> {
    const local = (message.to || '').toLowerCase().split('@')[0];
    try {
      if (local === 'mute' || local.startsWith('mute+')) return await handleMute(message, env, true);
      if (local === 'unmute' || local.startsWith('unmute+')) return await handleMute(message, env, false);
      return await handleNotification(message, env);
    } catch (err) {
      // Fail-open: never silently lose a real email.
      console.log(`[fail-open] ${(err as Error)?.stack ?? err}`);
      try {
        await message.forward(env.OWNER_EMAIL);
      } catch (e) {
        console.log(`[fail-open] forward failed: ${e}`);
      }
    }
  },
} satisfies ExportedHandler<Env>;

async function handleNotification(message: ForwardableEmailMessage, env: Env): Promise<void> {
  const messageId = message.headers.get('message-id');

  // CI / Actions mail carries a check-suite Message-ID (no pull/N). Resolve its PR,
  // then run it through the SAME pipeline as a normal follow-up.
  const cs = parseCheckSuite(messageId);
  if (cs) {
    const prNumber = await resolvePrFromCheckSuite(cs, env);
    if (prNumber == null) {
      console.log(`[forward] CI: no PR resolved for ${cs.owner}/${cs.repo} → fail-open`);
      await message.forward(env.OWNER_EMAIL);
      return;
    }
    console.log(`[ci] ${cs.owner}/${cs.repo} check-suite → PR #${prNumber}`);
    return await decideForPr({ owner: cs.owner, repo: cs.repo, number: prNumber, type: 'pull', isRoot: false }, message, env);
  }

  const ref = parseRef(messageId);
  if (!ref) {
    console.log('[forward] unparseable Message-ID → fail-open');
    await message.forward(env.OWNER_EMAIL);
    return;
  }
  return await decideForPr(ref, message, env);
}

/** Shared decision pipeline for a resolved PR/issue. */
async function decideForPr(ref: Ref, message: ForwardableEmailMessage, env: Env): Promise<void> {
  const key = `${ref.owner}/${ref.repo}#${ref.number}`;

  // 1. Mute kill switch — wins over everything below.
  if (await env.PR_FLAGS.get(`muted:${key}`)) {
    console.log(`[drop] muted ${key}`);
    return;
  }

  // 2. New PR (thread root) — forward, no API call.
  if (ref.isRoot && ref.type === 'pull') {
    console.log(`[forward] new-pr ${key}`);
    await message.forward(env.OWNER_EMAIL);
    return;
  }

  // 3. Cached relevance — forward, no API call.
  if (await env.PR_FLAGS.get(`relevant:${key}`)) {
    console.log(`[forward] cached-relevant ${key}`);
    await message.forward(env.OWNER_EMAIL);
    return;
  }

  // 4. Relevance check (authored / commented / reviewed / @mentioned).
  if (await isRelevant(ref, env)) {
    await env.PR_FLAGS.put(`relevant:${key}`, '1');
    console.log(`[forward] relevant ${key}`);
    await message.forward(env.OWNER_EMAIL);
    return;
  }

  // 5. Not aimed at you → drop (accept + discard; no SMTP bounce back to GitHub).
  console.log(`[drop] not-relevant ${key}`);
}

const CHECK_SUITE_QUERY = `
query($id:ID!){
  node(id:$id){
    ... on CheckSuite {
      commit { associatedPullRequests(first:10){ nodes { number repository { nameWithOwner } } } }
    }
  }
}`;

/** Resolve a check-suite to its PR number via GraphQL. Returns null on any miss → caller fails open. */
async function resolvePrFromCheckSuite(cs: CheckSuiteRef, env: Env): Promise<number | null> {
  let resp: Response;
  try {
    resp = await ghGraphQL(CHECK_SUITE_QUERY, { id: cs.checkSuiteId }, env);
  } catch (e) {
    console.log(`[ci] check-suite resolve threw: ${e}`);
    return null;
  }
  if (!resp.ok) {
    console.log(`[ci] check-suite resolve HTTP ${resp.status}`);
    return null;
  }
  const json = (await resp.json()) as any;
  const nodes = json?.data?.node?.commit?.associatedPullRequests?.nodes ?? [];
  const want = `${cs.owner}/${cs.repo}`.toLowerCase();
  const match = nodes.find((n: any) => n?.repository?.nameWithOwner?.toLowerCase() === want) ?? nodes[0];
  return typeof match?.number === 'number' ? match.number : null;
}

const RELEVANCE_QUERY = `
query($owner:String!,$repo:String!,$number:Int!){
  repository(owner:$owner,name:$repo){
    issueOrPullRequest(number:$number){
      __typename
      ... on PullRequest {
        author{login}
        bodyText
        comments(last:100){ totalCount nodes{ author{login} bodyText } }
        reviews(last:100){ totalCount nodes{ author{login} bodyText } }
      }
      ... on Issue {
        author{login}
        bodyText
        comments(last:100){ totalCount nodes{ author{login} bodyText } }
      }
    }
  }
}`;

async function isRelevant(ref: Ref, env: Env): Promise<boolean> {
  const login = env.GH_LOGIN.toLowerCase();
  const authored = (a: { login?: string } | null | undefined) => a?.login?.toLowerCase() === login;
  const mentioned = (t: string | null | undefined) => isMentioned(t, env.GH_LOGIN);

  let resp: Response;
  try {
    resp = await ghGraphQL(RELEVANCE_QUERY, { owner: ref.owner, repo: ref.repo, number: ref.number }, env);
  } catch (e) {
    console.log(`[fail-open] GitHub fetch threw → relevant: ${e}`);
    return true;
  }

  if (!resp.ok) {
    console.log(`[fail-open] GitHub API HTTP ${resp.status} → relevant`);
    return true;
  }

  const json = (await resp.json()) as any;
  const node = json?.data?.repository?.issueOrPullRequest;
  if (!node) {
    console.log(`[fail-open] empty API node (${JSON.stringify(json?.errors ?? 'no node')}) → relevant`);
    return true;
  }

  if (authored(node.author) || mentioned(node.bodyText)) return true;
  for (const c of node.comments?.nodes ?? []) if (authored(c.author) || mentioned(c.bodyText)) return true;
  for (const r of node.reviews?.nodes ?? []) if (authored(r.author) || mentioned(r.bodyText)) return true;

  // Pagination safety: only the last 100 were scanned — if there are more, don't risk a wrong drop.
  if ((node.comments?.totalCount ?? 0) > 100 || (node.reviews?.totalCount ?? 0) > 100) {
    console.log('[fail-open] >100 comments/reviews not fully scanned → relevant');
    return true;
  }

  return false;
}

function ghGraphQL(query: string, variables: Record<string, unknown>, env: Env): Promise<Response> {
  return fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'gh-email-filter',
    },
    body: JSON.stringify({ query, variables }),
  });
}

async function handleMute(message: ForwardableEmailMessage, env: Env, mute: boolean): Promise<void> {
  // Only honor mute/unmute from your own address.
  const from = (message.from || '').toLowerCase();
  if (from !== env.OWNER_EMAIL.toLowerCase()) {
    console.log(`[mute] ignoring command from unauthorized sender: ${from}`);
    return;
  }

  const raw = await new Response(message.raw).arrayBuffer();
  const parsed = await PostalMime.parse(raw);
  const link = prLinkRef(`${parsed.subject ?? ''}\n${parsed.text ?? ''}\n${parsed.html ?? ''}`);
  if (!link) {
    console.log('[mute] no GitHub PR/issue link found in forwarded email');
    await sendConfirmation(message, env, "⚠️ Couldn't find a GitHub PR/issue link in that email. Forward the original notification (keep its body).");
    return;
  }

  const key = `${link.owner}/${link.repo}#${link.number}`;
  if (mute) {
    await env.PR_FLAGS.put(`muted:${key}`, '1');
    console.log(`[mute] muted ${key}`);
    await sendConfirmation(message, env, `🔇 Muted ${link.owner}/${link.repo} #${link.number}. Forward this to unmute@ to undo.`);
  } else {
    await env.PR_FLAGS.delete(`muted:${key}`);
    console.log(`[mute] unmuted ${key}`);
    await sendConfirmation(message, env, `🔔 Unmuted ${link.owner}/${link.repo} #${link.number}.`);
  }
}

async function sendConfirmation(message: ForwardableEmailMessage, env: Env, body: string): Promise<void> {
  try {
    // Send (not reply) from the receiving domain → not subject to reply()'s
    // "sender domain must match received domain" subdomain restriction.
    const toDomain = (message.to || '').split('@')[1];
    if (!toDomain) {
      console.log('[mute] no recipient domain — skipping confirmation');
      return;
    }
    const sender = `gh-filter@${toDomain}`;
    const origId = message.headers.get('message-id');
    const msg = createMimeMessage();
    msg.setSender({ name: 'GH Filter', addr: sender });
    msg.setRecipient(env.OWNER_EMAIL);
    msg.setSubject(`Re: ${message.headers.get('subject') ?? 'mute'}`);
    if (origId) {
      msg.setHeader('In-Reply-To', origId);
      msg.setHeader('References', origId);
    }
    msg.addMessage({ contentType: 'text/plain', data: body });
    await env.SEB.send(new EmailMessage(sender, env.OWNER_EMAIL, msg.asRaw()));
  } catch (e) {
    // A failed confirmation must not undo the mute itself.
    console.log(`[mute] confirmation send failed (state still applied): ${e}`);
  }
}
