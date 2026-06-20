/**
 * AppRuntime — the live wiring behind App.tsx (PLAN.md §3.3, §3.5, §2).
 *
 * It derives the app's screen state reactively from the real pieces instead of hardcoding
 * it: enrollment from the keystore (Identity), lock state from AutoLock/LockController (with
 * the duress wipe wired in), and the feed from the cache. Everything is injected, so this is
 * unit-tested end-to-end with in-memory implementations; on device the same code runs
 * against the native secure store, Tor socket, and SQLite cache.
 *
 * When no secure storage is available (e.g. before the native build), there is no Identity,
 * so the app correctly resolves to onboarding.
 */
import type {Event} from 'nostr-tools/pure';
import {AutoLock, type LockState} from '../lock/autolock';
import {PinVault, type HashFn} from '../lock/pin';
import {LockController, type UnlockOutcome} from '../lock/controller';
import {performDuressWipe} from '../lock/duress';
import {Identity} from '../keys/identity';
import type {SecureStorage} from '../keys/keystore';
import {wipeEncryptedCache} from '../nostr/sqliteFactory';
import type {EventStore} from '../nostr/store';
import {buildFeed, type Feed} from '../feed/feed';
import {publishPost} from '../feed/compose';
import {castVote, type VoteDirection} from '../feed/voting';
import {type EventRef} from '../feed/comments';
import {createAnonymousComment} from '../anoncomment/comment';
import {
  createChannel as signChannelCreate,
  broadcastToChannel as signChannelMessage,
  channelMessages,
  parseChannel,
  type Channel,
  type ChannelMetadata,
} from '../channels/channels';
import {Kind} from '../nostr/events';
import {buildConversations, type Conversation} from '../dm/conversations';
import {MODERATOR_NPUBS, moderatorPubkeySet} from '../moderation/moderators';
import {SessionManager} from '../onboarding/session';
import type {Session} from '../onboarding/enrollment';
import {buildThread, type CommentNode} from '../feed/thread';
import {storePendingBind, loadPendingBind, clearPendingBind} from '../onboarding/pendingBind';

const EMPTY_FEED: Feed = {items: [], log: []};

export interface AppRuntimeDeps {
  /** Hardware-backed secure storage, or null when unavailable (→ onboarding). */
  secureStorage: SecureStorage | null;
  /** Event cache (Tor-synced on device). */
  store: EventStore;
  hash?: HashFn;
  autoLockMs?: number;
  moderators?: readonly string[];
  /** NIP-13 difficulty mined into anonymous comments (§3.6). */
  commentPoW?: number;
  /** Relay publish (Tor-routed on device). Absent → compose-only. */
  publish?: (event: Event) => Promise<{accepted: boolean; message: string}>;
}

export interface AppSnapshot {
  enrolled: boolean;
  lock: LockState;
  feed: Feed;
  inbox: Conversation[];
  channels: Channel[];
}

export class AppRuntime {
  private readonly identity: Identity | null;
  private readonly pins: PinVault | null;
  private readonly autolock: AutoLock;
  private readonly lockController: LockController | null;
  private readonly sessions = new SessionManager();
  private readonly listeners = new Set<(snapshot: AppSnapshot) => void>();
  private enrolled = false;
  private inbox: Conversation[] = [];
  /** Cached hex pubkey, so the relay subscription plan can read it synchronously. */
  private myPubkey: string | undefined;

  constructor(private readonly deps: AppRuntimeDeps) {
    this.autolock = new AutoLock(deps.autoLockMs);
    this.autolock.onChange(() => this.emit());

    if (deps.secureStorage) {
      this.identity = new Identity(deps.secureStorage);
      this.pins = new PinVault(deps.secureStorage, deps.hash);
      const duressStorage = deps.secureStorage;
      this.lockController = new LockController(this.pins, this.autolock, () =>
        performDuressWipe({
          identity: this.identity!,
          pins: this.pins!,
          cache: this.deps.store,
          // Drop the SQLCipher key + delete the cache file so the encrypted events can't be
          // forensically recovered (no-op on builds without the native store).
          cacheFile: {wipe: () => wipeEncryptedCache(duressStorage)},
          session: this.sessions,
        }),
      );
    } else {
      this.identity = null;
      this.pins = null;
      this.lockController = null;
    }
  }

  /** Read persisted state (enrollment) and publish the first snapshot. */
  async init(): Promise<void> {
    this.enrolled = this.identity ? await this.identity.isEnrolled() : false;
    await this.loadPubkey();
    this.emit();
  }

  /** Cache the user's hex pubkey when enrolled; clear it otherwise. */
  private async loadPubkey(): Promise<void> {
    if (!this.identity || !this.enrolled) {
      this.myPubkey = undefined;
      return;
    }
    try {
      this.myPubkey = (await this.identity.info()).pubkey;
    } catch {
      this.myPubkey = undefined;
    }
  }

  /**
   * The user's hex pubkey when enrolled, else undefined. Synchronous, so the relay
   * subscription plan can scope DM cover traffic on socket open without awaiting the keystore.
   */
  getPubkey(): string | undefined {
    return this.enrolled ? this.myPubkey : undefined;
  }

  /**
   * Call when the relay WebSocket opens.
   * Retries a pending bind event that survived a previous crash or connectivity failure.
   */
  async onRelayConnected(): Promise<void> {
    const storage = this.deps.secureStorage;
    if (!storage || !this.enrolled) return;
    const pending = await loadPendingBind(storage);
    if (!pending) return;
    try {
      const result = await this.deps.publish?.(pending);
      if (result?.accepted) {
        await clearPendingBind(storage);
      }
    } catch {
      // Will retry next connection cycle.
    }
  }

  getSnapshot(): AppSnapshot {
    return {
      enrolled: this.enrolled,
      lock: this.autolock.getState(),
      feed: this.enrolled
        ? buildFeed(this.deps.store, this.deps.moderators ?? MODERATOR_NPUBS)
        : EMPTY_FEED,
      inbox: this.enrolled ? this.inbox : [],
      channels: this.enrolled ? this.listChannels() : [],
    };
  }

  getThread(postId: string): CommentNode[] {
    return buildThread(this.deps.store, postId);
  }

  getChannelMessages(channelId: string): Event[] {
    return channelMessages(this.deps.store, channelId);
  }

  private listChannels(): Channel[] {
    return this.deps.store
      .query({kinds: [Kind.ChannelCreate]})
      .map(parseChannel)
      .filter((c): c is Channel => c !== null);
  }

  /** Create a channel owned by this account (§3.7), publish it, and cache it. */
  async createChannel(meta: ChannelMetadata): Promise<void> {
    if (!this.identity) {
      return;
    }
    const event = await signChannelCreate(this.identity, meta);
    await this.deps.publish?.(event);
    this.deps.store.save(event);
    this.emit();
  }

  /** Broadcast a message into a channel you own. */
  async postToChannel(channelId: string, content: string): Promise<void> {
    if (!this.identity) {
      return;
    }
    const event = await signChannelMessage(this.identity, channelId, content);
    await this.deps.publish?.(event);
    this.deps.store.save(event);
    this.emit();
  }

  /** Decrypt cached gift wraps into conversations (plaintext stays in memory). */
  async refreshInbox(): Promise<void> {
    if (!this.identity || !this.enrolled) {
      this.inbox = [];
      return;
    }
    const wraps = this.deps.store.query({kinds: [Kind.GiftWrap]});
    const messages = await this.identity.readInbox(wraps);
    this.inbox = buildConversations(messages);
    this.emit();
  }

  /** Seal a DM to a peer, publish it, cache the wrap, and refresh the inbox. */
  async sendDM(peerPubkey: string, text: string): Promise<void> {
    if (!this.identity) {
      return;
    }
    const wrap = await this.identity.sealDM(peerPubkey, text);
    await this.deps.publish?.(wrap);
    this.deps.store.save(wrap);
    await this.refreshInbox();
  }

  subscribe(listener: (snapshot: AppSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  /** Finish onboarding: publish the binding event, store key + credential, set PINs. */
  async completeEnrollment(
    session: Session,
    standardPin: string,
    duressPin: string,
  ): Promise<void> {
    if (!this.identity || !this.pins || !this.deps.secureStorage) {
      throw new Error('secure storage unavailable; cannot enroll on this build');
    }
    // Persist the binding event before touching secure storage so that a crash
    // between here and publish can be retried automatically on reconnect.
    await storePendingBind(this.deps.secureStorage, session.bindingEvent);
    await this.identity.enroll(session.secretKey, session.relayUrl, session.credential);
    await this.pins.setPins(standardPin, duressPin);

    // Mark enrolled now — credentials are persisted. Even if publish fails below,
    // the pending bind will be retried by onRelayConnected() when Tor reconnects.
    this.sessions.clear();
    this.enrolled = true;
    await this.loadPubkey();
    this.autolock.lock();
    this.emit();

    // Publish the kind-9011 binding event so the relay registers this npub.
    // publish is the lazy relay delegate — returns {accepted:false} when relay is offline.
    const result = await this.deps.publish?.(session.bindingEvent) ??
      {accepted: false, message: 'relay not connected — wait for "Connected via Tor"'};
    if (result.accepted) {
      await clearPendingBind(this.deps.secureStorage);
    }
    // If publish failed, leave the pending bind; onRelayConnected() will retry it.
    // Don't throw — the user is enrolled and the lock screen will appear.
  }

  /** Reset the inactivity timer — call on any user interaction. */
  touch(): void {
    this.autolock.touch();
  }

  async submitPin(pin: string): Promise<UnlockOutcome> {
    if (!this.lockController) {
      return 'rejected';
    }
    const outcome = await this.lockController.submitPin(pin);
    if (outcome === 'wiped' && this.identity) {
      this.enrolled = await this.identity.isEnrolled(); // duress cleared it
      this.inbox = []; // DM wraps are wiped with the cache
      this.myPubkey = undefined;
    }
    this.emit();
    return outcome;
  }

  /** Call when the cache changes (e.g. RelayClient.onEvent) to refresh the feed. */
  notifyStoreChanged(): void {
    this.emit();
  }

  async post(content: string, tags: string[] = []): Promise<void> {
    if (!this.identity) {
      return;
    }
    const event = await publishPost(this.identity, content, tags);
    await this.deps.publish?.(event);
    this.deps.store.save(event); // optimistic; dedupes if the relay echoes it back
    this.emit();
  }

  async vote(postId: string, authorPubkey: string, direction: VoteDirection): Promise<void> {
    if (!this.identity) {
      return;
    }
    const event = await castVote(this.identity, postId, authorPubkey, direction);
    await this.deps.publish?.(event);
    this.deps.store.save(event);
    this.emit();
  }

  /** Post an ANONYMOUS comment (§3.6): ephemeral-signed, attribution encrypted to mods. */
  async comment(content: string, root: EventRef, parent: EventRef): Promise<void> {
    if (!this.identity) {
      return;
    }
    const mods = [...moderatorPubkeySet(this.deps.moderators ?? MODERATOR_NPUBS)];
    const event = await createAnonymousComment(
      this.identity,
      content,
      root,
      parent,
      mods,
      this.deps.commentPoW ?? 8,
    );
    await this.deps.publish?.(event);
    this.deps.store.save(event);
    this.emit();
  }

  dispose(): void {
    this.autolock.dispose();
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
