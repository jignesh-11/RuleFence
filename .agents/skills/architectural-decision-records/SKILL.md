---
name: architectural-decision-records
description: Record durable architecture decisions and preserve ADR history.
---

# Architectural Decision Records

Read all repository ADRs and identify the accepted, non-superseded decisions before designing a change. Create a new ADR only for a durable decision that affects future work beyond the current change.

Accepted ADRs are immutable. Replace a decision by adding a new ADR with `Supersedes:`; never edit the earlier accepted ADR. The change-local `adr.md` is a review manifest, not the full ADR.
