// Package relayapp wires the khatru relay together with the stiq policies and storage.
package relayapp

import (
	"context"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/fiatjaf/eventstore/badger"
	"github.com/fiatjaf/khatru"
	"github.com/nbd-wtf/go-nostr"
	"github.com/nbd-wtf/go-nostr/nip11"

	"github.com/stiq/relay/internal/badgeropts"
	"github.com/stiq/relay/internal/config"
	"github.com/stiq/relay/internal/groups"
	"github.com/stiq/relay/internal/membership"
	"github.com/stiq/relay/internal/policy"
	"github.com/stiq/relay/internal/ratelimit"
)

// Reloader holds the live policy objects that can be updated on SIGHUP without restarting
// the relay. Call Apply with a freshly-loaded config to atomically update the mutable fields
// (organizer_pubkeys, rate limits, max_tags_per_post). Fields that require a restart (listen
// address, issuer keys, storage path) are silently ignored.
type Reloader struct {
	holder *policy.ConfigHolder
	m      *policy.Membership
}

// Apply atomically updates the organizer pubkeys in both the ConfigHolder and the Membership
// guard. Rate limits and tag policy are applied live whenever the organizer republishes their
// kind-30078 events; no extra action is needed here for those. The only config.json fields
// that affect live behaviour and need explicit Apply are organizer_pubkeys (which control who
// can publish those kind-30078 events in the first place).
func (r *Reloader) Apply(cfg config.Config) {
	r.holder.UpdateOrganizers(cfg.OrganizerPubkeys)
	r.m.UpdateOrganizers(r.holder.Organizers())
	// blind_required is a static config.json flag (not organizer-published), so apply it on reload
	// too — an operator can flip the bound-npub bypass closed via SIGHUP without a full restart.
	r.m.UpdateBlindRequired(cfg.BlindRequired)
}

// New builds a khatru relay with the signature + membership policies and storage wired in.
//
// Admission (PLAN.md §3.3): verify the Nostr signature, then enforce membership — accept a
// one-time binding event carrying a valid credential, and accept normal events only from
// bound npubs. The relay never learns who a member is.
//
// Event storage is persistent (badger) when cfg.DataDir is set, otherwise in-memory. The
// returned close function releases the storage backend.
func New(cfg config.Config) (*khatru.Relay, func(), *Reloader, error) {
	relay := khatru.NewRelay()
	relay.Info.Name = "stiq-relay"
	relay.Info.Description = "Membership-gated Nostr relay (PLAN.md §3.3)"
	relay.Log = log.New(io.Discard, "", 0)

	// NIP-77 (Negentropy set reconciliation): lets clients sync deltas instead of refetching
	// overlapping history — a big bandwidth win over Tor. khatru handles the NEG-OPEN/NEG-MSG
	// frames entirely; the reconciliation session is built from the same QueryEvents path and
	// runs the same RejectFilter chain as a normal REQ, so RequireScopedDiscovery (anti-
	// enumeration) still applies and no allow-list change is needed. Setting this flag also
	// makes khatru advertise NIP-77 in its NIP-11 document.
	relay.Negentropy = true

	// Advertise and enforce query limits (NIP-11 Limitation). MaxLimit caps the `limit`
	// field on incoming REQ filters so one subscription can't replay unbounded history.
	// DefaultLimit applies when the client sends no limit at all. Both are silently clamped
	// (OverwriteFilter), not rejected, so well-behaved clients aren't broken.
	// Advertise the content-neutral weight caps (NIP-11) so clients know the size/tag limits
	// before posting. These are always set (config defaults them), independent of the query
	// limits below.
	lim := &nip11.RelayLimitationDocument{}
	if cfg.MaxEventBytes > 0 {
		lim.MaxContentLength = cfg.MaxEventBytes
	}
	if cfg.MaxTagsPerEvent > 0 {
		lim.MaxEventTags = cfg.MaxTagsPerEvent
	}
	relay.Info.Limitation = lim

	if cfg.MaxLimit > 0 || cfg.DefaultLimit > 0 {
		if cfg.MaxLimit > 0 {
			lim.MaxLimit = cfg.MaxLimit
		}
		if cfg.DefaultLimit > 0 {
			lim.DefaultLimit = cfg.DefaultLimit
		}

		maxLimit := cfg.MaxLimit
		defaultLimit := cfg.DefaultLimit
		relay.OverwriteFilter = append(relay.OverwriteFilter, func(_ context.Context, filter *nostr.Filter) {
			if defaultLimit > 0 && filter.Limit == 0 && !filter.LimitZero {
				filter.Limit = defaultLimit
			}
			if maxLimit > 0 && filter.Limit > maxLimit {
				filter.Limit = maxLimit
			}
		})
	}

	var closeFn func()
	var queryFn func(context.Context, nostr.Filter) (chan *nostr.Event, error)
	// saveEvent stores a relay-generated event (NIP-29 group state) through the same backend
	// as member events, bypassing the RejectEvent path. The 39000-39005 state kinds are all
	// addressable (30000-39999), so they route through ReplaceEvent: each emission deletes the
	// prior version for the same (kind, relay-author, d-tag) instead of appending forever
	// (finding #26 — raw SaveEvent let superseded state accumulate in badger unbounded).
	// deleteEvent removes one outright (used to purge a deleted group's state events).
	var saveEvent func(context.Context, *nostr.Event) error
	var deleteEvent func(context.Context, *nostr.Event) error
	if cfg.DataDir != "" {
		db := &badger.BadgerBackend{
			Path:                  cfg.DataDir,
			BadgerOptionsModifier: badgeropts.EventStore,
		}
		if err := db.Init(); err != nil {
			return nil, nil, nil, err
		}
		relay.StoreEvent = append(relay.StoreEvent, db.SaveEvent)
		relay.QueryEvents = append(relay.QueryEvents, db.QueryEvents)
		relay.DeleteEvent = append(relay.DeleteEvent, db.DeleteEvent)
		// NIP-45 COUNT: lets clients tally comments/reactions/etc. without pulling raw events
		// over Tor. Setting CountEvents also makes khatru advertise NIP-45 in its NIP-11 doc.
		relay.CountEvents = append(relay.CountEvents, db.CountEvents)
		queryFn = db.QueryEvents
		saveEvent = db.ReplaceEvent
		deleteEvent = db.DeleteEvent
		// Periodic Badger value-log GC: reclaims space from deleted/overwritten events.
		// 0.5 = run GC only if ≥50% of value-log bytes are reclaimable (Badger default).
		gcTicker := time.NewTicker(15 * time.Minute)
		gcDone := make(chan struct{})
		go func() {
			for {
				select {
				case <-gcTicker.C:
					_ = db.RunValueLogGC(0.5)
				case <-gcDone:
					return
				}
			}
		}()
		closeFn = func() {
			gcTicker.Stop()
			close(gcDone)
			db.Close()
		}
	} else {
		db := &lockedSliceStore{}
		if err := db.Init(); err != nil {
			return nil, nil, nil, err
		}
		relay.StoreEvent = append(relay.StoreEvent, db.SaveEvent)
		relay.QueryEvents = append(relay.QueryEvents, db.QueryEvents)
		relay.DeleteEvent = append(relay.DeleteEvent, db.DeleteEvent)
		relay.CountEvents = append(relay.CountEvents, db.CountEvents)
		queryFn = db.QueryEvents
		saveEvent = db.ReplaceEvent
		deleteEvent = db.DeleteEvent
		closeFn = func() { db.Close() }
	}

	issuers, err := config.ParseIssuerKeys(cfg.IssuerPublicKeys)
	if err != nil {
		return nil, nil, nil, err
	}

	var memStore membership.Store
	if cfg.MembershipFile != "" {
		var ms *membership.MemStore
		var err error
		if cfg.DataDir != "" {
			// Persistent relay: keep the small bound/boundAt state in the JSON file but back the
			// unbounded spent-token set with its own badger DB (no O(n) full-file rewrite per spend).
			ms, err = membership.LoadMemStoreWithBadgerSpent(cfg.MembershipFile, filepath.Join(cfg.DataDir, "spent"))
		} else {
			ms, err = membership.LoadMemStore(cfg.MembershipFile)
		}
		if err != nil {
			return nil, nil, nil, err
		}
		memStore = ms
		// Chain the spent-set close onto the storage closeFn (built above for the event store).
		prevClose := closeFn
		closeFn = func() {
			prevClose()
			_ = ms.Close()
		}
	} else {
		memStore = membership.NewMemStore()
	}

	m := policy.NewMembership(issuers, memStore, cfg.AllowedKinds, cfg.PoWDifficulty, cfg.EnrollPoW)
	// Weight-priced tokens: 0 (default) keeps one-token-per-event (dark); >0 charges by size. See
	// config.BytesPerToken — turning it on is a deliberate clients-first migration.
	m.SetBytesPerToken(cfg.BytesPerToken)
	// Close the bound-npub content bypass when the community is blind. Ships dark (false) — see
	// config.BlindRequired.
	m.SetBlindRequired(cfg.BlindRequired)

	// Organizer moderation config (PLAN.md §3.4): the holder gates `stiq:` kind-30078 events
	// to the organizer key and tracks the latest roster + rate-limit policy. Organizers are
	// exempt from the membership gate so they can publish config without binding a credential.
	holder := policy.NewConfigHolder(cfg.OrganizerPubkeys)
	m.SetOrganizers(holder.Organizers())
	// Let the holder read bind age so the organizer's newcomer rules (stiq:gov) can enforce a
	// link/channel-creation cooldown on recently-joined members.
	holder.SetMemberInfo(memStore)
	holder.LoadFrom(context.Background(), queryFn)

	// Per-user / global rate limiting (PLAN.md §3.4): bounds how much each member can write so
	// the relay can't grow without limit. Reads its caps live from the organizer's policy.
	limiter := ratelimit.New(holder)
	// Drop per-connection mailbox counters at the exact end of the WebSocket lifetime. Without this,
	// the limiter's idle fallback retained Khatru's heavy *WebSocket objects for five minutes; a
	// connection churn flood could therefore pin enough closed sockets to OOM a small relay host.
	relay.OnDisconnect = append(relay.OnDisconnect, limiter.ForgetConnection)
	enableRelayDiagnostics(relay, limiter)

	// NIP-29 relay-managed groups. State is persisted alongside the membership data; the relay
	// signs the 39000-39003 state events with a stable per-relay identity key (generated once
	// and stored in DataDir, or ephemeral for an in-memory relay).
	var groupStore *groups.Store
	if cfg.DataDir != "" {
		gs, err := groups.LoadStore(filepath.Join(cfg.DataDir, "groups.json"))
		if err != nil {
			return nil, nil, nil, err
		}
		groupStore = gs
	} else {
		groupStore = groups.NewStore()
	}
	relaySK, relayPK, err := loadOrCreateRelayKey(cfg.DataDir)
	if err != nil {
		return nil, nil, nil, err
	}
	groupGuard := policy.NewGroupGuard(groupStore, relaySK, relayPK, func(e *nostr.Event) {
		_ = saveEvent(context.Background(), e)
	}, queryFn, deleteEvent)

	// The content-neutral weight gate: max event size + tag count. It consults no identity, so
	// it is the only body-dependent admission check and runs early (right after the signature)
	// to shed oversized events before the costlier RSA token verification.
	weight := policy.NewWeightGate(cfg.MaxEventBytes, cfg.MaxTagsPerEvent)

	// Order matters: verify the signature first (so a binding event's npub is authentic), then
	// the weight gate (cheap, body-only), then enforce membership (bound npub OR a valid per-post
	// blind token + kind allow-list), then the organizer-config gate, then NIP-29 group
	// role/membership rules, then per-user rate limits (counts on admit, so last).
	eventDiagnostics := os.Getenv("STIQ_RELAY_EVENT_DIAGNOSTICS") == "1"
	relay.RejectEvent = append(relay.RejectEvent,
		diagnosticRejectHook(eventDiagnostics, "signature", policy.RequireValidSignature),
		diagnosticRejectHook(eventDiagnostics, "weight", weight.RejectEvent),
		diagnosticRejectHook(eventDiagnostics, "membership", m.RejectEvent),
		diagnosticRejectHook(eventDiagnostics, "organizer", holder.RejectEvent),
		diagnosticRejectHook(eventDiagnostics, "group", groupGuard.RejectEvent),
		diagnosticRejectHook(eventDiagnostics, "ratelimit", limiter.RejectEvent),
	)
	enableEventDiagnostics(relay)
	// Anti-enumeration: discovery (profile/channel) and group queries must be scoped (§3.8).
	relay.RejectFilter = append(relay.RejectFilter,
		policy.RequireScopedDiscovery,
		policy.RequireScopedGroupQuery,
	)
	// Advertise NIP-29 (relay-managed groups) and NIP-53 (live activities / channels) in NIP-11.
	relay.Info.AddSupportedNIP(29)
	relay.Info.AddSupportedNIP(53)

	reloader := &Reloader{holder: holder, m: m}
	return relay, closeFn, reloader, nil
}

// loadOrCreateRelayKey returns the relay's NIP-29 signing identity. With a DataDir it persists a
// hex secret key at <DataDir>/relay_identity.key so the relay-generated 39000-39003 state events
// keep a stable author (and thus replace correctly) across restarts; without one (in-memory
// relay) it returns an ephemeral key.
func loadOrCreateRelayKey(dataDir string) (sk, pk string, err error) {
	gen := func() (string, string, error) {
		s := nostr.GeneratePrivateKey()
		p, e := nostr.GetPublicKey(s)
		return s, p, e
	}
	if dataDir == "" {
		return gen()
	}
	path := filepath.Join(dataDir, "relay_identity.key")
	if data, readErr := os.ReadFile(path); readErr == nil {
		s := strings.TrimSpace(string(data))
		if p, e := nostr.GetPublicKey(s); e == nil {
			return s, p, nil
		}
		// fall through and regenerate if the stored key is unreadable
	}
	s, p, e := gen()
	if e != nil {
		return "", "", e
	}
	if mkErr := os.MkdirAll(dataDir, 0o700); mkErr == nil {
		_ = os.WriteFile(path, []byte(s), 0o600)
	}
	return s, p, nil
}
