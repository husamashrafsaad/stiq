import type {Event} from 'nostr-tools/pure';

/**
 * First value of the first tag named `name` that carries a non-empty value.
 * Shared by channels.ts / groups.ts / interactions.ts (previously copy-pasted).
 */
export function tagValue(event: Event, name: string): string | undefined {
  const t = event.tags.find(tag => tag[0] === name && tag[1]);
  return t?.[1];
}
