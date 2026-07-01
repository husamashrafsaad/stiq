/**
 * Inbox grouping (PLAN.md §3 / Step 17). Groups decrypted direct messages into
 * conversations by peer. Decryption happens upstream (Identity.readInbox) so plaintext is
 * never persisted; this is pure grouping over in-memory messages.
 */
import {nip19} from 'nostr-tools';
import {isBlocked} from './blocklist';
import type {DirectMessage} from './dm';
import {decodeNameHeader} from '../profile/displayName';
import {inlineVoiceSummary} from '../feed/voice';

export interface Conversation {
  peer: string; // hex pubkey
  peerNpub: string;
  messages: DirectMessage[]; // oldest first
  lastAt: number;
  preview: string;
}

export function buildConversations(messages: DirectMessage[]): Conversation[] {
  const byPeer = new Map<string, DirectMessage[]>();
  for (const message of messages) {
    // Local DM block: drop messages from blocked peers so their conversation never surfaces and
    // their new DMs stay hidden. isBlocked() reads an in-memory set synchronously (false until the
    // blocklist hydrates), so an un-loaded set simply means "nothing blocked yet".
    if (isBlocked(message.sender)) continue;
    const bucket = byPeer.get(message.sender);
    if (bucket) {
      bucket.push(message);
    } else {
      byPeer.set(message.sender, [message]);
    }
  }

  const conversations: Conversation[] = [];
  for (const [peer, msgs] of byPeer.entries()) {
    msgs.sort((a, b) => a.createdAt - b.createdAt);
    const last = msgs[msgs.length - 1]!;
    conversations.push({
      peer,
      peerNpub: nip19.npubEncode(peer),
      messages: msgs,
      lastAt: last.createdAt,
      preview: inlineVoiceSummary(decodeNameHeader(last.text).text),
    });
  }
  conversations.sort((a, b) => b.lastAt - a.lastAt);
  return conversations;
}
