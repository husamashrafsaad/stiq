package membership

import (
	"encoding/binary"
	"errors"
	"time"

	badger "github.com/dgraph-io/badger/v4"
)

// badgerSpentSet persists the spent-token set in its own Badger DB (a subdir separate from the
// event store). Point writes replace the old O(n) full-file membership.json rewrite, and per-entry
// TTL lets records self-prune once their token expires (enabled only when posting tokens become
// epoch-bound). It is the double-spend authority under khatru's concurrent event handling.
type badgerSpentSet struct {
	db *badger.DB
}

// openBadgerSpentSet opens (or creates) the spent-set DB at dir. The caller owns close().
func openBadgerSpentSet(dir string) (*badgerSpentSet, error) {
	// Badger's default INFO logging would spam the relay's log; silence it (the relay logs its own).
	opts := badger.DefaultOptions(dir).WithLogger(nil)
	db, err := badger.Open(opts)
	if err != nil {
		return nil, err
	}
	return &badgerSpentSet{db: db}, nil
}

func spentKey(id string) []byte { return append([]byte("spent:"), id...) }

func (b *badgerSpentSet) isSpent(id string) bool {
	found := false
	_ = b.db.View(func(txn *badger.Txn) error {
		if _, err := txn.Get(spentKey(id)); err == nil {
			found = true
		}
		return nil
	})
	return found
}

// spend marks every id spent in ONE transaction: it first checks that none is already spent, then
// writes them all — badger's transaction atomicity gives the all-or-nothing guarantee for free, and
// its SSI conflict detection makes a concurrent double-spend of the SAME id fail exactly one caller.
func (b *badgerSpentSet) spend(ids []string, ttl time.Duration) error {
	// Reject an intra-batch duplicate up front (a token presented twice in one event counts once).
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if _, dup := seen[id]; dup {
			return ErrTokenSpent
		}
		seen[id] = struct{}{}
	}
	// The token's epoch (day-number) rides in the value so TTL-based pruning can key off it later.
	var epoch [8]byte
	binary.BigEndian.PutUint64(epoch[:], uint64(time.Now().Unix()/86400))

	// db.Update does NOT auto-retry: on a write-write race the loser's Commit returns ErrConflict.
	// Re-run — the retry observes the winner's committed key via Get and returns ErrTokenSpent. Bound
	// the loop so pathological contention can never spin forever.
	for attempt := 0; attempt < 16; attempt++ {
		err := b.db.Update(func(txn *badger.Txn) error {
			for id := range seen {
				switch _, gerr := txn.Get(spentKey(id)); {
				case gerr == nil:
					return ErrTokenSpent // already spent
				case errors.Is(gerr, badger.ErrKeyNotFound):
					// unspent — will be set below
				default:
					return gerr
				}
			}
			for id := range seen {
				e := badger.NewEntry(spentKey(id), epoch[:])
				if ttl > 0 {
					e = e.WithTTL(ttl)
				}
				if serr := txn.SetEntry(e); serr != nil {
					return serr
				}
			}
			return nil
		})
		if errors.Is(err, badger.ErrConflict) {
			continue // lost the race; retry now observes the winner and returns ErrTokenSpent
		}
		return err
	}
	// Exhausted retries under extreme contention: reject this event (safe — never admits a double-spend).
	return ErrTokenSpent
}

func (b *badgerSpentSet) close() error { return b.db.Close() }
