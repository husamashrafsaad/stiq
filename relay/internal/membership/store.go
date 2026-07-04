package membership

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// ErrTokenSpent is returned by Bind/Spend when the token was already spent. It lets the policy
// layer distinguish a lost double-spend race (reject the event) from a real persistence failure.
// Bind/Spend re-check spent-ness under the write lock, so exactly one of two concurrent callers
// wins and the loser gets this error — a credential can never mint two accounts.
var ErrTokenSpent = errors.New("membership: token already spent")

// Store tracks which tokens have been spent and which npubs are bound. Binding a token is
// one-shot: a credential can mint exactly one account (PLAN.md §3.3).
type Store interface {
	IsBound(pubkey string) bool
	IsSpent(tokenID string) bool
	// Bind marks the token spent and the pubkey bound, atomically. It re-checks spent-ness under
	// the write lock (compare-and-set): if the token was already spent it makes no change and
	// returns ErrTokenSpent, so two concurrent binds of one credential yield exactly one account.
	Bind(tokenID, pubkey string) error
	// Spend marks a per-post blind token spent WITHOUT binding an npub (PLAN.md §3.6 generalized),
	// where each post spends one token signed by a throwaway key and there is no stable pubkey to
	// bind. Like Bind it re-checks under the lock and returns ErrTokenSpent if the token was
	// already spent, so a token is honored exactly once even under a concurrent double-spend.
	Spend(tokenID string) error
	// SpendAll marks a SET of per-post tokens spent ATOMICALLY (all-or-nothing) under one write lock
	// with a single save. It returns ErrTokenSpent — changing NOTHING — if any id is already spent OR
	// if the batch contains a duplicate id. This is what makes weight-pricing un-gameable: an event
	// that must carry N tokens cannot satisfy its cost by presenting the SAME token N times (the
	// duplicate check rejects that), nor can it half-spend on a concurrent double-spend race.
	SpendAll(tokenIDs []string) error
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
	// Compare-and-set under the write lock closes the check-then-bind race: khatru serves events
	// concurrently, so the policy layer's IsSpent check is only advisory. If two binds of the same
	// credential race here, the second sees it spent and is rejected — the credential mints one
	// account, never two.
	if s.spent[tokenID] {
		return ErrTokenSpent
	}
	s.spent[tokenID] = true
	s.bound[pubkey] = true
	s.boundAt[pubkey] = s.now().Unix()
	return s.save()
}

// Spend marks a per-post blind token spent without binding any npub. See the Store interface.
func (s *MemStore) Spend(tokenID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	// Same compare-and-set as Bind: the token is honored exactly once even if two posts race to
	// spend it, so the per-post anti-spam count can't be exceeded by concurrent replays.
	if s.spent[tokenID] {
		return ErrTokenSpent
	}
	s.spent[tokenID] = true
	return s.save()
}

// SpendAll marks every id spent atomically. See the Store interface. It first validates the WHOLE
// batch (no duplicate within the batch, none already spent) and only then mutates, so a rejection
// leaves the spent-set untouched — an event never half-pays. Saves once.
func (s *MemStore) SpendAll(tokenIDs []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	seen := make(map[string]struct{}, len(tokenIDs))
	for _, id := range tokenIDs {
		if _, dup := seen[id]; dup {
			return ErrTokenSpent // the same token presented twice in one event — counts as spent
		}
		seen[id] = struct{}{}
		if s.spent[id] {
			return ErrTokenSpent
		}
	}
	for id := range seen {
		s.spent[id] = true
	}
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
	return writeFileAtomic(s.path, data, 0o600)
}

// writeFileAtomic writes data to a temp file in the target's directory, fsyncs it, then renames
// it over the target. os.WriteFile truncates-then-writes in place, so a crash mid-write leaves a
// half-written membership.json that bricks relay startup; rename is atomic on POSIX (the relay
// deploys to Linux), so a reader ever sees either the old file or the complete new one.
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	// Best-effort cleanup: if we return before the rename, drop the temp file.
	defer func() { _ = os.Remove(tmpName) }()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}
