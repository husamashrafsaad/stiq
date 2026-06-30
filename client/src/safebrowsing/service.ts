/**
 * App-wide link-reputation binding (mirrors [[../media/mediaService]]). AppRuntime wires a checker
 * bound to the live TorManager + the joined community's relay; SafeWebView reads it to gate a link
 * before rendering. Unset in tests / when no relay is joined → checks are skipped (fail-open).
 */
import type {ThreatVerdict} from './check';

export type LinkChecker = (url: string) => Promise<ThreatVerdict>;

let current: LinkChecker | null = null;

export function setLinkChecker(checker: LinkChecker | null): void {
  current = checker;
}

export function getLinkChecker(): LinkChecker | null {
  return current;
}
