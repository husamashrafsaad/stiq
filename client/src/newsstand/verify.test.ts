import {finalizeEvent, generateSecretKey, type Event} from 'nostr-tools/pure';
import {NEWSSTAND_ISSUE_KIND, parseAndVerifyIssue, verifyBundleBytes} from './verify';
import {sha256Hex} from '../util/hash';

function validManifest(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    label: 'Issue #1',
    title: 'Hello',
    dek: 'a dek',
    about: ['about one'],
    tag: '◷ 3 min',
    cover: {template: 'plain-letter', params: {org: 'X', title: 'Hello', spine: '#112233'}},
    transport: 'onion',
    bundle: {size: 123, sha256: 'b'.repeat(64), entry: 'index.html'},
    ...over,
  });
}

function signManifest(content: string, kind = NEWSSTAND_ISSUE_KIND): Event {
  const sk = generateSecretKey();
  return finalizeEvent({kind, created_at: 1_700_000_000, tags: [], content}, sk);
}

describe('verifyBundleBytes', () => {
  it('accepts matching sha256, rejects tampered', () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const h = sha256Hex(bytes);
    expect(verifyBundleBytes(bytes, h)).toBe(true);
    expect(verifyBundleBytes(bytes, h.toUpperCase())).toBe(true); // case-insensitive
    expect(verifyBundleBytes(new Uint8Array([1, 2, 3, 5]), h)).toBe(false);
  });
});

describe('parseAndVerifyIssue', () => {
  it('parses a valid signed manifest', () => {
    const issue = parseAndVerifyIssue(signManifest(validManifest()));
    expect(issue).not.toBeNull();
    expect(issue!.title).toBe('Hello');
    expect(issue!.cover.template).toBe('plain-letter');
    expect(issue!.cover.params.spine).toBe('#112233');
    expect(issue!.bundle.entry).toBe('index.html');
    expect(issue!.tag).toBe('◷ 3 min');
  });

  it('rejects a tampered manifest (signature invalid)', () => {
    const ev = signManifest(validManifest());
    // Rebuild as a plain object (as it would arrive off the wire) so nostr-tools' cached
    // verifiedSymbol isn't carried over by a spread — then change content, keeping the old id/sig.
    const tampered: Event = {
      id: ev.id,
      pubkey: ev.pubkey,
      created_at: ev.created_at,
      kind: ev.kind,
      tags: ev.tags,
      content: validManifest({title: 'Evil'}),
      sig: ev.sig,
    };
    expect(parseAndVerifyIssue(tampered)).toBeNull();
  });

  it('rejects the wrong kind', () => {
    expect(parseAndVerifyIssue(signManifest(validManifest(), 1))).toBeNull();
  });

  it('rejects an unknown cover template', () => {
    expect(parseAndVerifyIssue(signManifest(validManifest({cover: {template: 'evil', params: {}}})))).toBeNull();
  });

  it('rejects a missing bundle (bundle-only invariant)', () => {
    const m = JSON.parse(validManifest()) as Record<string, unknown>;
    delete m.bundle;
    expect(parseAndVerifyIssue(signManifest(JSON.stringify(m)))).toBeNull();
  });

  it('rejects a bad bundle sha256', () => {
    expect(
      parseAndVerifyIssue(signManifest(validManifest({bundle: {size: 1, sha256: 'nothex', entry: 'i.html'}}))),
    ).toBeNull();
  });

  it('rejects an invalid transport', () => {
    expect(parseAndVerifyIssue(signManifest(validManifest({transport: 'carrier-pigeon'})))).toBeNull();
  });

  it('drops a non-hex spine colour rather than accepting markup', () => {
    const issue = parseAndVerifyIssue(
      signManifest(validManifest({cover: {template: 'tape', params: {spine: '"><script>', strip: 'ok'}}})),
    );
    expect(issue).not.toBeNull();
    expect(issue!.cover.params.spine).toBeUndefined();
    expect(issue!.cover.params.strip).toBe('ok');
  });
});
