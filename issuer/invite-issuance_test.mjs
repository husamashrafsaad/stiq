// Reliability/security tests for one-shot invite issuance.
// Run: node invite-issuance_test.mjs
import {issueInviteCredential} from './invite-issuance.mjs';

let failures = 0;
function check(label, condition) {
  console.log((condition ? '  ok   ' : '  FAIL ') + label);
  if (!condition) failures += 1;
}
async function rejects(label, fn, pattern) {
  try {
    await fn();
    check(label, false);
  } catch (e) {
    check(label, pattern.test(e?.message || String(e)));
    return e;
  }
}
function memoryStore(initial) {
  let value = structuredClone(initial);
  return {
    load: () => structuredClone(value),
    save: next => {
      value = structuredClone(next);
    },
    read: () => structuredClone(value),
  };
}

// The exact blinded request is idempotent and returns the persisted signature without signing twice.
{
  const store = memoryStore({'STIQ-AAAA-BBBB': {createdAt: 'before'}});
  let signs = 0;
  const opts = {
    inviteCode: 'STIQ-AAAA-BBBB',
    blindedBytes: Buffer.from('first blinded request'),
    loadInvites: store.load,
    saveInvites: store.save,
    signBlinded: async () => {
      signs += 1;
      return Buffer.from('signature one');
    },
    now: () => 'now',
  };
  const first = await issueInviteCredential(opts);
  const retry = await issueInviteCredential(opts);
  const saved = store.read()['STIQ-AAAA-BBBB'];
  check('first issuance returns the blind signature', Buffer.from(first).toString() === 'signature one');
  check('same blinded request replays the same signature', Buffer.from(retry).equals(Buffer.from(first)));
  check('same blinded request is signed only once', signs === 1);
  check('invite records the exact request hash and signature', saved.used && saved.credentialRequestHash && saved.blindSignature);
  await rejects(
    'same invite cannot mint a different blinded credential',
    () => issueInviteCredential({...opts, blindedBytes: Buffer.from('different request')}),
    /already used/i,
  );
}

// A signer failure rolls back only its own reservation, so a valid retry is not permanently bricked.
{
  const store = memoryStore({'STIQ-CCCC-DDDD': {}});
  let fail = true;
  const opts = {
    inviteCode: 'STIQ-CCCC-DDDD',
    blindedBytes: Buffer.from('request'),
    loadInvites: store.load,
    saveInvites: store.save,
    signBlinded: async () => {
      if (fail) throw new Error('signer unavailable');
      return Buffer.from('recovered signature');
    },
  };
  await rejects('signer failure is surfaced', () => issueInviteCredential(opts), /signer unavailable/);
  check('failed signing does not leave the invite consumed', store.read()['STIQ-CCCC-DDDD'].used !== true);
  fail = false;
  const recovered = await issueInviteCredential(opts);
  check('the same invite can recover after signer failure', Buffer.from(recovered).toString() === 'recovered signature');
}

// Reservation happens before asynchronous signing, closing the two-different-credentials race.
{
  const store = memoryStore({'STIQ-EEEE-FFFF': {}});
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const first = issueInviteCredential({
    inviteCode: 'STIQ-EEEE-FFFF',
    blindedBytes: Buffer.from('winner'),
    loadInvites: store.load,
    saveInvites: store.save,
    signBlinded: async () => {
      await gate;
      return Buffer.from('winner signature');
    },
  });
  await Promise.resolve();
  await rejects(
    'a concurrent different request loses to the reservation',
    () =>
      issueInviteCredential({
        inviteCode: 'STIQ-EEEE-FFFF',
        blindedBytes: Buffer.from('loser'),
        loadInvites: store.load,
        saveInvites: store.save,
        signBlinded: async () => Buffer.from('loser signature'),
      }),
    /already used/i,
  );
  release();
  await first;
}

// Unknown random codes remain drop-eligible for the mailbox anti-amplification policy.
{
  const store = memoryStore({});
  const error = await rejects(
    'unknown invite is rejected',
    () =>
      issueInviteCredential({
        inviteCode: 'STIQ-NOT-FOUND',
        blindedBytes: Buffer.from('request'),
        loadInvites: store.load,
        saveInvites: store.save,
        signBlinded: async () => Buffer.from('nope'),
        dropInvalid: true,
      }),
    /not found/i,
  );
  check('unknown invite remains silently droppable', error?.drop === true);
}

// Feature 4: an expired-but-unused invite is rejected (single funnel — same path the mailbox and
// the manual HTTP sign both call), and the error is loud (not drop-eligible) like 'already used'.
{
  const store = memoryStore({'STIQ-EXPI-RED0': {expiresAt: new Date(Date.now() - 60_000).toISOString()}});
  const error = await rejects(
    'an expired invite is rejected',
    () =>
      issueInviteCredential({
        inviteCode: 'STIQ-EXPI-RED0',
        blindedBytes: Buffer.from('request'),
        loadInvites: store.load,
        saveInvites: store.save,
        signBlinded: async () => Buffer.from('nope'),
        dropInvalid: true,
      }),
    /expired/i,
  );
  check('an expired invite is NOT silently droppable (surfaces like already-used)', error?.drop !== true);
  check('the expired invite was never reserved', store.read()['STIQ-EXPI-RED0'].used !== true);
}

// A future expiresAt (or none at all) does not block issuance.
{
  const store = memoryStore({'STIQ-FUTU-RE00': {expiresAt: new Date(Date.now() + 60_000).toISOString()}});
  const sig = await issueInviteCredential({
    inviteCode: 'STIQ-FUTU-RE00',
    blindedBytes: Buffer.from('request'),
    loadInvites: store.load,
    saveInvites: store.save,
    signBlinded: async () => Buffer.from('future signature'),
  });
  check('a not-yet-expired invite still issues', Buffer.from(sig).toString() === 'future signature');
}
{
  const store = memoryStore({'STIQ-NEVR-0000': {}});
  const sig = await issueInviteCredential({
    inviteCode: 'STIQ-NEVR-0000',
    blindedBytes: Buffer.from('request'),
    loadInvites: store.load,
    saveInvites: store.save,
    signBlinded: async () => Buffer.from('no-expiry signature'),
  });
  check('an invite with no expiresAt (Never) still issues', Buffer.from(sig).toString() === 'no-expiry signature');
}

// An already-minted credential can be RE-FETCHED even after the invite expires (recover a lost Tor
// response). Expiry blocks issuing a NEW credential, never replaying one already earned.
{
  const store = memoryStore({'STIQ-RPLY-EXPD': {}});
  const opts = {
    inviteCode: 'STIQ-RPLY-EXPD',
    blindedBytes: Buffer.from('earned request'),
    loadInvites: store.load,
    saveInvites: store.save,
    signBlinded: async () => Buffer.from('earned signature'),
  };
  const first = await issueInviteCredential(opts); // mint while unexpired
  const rec = store.read()['STIQ-RPLY-EXPD'];
  rec.expiresAt = new Date(Date.now() - 60_000).toISOString(); // then expire it
  store.save({'STIQ-RPLY-EXPD': rec});
  const replay = await issueInviteCredential(opts); // same blinded request -> replay branch
  check('an already-minted credential replays even after expiry', Buffer.from(replay).equals(Buffer.from(first)));
}

// A present-but-unparseable expiresAt fails CLOSED (treated as expired) at the funnel, so a
// corrupted/hand-edited record never silently means "live forever".
{
  const store = memoryStore({'STIQ-GARB-AGE0': {expiresAt: 'not-a-date'}});
  await rejects(
    'an unparseable expiresAt is treated as expired (fail-closed)',
    () => issueInviteCredential({
      inviteCode: 'STIQ-GARB-AGE0',
      blindedBytes: Buffer.from('request'),
      loadInvites: store.load,
      saveInvites: store.save,
      signBlinded: async () => Buffer.from('sig'),
    }),
    /expired/i,
  );
  check('the garbage-expiry invite was never reserved', store.read()['STIQ-GARB-AGE0'].used !== true);
}

console.log(failures === 0 ? '\nall invite issuance tests passed' : `\n${failures} invite issuance test(s) FAILED`);
if (failures > 0) process.exit(1);
