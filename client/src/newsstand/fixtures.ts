/**
 * Fixture corpus (NEWSSTAND_ARCHITECTURE.md §2, §10 step 1).
 *
 * Prototype-derived publications + issues turned into REAL signed manifests and REAL store-only zip
 * bundles, so the whole consumer pipeline runs with zero transport. Each publication gets a fresh
 * keypair; each issue's bundle is a small self-contained web experience (themed HTML/CSS/JS, one
 * canvas animation, one WebAssembly demo) — enough to exercise the hermetic viewer, the ready-gate,
 * selection, and the security posture (incl. the WASM path under CSP `wasm-unsafe-eval`).
 */
import {finalizeEvent, generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {utf8Encode} from '../util/utf8';
import {sha256Hex} from '../util/hash';
import {makeStoreZip} from './zip';
import {buildEgressCanaryHtml} from './egressCanary';
import {NEWSSTAND_ISSUE_KIND, parseAndVerifyIssue} from './verify';
import type {Cadence, CoverParams, CoverTemplate, Issue, Prominence, Publication, Transport} from './types';

export interface FixtureIssueEntry {
  issue: Issue;
  bundle: Uint8Array;
}

export interface FixtureCorpus {
  publications: Publication[];
  issues: FixtureIssueEntry[];
}

interface Theme {
  bg: string;
  fg: string;
  accent: string;
  fontStack: string;
}

interface IssueSpec {
  label: string;
  title: string;
  dek: string;
  about: string[];
  tag: string;
  coverParams: CoverParams;
  date: [number, number, number]; // y, m (1-12), d
  prominence?: Prominence;
  seedRead?: boolean;
  kind?: 'prose' | 'canvas' | 'wasm' | 'egress-canary';
  paragraphs: string[];
}

interface PubSpec {
  name: string;
  cadence: Cadence;
  transports: Transport[];
  spine: string;
  cover: CoverTemplate;
  theme: Theme;
  issues: IssueSpec[];
}

/** Unix seconds from an explicit UTC date (deterministic; no ambient clock). */
function unix(y: number, m: number, d: number): number {
  return Math.floor(Date.UTC(y, m - 1, d) / 1000);
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The classic (module (func (export "add") ...)) — a valid tiny WASM to prove instantiation works. */
const WASM_ADD_BYTES =
  '[0,97,115,109,1,0,0,0,1,7,1,96,2,127,127,1,127,3,2,1,0,7,7,1,3,97,100,100,0,0,10,9,1,7,0,32,0,32,1,106,11]';

function extraScript(kind: IssueSpec['kind'], accent: string): string {
  if (kind === 'canvas') {
    return `<canvas id="c" width="320" height="120" style="width:100%;border-radius:8px"></canvas>
<script>
(function(){var cv=document.getElementById('c'),x=cv.getContext('2d'),t=0;
function f(){t+=0.03;x.clearRect(0,0,320,120);x.strokeStyle='${accent}';x.beginPath();
for(var i=0;i<320;i++){var y=60+40*Math.sin(i*0.05+t);i?x.lineTo(i,y):x.moveTo(i,y);}x.stroke();
requestAnimationFrame(f);}f();})();
</script>`;
  }
  if (kind === 'wasm') {
    return `<p id="w" style="font-family:monospace;color:${accent}">compiling…</p>
<script>
(function(){var b=new Uint8Array(${WASM_ADD_BYTES});
WebAssembly.instantiate(b).then(function(r){
document.getElementById('w').textContent='wasm add(19,23) = '+r.instance.exports.add(19,23);
}).catch(function(e){document.getElementById('w').textContent='wasm blocked: '+e;});})();
</script>`;
  }
  return '';
}

function makeIssueHtml(theme: Theme, spec: IssueSpec, org: string): string {
  if (spec.kind === 'egress-canary') {
    return buildEgressCanaryHtml(); // full self-test page; ignores the reading theme
  }
  const body = spec.paragraphs.map(p => `<p>${esc(p)}</p>`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:dark}
html,body{margin:0}
body{background:${theme.bg};color:${theme.fg};font-family:${theme.fontStack};
padding:28px 22px 64px;line-height:1.72;font-size:15.5px}
.org{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:${theme.accent}}
h1{font-size:30px;line-height:1.1;margin:.3em 0 .1em}
.dek{font-style:italic;opacity:.8;margin:0 0 1em}
hr{border:0;border-top:1px solid ${theme.accent};opacity:.4;margin:1.2em 0}
.sig{font-family:monospace;font-size:11px;opacity:.6;margin-top:2em}
</style></head><body>
<div class="org">${esc(org)} · ${esc(spec.label)}</div>
<h1>${esc(spec.title)}</h1>
<div class="dek">${esc(spec.dek)}</div>
<hr>
${body}
${extraScript(spec.kind, theme.accent)}
<div class="sig">❦ ${esc(org)}</div>
</body></html>`;
}

const PUBS: PubSpec[] = [
  {
    name: 'Aphelion',
    cadence: 'monthly',
    transports: ['clearnet'],
    spine: '#6b3fa8',
    cover: 'starfield',
    theme: {bg: '#0a0a18', fg: '#e8e6f0', accent: '#a98bff', fontStack: 'Georgia, serif'},
    issues: [
      {
        label: 'Issue #4',
        title: 'Draw Down the Stars',
        dek: 'A night sky you read by hand.',
        about: ['Charted the July sky from a fire escape and turned it into something you can tilt and trace.'],
        tag: '✷ interactive',
        coverParams: {org: 'Aphelion', label: 'Issue #4', title: 'Draw Down the Stars', subtitle: 'A night sky you read by hand.', spine: '#6b3fa8'},
        date: [2026, 7, 8],
        prominence: {period: 'month', periodKey: '2026-07'},
        kind: 'canvas',
        paragraphs: [
          'Go to the window. The sky you are about to read was measured over four cold evenings.',
          'Tilt the page until the lines agree with your own sky, then keep whatever you find there.',
        ],
      },
      {
        label: 'Issue #3',
        title: 'The Lighthouse Variations',
        dek: 'Nine ways to keep a small light burning.',
        about: ['Nine small studies in persistence.'],
        tag: '◷ 8 min',
        coverParams: {org: 'Aphelion', label: 'Issue #3', title: 'The Lighthouse Variations', subtitle: 'Nine ways to keep a small light burning.', spine: '#6b3fa8'},
        date: [2026, 6, 8],
        seedRead: true,
        paragraphs: ['A light does not have to be large to be a landmark.'],
      },
    ],
  },
  {
    name: 'Nightjar',
    cadence: 'monthly',
    transports: ['onion'],
    spine: '#33333c',
    cover: 'mast-photo',
    theme: {bg: '#101014', fg: '#dfe2e6', accent: '#7fb2ff', fontStack: '"Libre Baskerville", Georgia, serif'},
    issues: [
      {
        label: '№ 12',
        title: 'The Long Blue Hour',
        dek: 'The city between the last train and first light.',
        about: ['A month of walking the same eleven streets. Only what repeated made it in.'],
        tag: '◷ 9 min',
        coverParams: {org: 'Nightjar', label: '№ 12', title: 'The Long Blue Hour', subtitle: 'Field notes, one month of walking.', photoNote: 'duotone photo — station at 3am', spine: '#33333c'},
        date: [2026, 7, 6],
        paragraphs: [
          'The last train leaves and the city exhales. What stays behind is not emptiness.',
          'I walked the same eleven streets for a month and wrote down only what repeated.',
        ],
      },
    ],
  },
  {
    name: 'Cold Harbor',
    cadence: 'irregular',
    transports: ['onion'],
    spine: '#ded8c8',
    cover: 'numbers-station',
    theme: {bg: '#0c0d0b', fg: '#d6d2c4', accent: '#c9a227', fontStack: 'monospace'},
    issues: [
      {
        label: 'Dispatch 02',
        title: 'Numbers Over Water',
        dek: 'Received in five-figure groups. Decoded below.',
        about: ['Numbers first, meaning after.'],
        tag: '◷ 6 min',
        coverParams: {org: 'Cold Harbor', label: 'Dispatch 02', title: 'Numbers Over Water', groups: ['48801', '77240', '09113', '55062'], spine: '#ded8c8'},
        date: [2026, 7, 5],
        kind: 'wasm',
        paragraphs: [
          'The transmission arrived at 03:12 UTC on the usual frequency, read twice.',
          'What follows is the plain text. Read it once, then let it go.',
        ],
      },
    ],
  },
  {
    name: 'Rootwork',
    cadence: 'seasonal',
    transports: ['clearnet'],
    spine: '#e0b13e',
    cover: 'almanac',
    theme: {bg: '#141007', fg: '#ece3cf', accent: '#e0b13e', fontStack: 'Georgia, serif'},
    issues: [
      {
        label: 'Issue Three',
        title: 'Seed, Save, Share',
        dek: 'A letter on mutual aid & ecology.',
        about: ['The seed library crossed two hundred envelopes this spring.'],
        tag: '◷ 7 min',
        coverParams: {org: 'Rootwork', label: 'Issue Three', title: 'Seed, Save, Share', subtitle: 'a letter on mutual aid & ecology', spine: '#e0b13e'},
        date: [2026, 7, 1],
        paragraphs: ['Nothing in the drawer belongs to anyone, so all of it belongs to everyone.'],
      },
    ],
  },
  {
    name: 'Static Fuzz',
    cadence: 'irregular',
    transports: ['onion'],
    spine: '#ccff00',
    cover: 'tape',
    theme: {bg: '#0b0b0b', fg: '#eaeaea', accent: '#ccff00', fontStack: '"Archivo Narrow", system-ui, sans-serif'},
    issues: [
      {
        label: 'Vol. 09',
        title: 'Tape Hiss Summer',
        dek: 'Recorded hot. Played loud.',
        about: ['Nine bootlegs, two pirate FM logs, one parking-lot show.'],
        tag: '◷ 4 min',
        coverParams: {org: 'Static Fuzz', label: 'Vol. 09', title: 'Tape Hiss Summer', strip: 'bootlegs · pirate FM · parking-lot shows', spine: '#ccff00'},
        date: [2026, 6, 29],
        paragraphs: ['The hiss is not a defect. The hiss is the room, and the room was ours.'],
      },
    ],
  },
  {
    name: 'The Quiet Post',
    cadence: 'weekly',
    transports: ['clearnet'],
    spine: '#f3f1ea',
    cover: 'plain-letter',
    theme: {bg: '#f6f4ee', fg: '#1c1a17', accent: '#8a7a5c', fontStack: 'Georgia, serif'},
    issues: [
      {
        label: 'Letter IX',
        title: 'On keeping a notebook nobody will read',
        dek: 'A short letter, written slowly.',
        about: ['An argument for keeping one page a day that no one will ever grade.'],
        tag: '◷ 3 min',
        coverParams: {org: 'The Quiet Post', label: 'Letter IX', title: 'On keeping a notebook nobody will read', foot: 'letter the ninth · written by hand, set by machine', spine: '#f3f1ea'},
        date: [2026, 7, 10],
        prominence: {period: 'week', periodKey: '2026-W28'},
        paragraphs: ['The notebook on my desk has no audience and therefore no posture.'],
      },
    ],
  },
  {
    name: 'STIQ Diagnostics',
    cadence: 'irregular',
    transports: ['onion'],
    spine: '#4f8eec',
    cover: 'numbers-station',
    theme: {bg: '#0b0b10', fg: '#e8e8ee', accent: '#4f8eec', fontStack: 'monospace'},
    issues: [
      {
        label: 'Canary',
        title: 'Egress Canary',
        dek: 'Proves the silo holds — every egress API must be gone.',
        about: ['A self-test that runs inside the hermetic viewer. Open it and confirm it reads SILO HOLDS.'],
        tag: '✷ self-test',
        coverParams: {org: 'STIQ Diagnostics', label: 'Canary', title: 'Egress Canary', groups: ['SILO', 'HOLDS'], spine: '#4f8eec'},
        date: [2026, 7, 11],
        kind: 'egress-canary',
        paragraphs: [],
      },
    ],
  },
];

/** Build the fixture corpus: sign every manifest, build every bundle, verify each round-trips. */
export function buildFixtureCorpus(): FixtureCorpus {
  const publications: Publication[] = [];
  const issues: FixtureIssueEntry[] = [];

  for (const pub of PUBS) {
    const sk = generateSecretKey();
    const pubkey = getPublicKey(sk);
    publications.push({
      pubkey,
      name: pub.name,
      cadence: pub.cadence,
      transports: pub.transports,
      spine: pub.spine,
    });

    for (const spec of pub.issues) {
      const html = makeIssueHtml(pub.theme, spec, pub.name);
      const bundle = makeStoreZip([{name: 'index.html', data: utf8Encode(html)}]);
      const manifest: Record<string, unknown> = {
        label: spec.label,
        title: spec.title,
        dek: spec.dek,
        about: spec.about,
        tag: spec.tag,
        cover: {template: pub.cover, params: spec.coverParams},
        transport: pub.transports.length > 1 ? 'both' : pub.transports[0],
        bundle: {size: bundle.length, sha256: sha256Hex(bundle), entry: 'index.html'},
      };
      if (spec.prominence) {manifest.prominence = spec.prominence;}

      const event = finalizeEvent(
        {
          kind: NEWSSTAND_ISSUE_KIND,
          created_at: unix(spec.date[0], spec.date[1], spec.date[2]),
          tags: [],
          content: JSON.stringify(manifest),
        },
        sk,
      );
      const issue = parseAndVerifyIssue(event);
      if (!issue) {
        throw new Error(`fixture issue failed self-verification: ${pub.name} ${spec.label}`);
      }
      issues.push({issue, bundle});
    }
  }

  return {publications, issues};
}

/** Which fixture issues start life filed (seed archive) — used to seed the store in demos/tests. */
export function fixtureSeedReadIds(corpus: FixtureCorpus): string[] {
  const seed: string[] = [];
  let idx = 0;
  for (const pub of PUBS) {
    for (const spec of pub.issues) {
      if (spec.seedRead) {seed.push(corpus.issues[idx]!.issue.id);}
      idx++;
    }
  }
  return seed;
}
