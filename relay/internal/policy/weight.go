package policy

import (
	"context"
	"fmt"

	"github.com/nbd-wtf/go-nostr"
)

// WeightGate enforces content-neutral size limits: a maximum serialized event size and a
// maximum tag count. These bound relay storage and parser cost regardless of who authored the
// event — no identity is consulted — so they apply uniformly to blind posts, bound-member
// events, and organizer config. It is the "spam/weight" half of the blind door (PLAN.md §3.4):
// pre-content admission that needs no npub, and thus the ONLY thing the relay checks that could
// ever depend on the event body. It runs early (right after the signature check) so an oversized
// event is shed before the more expensive RSA token verification.
type WeightGate struct {
	maxBytes int // maximum approximate serialized event size; 0 disables the check
	maxTags  int // maximum number of tags; 0 disables the check
}

// NewWeightGate builds a weight gate. Zero for either bound disables that particular check.
func NewWeightGate(maxBytes, maxTags int) *WeightGate {
	return &WeightGate{maxBytes: maxBytes, maxTags: maxTags}
}

// RejectEvent rejects an event that exceeds the configured tag-count or size caps.
func (w *WeightGate) RejectEvent(_ context.Context, event *nostr.Event) (reject bool, msg string) {
	if w.maxTags > 0 && len(event.Tags) > w.maxTags {
		return true, fmt.Sprintf("blocked: too many tags (%d, max %d)", len(event.Tags), w.maxTags)
	}
	if w.maxBytes > 0 {
		if size := eventSize(event); size > w.maxBytes {
			return true, fmt.Sprintf("blocked: event too large (%d bytes, max %d)", size, w.maxBytes)
		}
	}
	return false, ""
}

// eventSize approximates the stored size of an event: its content plus every tag string (with a
// byte per element for the delimiter). This bounds the dominant contributors to on-disk size
// without a full JSON re-serialization on every admission.
func eventSize(event *nostr.Event) int {
	n := len(event.Content)
	for _, tag := range event.Tags {
		for _, s := range tag {
			n += len(s) + 1
		}
	}
	return n
}
