package relayapp

import (
	"context"
	"encoding/json"
	"log"
	"os"
	"sync"
	"sync/atomic"

	"github.com/fiatjaf/khatru"
	"github.com/nbd-wtf/go-nostr"

	"github.com/stiq/relay/internal/ratelimit"
)

// DiagnosticSnapshot contains counts only: no event content, tokens, pubkeys, addresses, or IPs.
type DiagnosticSnapshot struct {
	ActiveConnections       int64              `json:"active_connections"`
	TotalConnections        int64              `json:"total_connections"`
	TotalDisconnections     int64              `json:"total_disconnections"`
	DuplicateDisconnections int64              `json:"duplicate_disconnections"`
	Limiter                 ratelimit.Snapshot `json:"limiter"`
}

var relayDiagnostics struct {
	connections sync.Map
	active      atomic.Int64
	connects    atomic.Int64
	disconnects atomic.Int64
	duplicates  atomic.Int64
	limiter     atomic.Pointer[ratelimit.Limiter]
}

func enableRelayDiagnostics(relay *khatru.Relay, limiter *ratelimit.Limiter) {
	if os.Getenv("STIQ_RELAY_DIAGNOSTICS") != "1" {
		return
	}
	relayDiagnostics.limiter.Store(limiter)
	relay.OnConnect = append(relay.OnConnect, func(ctx context.Context) {
		connection := khatru.GetConnection(ctx)
		if connection == nil {
			return
		}
		if _, loaded := relayDiagnostics.connections.LoadOrStore(connection, struct{}{}); !loaded {
			relayDiagnostics.active.Add(1)
			relayDiagnostics.connects.Add(1)
		}
	})
	relay.OnDisconnect = append(relay.OnDisconnect, func(ctx context.Context) {
		connection := khatru.GetConnection(ctx)
		if connection == nil {
			return
		}
		if _, loaded := relayDiagnostics.connections.LoadAndDelete(connection); loaded {
			relayDiagnostics.active.Add(-1)
			relayDiagnostics.disconnects.Add(1)
		} else {
			// Khatru may invoke OnDisconnect from both its reader and pinger cleanup paths.
			relayDiagnostics.duplicates.Add(1)
		}
	})
}

// Diagnostics returns a concurrency-safe count snapshot for the loopback diagnostics endpoint.
func Diagnostics() DiagnosticSnapshot {
	var limiterSnapshot ratelimit.Snapshot
	if limiter := relayDiagnostics.limiter.Load(); limiter != nil {
		limiterSnapshot = limiter.Diagnostics()
	}
	return DiagnosticSnapshot{
		ActiveConnections:       relayDiagnostics.active.Load(),
		TotalConnections:        relayDiagnostics.connects.Load(),
		TotalDisconnections:     relayDiagnostics.disconnects.Load(),
		DuplicateDisconnections: relayDiagnostics.duplicates.Load(),
		Limiter:                 limiterSnapshot,
	}
}

type rejectEventHook func(context.Context, *nostr.Event) (bool, string)

func diagnosticRejectHook(enabled bool, gate string, hook rejectEventHook) rejectEventHook {
	if !enabled {
		return hook
	}
	return func(ctx context.Context, event *nostr.Event) (bool, string) {
		reject, message := hook(ctx, event)
		if reject && diagnosticPublishKind(event.Kind) {
			logEventDecision(event, "rejected", gate, message)
		}
		return reject, message
	}
}

func enableEventDiagnostics(relay *khatru.Relay) {
	if os.Getenv("STIQ_RELAY_EVENT_DIAGNOSTICS") != "1" {
		return
	}
	relay.OnEventSaved = append(relay.OnEventSaved, func(_ context.Context, event *nostr.Event) {
		if diagnosticPublishKind(event.Kind) {
			logEventDecision(event, "accepted", "stored", "")
		}
	})
}

func diagnosticPublishKind(kind int) bool {
	switch kind {
	case 1, 7, 9, 11, 12, 1059, 1111, 1222, 1244, 30023:
		return true
	default:
		return false
	}
}

func logEventDecision(event *nostr.Event, decision, gate, reason string) {
	id := event.ID
	if len(id) > 12 {
		id = id[:12]
	}
	encoded, _ := json.Marshal(event)
	log.Printf(
		"event_diag id=%s kind=%d bytes=%d decision=%s gate=%s reason=%q",
		id, event.Kind, len(encoded), decision, gate, reason,
	)
}
