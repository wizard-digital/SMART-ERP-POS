# Transfer UoM never Base

Passed: **true**

- PASS `SSOT_HELPER`: Shared entryUomSsot rejects vague Base labels
- PASS `MIG_653`: Migration 653 backfills + NOT NULL + check constraint
- PASS `SCHEMA_653`: CURRENT_SCHEMA_VERSION >= 653
- PASS `POSTCOND`: Postcondition verifies UoM integrity constraint
- PASS `REPO_RESOLVE`: Repository resolves + persists real UoM; SELECT never returns blank
- PASS `PDF_CANON`: PDF uses canonical UoM column
- PASS `SELECTOR_NO_BASE_EMIT`: UomSelector never emits Base UoM string
- PASS `PICKER_CANON`: Picker canonicalizes UoM on select and emit
- PASS `RUNTIME`: Runtime canonicalize maps Base→PCS, keeps BOX
