/**
 * Community tag policy — the organizer's control surface over what tags members can use.
 *
 * Delivered two ways:
 *  1. Embedded in the join code (`tp` field) so new members get it at enrollment.
 *  2. Live update via kind-30078 published by the organizer to the relay; the client
 *     subscribes and updates whenever the organizer changes the policy.
 *
 * Enforced two ways:
 *  1. Client-side: the composer hides the free-text tag input when `allowMemberTags` is
 *     false; community tags are shown first when `pinCommunityTags` is true.
 *  2. Relay-side: `allowed_tags` + `allow_member_tags` config fields in relay config
 *     (hard enforcement — events with out-of-policy tags are rejected at the relay).
 */

export const KIND_TAG_POLICY = 30078;
export const TAG_POLICY_D_TAG = 'stiq-tag-policy';

export interface TagPolicy {
  /** Organizer-vetted tags. Always surfaced in the composer tag picker. */
  communityTags: string[];
  /** Show community tags before free tags in the picker and feed chips. */
  pinCommunityTags: boolean;
  /** Members may type their own free-text tags in addition to community tags. */
  allowMemberTags: boolean;
}

export const DEFAULT_TAG_POLICY: TagPolicy = {
  communityTags: [],
  pinCommunityTags: true,
  allowMemberTags: true,
};

/** Compact on-wire shape (join code `tp` field + kind-30078 content). */
interface TagPolicyWire {
  ct?: string[];
  pin?: boolean;
  mem?: boolean;
}

export function encodeTagPolicy(p: TagPolicy): TagPolicyWire {
  return {ct: p.communityTags, pin: p.pinCommunityTags, mem: p.allowMemberTags};
}

export function parseTagPolicy(raw: unknown): TagPolicy | null {
  if (!raw || typeof raw !== 'object') return null;
  const w = raw as TagPolicyWire;
  return {
    communityTags: Array.isArray(w.ct)
      ? w.ct.filter((t): t is string => typeof t === 'string')
      : [],
    pinCommunityTags: w.pin !== false,
    allowMemberTags: w.mem !== false,
  };
}

/** Parse a kind-30078 event's content into a TagPolicy (null if malformed). */
export function parseTagPolicyEvent(content: string): TagPolicy | null {
  try {
    return parseTagPolicy(JSON.parse(content));
  } catch {
    return null;
  }
}
