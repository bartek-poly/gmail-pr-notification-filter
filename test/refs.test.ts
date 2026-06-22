import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRef, parseCheckSuite, isMentioned, prLinkRef } from '../src/refs.ts';

// Message-IDs follow the real GitHub notification format.
test('parseRef: new PR root', () => {
  assert.deepEqual(parseRef('<octocat/hello-world/pull/11064@github.com>'), {
    owner: 'octocat',
    repo: 'hello-world',
    number: 11064,
    type: 'pull',
    isRoot: true,
  });
});

test('parseRef: issue comment is a follow-up (not root)', () => {
  const r = parseRef('<octocat/hello-world/pull/11064/c4766578979@github.com>');
  assert.equal(r?.isRoot, false);
  assert.equal(r?.number, 11064);
  assert.equal(r?.type, 'pull');
});

test('parseRef: review comment is a follow-up (not root)', () => {
  const r = parseRef('<octocat/hello-world/pull/11064/review/4542895737@github.com>');
  assert.equal(r?.isRoot, false);
  assert.equal(r?.owner, 'octocat');
});

test('parseRef: issue root', () => {
  const r = parseRef('<acme/widgets/issues/42@github.com>');
  assert.equal(r?.type, 'issues');
  assert.equal(r?.isRoot, true);
});

test('parseRef: non-GitHub / junk → null', () => {
  assert.equal(parseRef('<CABc123@mail.gmail.com>'), null);
  assert.equal(parseRef('not a message id'), null);
  assert.equal(parseRef(null), null);
  assert.equal(parseRef(undefined), null);
});

test('parseRef: CI check-suite Message-ID is not a PR (resolved separately)', () => {
  assert.equal(parseRef('<octocat/hello-world/check-suites/CS_kwDOAbCdEf123456/1782130610@github.com>'), null);
});

test('parseCheckSuite: extracts owner/repo/check-suite id', () => {
  assert.deepEqual(
    parseCheckSuite('<octocat/hello-world/check-suites/CS_kwDOAbCdEf123456/1782130610@github.com>'),
    { owner: 'octocat', repo: 'hello-world', checkSuiteId: 'CS_kwDOAbCdEf123456' },
  );
});

test('parseCheckSuite: a normal PR Message-ID is not a check-suite', () => {
  assert.equal(parseCheckSuite('<octocat/hello-world/pull/11064/c4766578979@github.com>'), null);
  assert.equal(parseCheckSuite(null), null);
});

test('isMentioned: plain mention', () => {
  assert.equal(isMentioned('hey @octocat can you take a look?', 'octocat'), true);
});

test('isMentioned: case-insensitive', () => {
  assert.equal(isMentioned('cc @OctoCat', 'octocat'), true);
});

test('isMentioned: trailing punctuation still matches', () => {
  assert.equal(isMentioned('thanks @octocat!', 'octocat'), true);
  assert.equal(isMentioned('(@octocat)', 'octocat'), true);
});

test('isMentioned: NOT a substring of a longer handle', () => {
  assert.equal(isMentioned('ping @octocat-bot please', 'octocat'), false);
  assert.equal(isMentioned('@octocat2', 'octocat'), false);
});

test('isMentioned: absent', () => {
  assert.equal(isMentioned('no mentions in this body', 'octocat'), false);
  assert.equal(isMentioned('', 'octocat'), false);
  assert.equal(isMentioned(null, 'octocat'), false);
});

test('prLinkRef: extracts owner/repo/number from a PR URL', () => {
  assert.deepEqual(
    prLinkRef('… view it on GitHub: https://github.com/octocat/hello-world/pull/11064#issuecomment-4766578979'),
    { owner: 'octocat', repo: 'hello-world', number: '11064' },
  );
});

test('prLinkRef: handles issues links', () => {
  assert.deepEqual(prLinkRef('https://github.com/acme/widgets/issues/7'), {
    owner: 'acme',
    repo: 'widgets',
    number: '7',
  });
});

test('prLinkRef: no link → null', () => {
  assert.equal(prLinkRef('nothing github-ish here'), null);
});
