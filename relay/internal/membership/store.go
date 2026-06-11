package membership

import (
	"encoding/json"
	"os"
	"sync"
)

// Store tracks which tokens have been spent and which npubs are bound. Binding a token is
// one-shot: a credential can mint exactly one account (PLAN.md §3.3).
type Store interface {
	IsBound(pubkey string) bool
	IsSpent(tokenID string) bool
	// Bind marks the token spent and the pubkey bound, atomically.
	Bind(tokenID, pubkey string) error
}

// MemStore is an in-memory Store with optional JSON persistence. A closed community is
// small, so a mutex-guarded map persisted on each bind is sufficient.
type MemStore struct {
	mu    sync.RWMutex
	bound map[string]bool
	spent map[string]bool
	path  string // "" disables persistence
}

type persisted struct {
	Bound []string `json:"bound"`
	Spent []string `json:"spent"`
}

func NewMemStore() *MemStore {
	return &MemStore{bound: map[string]bool{}, spent: map[string]bool{}}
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

func (s *MemStore) Bind(tokenID, pubkey string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.spent[tokenID] = true
	s.bound[pubkey] = true
	return s.save()
}

// save writes the store to disk. Caller holds the lock.
func (s *MemStore) save() error {
	if s.path == "" {
		return nil
	}
	var p persisted
	for b := range s.bound {
		p.Bound = append(p.Bound, b)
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
