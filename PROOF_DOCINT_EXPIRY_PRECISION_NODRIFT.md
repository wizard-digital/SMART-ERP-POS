# PROOF — DocInt expiry auto-pick: inconsistency, precision, no drift

**Verdict: PASS** (39/39 Jest)

## Gates

### Inconsistency
- Conflicting lots → no auto-pick
- Multiple distinct DAY expiries → no silent first-wins
- Identical DAY across split batches → one stable pick

### Precision
- MONTH never invents a calendar day
- Ambiguous DMY never auto-picked
- Draft-GR usable gate rejects MONTH / AMBIGUOUS

### No drift
- `materializeProposedLotDates` idempotent (no duplicate flags; original text preserved)
- Commercial snapshot unchanged by pick
- Tabular rematerialize produces equal lots

## Artifact
`PROOF_GATES_ARTIFACTS/docint-expiry-precision-nodrift-jest.json`
