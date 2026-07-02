package membership

import (
	"encoding/json"
	"os"
	"sync"
	"time"
)

// Store tracks which tokens have been spent and which npubs are bound. Binding a token is
// one-shot: a credential can mint exactly one account (PLAN.md §3.3).
type Store interface {
	IsBound(pubkey string) bool
	IsSpent(tokenID string) bool
	// Bind marks the token spent and the pubkey bound, atomically.
	Bind(tokenID, pubkey string) error
	// Spend marks a token spent WITHOUT binding an npub. Used by per-post blind tokens
	// (PLAN.md §3.6 generalized), where each post spends one token signed by a throwaway key
	// and there is no stable pubkey to bind. Callers check IsSpent first; Spend is idempotent.
	Spend(tokenID string) error
	// BoundAt returns the unix-second timestamp at which pubkey was bound, and whether a
	// timestamp is known. A bound member missing a timestamp (e.g. a record persisted before
	// timestamps were tracked) returns (0, false) — callers must treat that as "old enough" so
	// existing members are never locked out by newcomer rules.
	BoundAt(pubkey string) (int64, bool)
}

// MemStore is an in-memory Store with optional JSON persistence. A closed community is
// small, so a mutex-guarded map persisted on each bind is sufficient.
type MemStore struct {
	mu      sync.RWMutex
	bound   map[string]bool
	boundAt map[string]int64 // pubkey → unix-second bind time (for newcomer enforcement)
	spent   map[string]bool
	now     func() time.Time
	path    string // "" disables persistence
}

type persisted struct {
	Bound []string `json:"bound"`
	Spent []string `json:"spent"`
	// BoundAt records each pubkey's bind time (unix seconds). Kept alongside the legacy Bound
	// slice for back-compat: an entry present in Bound but absent here predates timestamping.
	BoundAt map[string]int64 `json:"bound_at,omitempty"`
}

func NewMemStore() *MemStore {
	return &MemStore{
		bound:   map[string]bool{},
		boundAt: map[string]int64{},
		spent:   map[string]bool{},
		now:     time.Now,
	}
}

// LoadMemStore loads (or creates) a persistent store at path.
func LoadMemStore(path string) (*MemStore, error) {
	s := NewMemStore()
	s.path = path
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var p persisted
	if err := json.Unmarshal(data, &p); err != nil {
		return nil, err
	}
	for _, b := range p.Bound {
		s.bound[b] = true
	}
	for pk, ts := range p.BoundAt {
		s.bound[pk] = true // a timestamped pubkey is bound even if absent from the legacy slice
		s.boundAt[pk] = ts
	}
	for _, t := range p.Spent {
		s.spent[t] = true
	}
	return s, nil
}

func (s *MemStore) IsBound(pubkey string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.bound[pubkey]
}

func (s *MemStore) IsSpent(tokenID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.spent[tokenID]
}

// BoundAt returns pubkey's bind time (unix seconds) and whether one is recorded. A bound
// member with no recorded timestamp returns (0, false).
func (s *MemStore) BoundAt(pubkey string) (int64, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ts, ok := s.boundAt[pubkey]
	return ts, ok
}

func (s *MemStore) Bind(tokenID, pubkey string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.spent[tokenID] = true
	s.bound[pubkey] = true
	s.boundAt[pubkey] = s.now().Unix()
	return s.save()
}

// Spend marks a per-post blind token spent without binding any npub. See the Store interface.
func (s *MemStore) Spend(tokenID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.spent[tokenID] {
		return nil // already spent; caller's IsSpent check normally prevents reaching here
	}
	s.spent[tokenID] = true
	return s.save()
}

// save writes the store to disk. Caller holds the lock.
func (s *MemStore) save() error {
	if s.path == "" {
		return nil
	}
	var p persisted
	p.BoundAt = make(map[string]int64, len(s.boundAt))
	for b := range s.bound {
		p.Bound = append(p.Bound, b)
	}
	for pk, ts := range s.boundAt {
		p.BoundAt[pk] = ts
	}
	for t := range s.spent {
		p.Spent = append(p.Spent, t)
	}
	data, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return os.WriteFile(s.path, data, 0o600)
}
