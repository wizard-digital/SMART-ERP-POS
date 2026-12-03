# Transfer multi-UoM SSOT

Passed: **true**

- PASS `MIG_652`: Migration 652 adds transfer line UoM snapshot columns
- PASS `SCHEMA_VER`: CURRENT_SCHEMA_VERSION >= 652 (UoM columns)
- PASS `TYPE_SSOT`: StoreTransferLine documents base qty + entry UoM
- PASS `REPO_INSERT`: Repository persists UoM snapshot on insert
- PASS `ROUTE_DTO`: Create route accepts UoM snapshot; quantity is base
- PASS `PICKER_BASE`: Picker converts entry→base before emit and snapshots UoM
- PASS `CREATE_PAYLOAD`: Create payload forwards UoM snapshot
- PASS `CLIENT_CREATE_TYPES`: Create field parity route↔api + hook derives api type (no qty-only hole)
- PASS `APPROVE_FREEZE`: Approve seeds from line snapshot; Requested columns ignore Approved UoM edits
- PASS `DETAIL_ENTRY`: Detail drawer shows entry UoM quantities
- PASS `PDF_ENTRY`: PDF body has UoM column + entry qty display
- PASS `DECIMAL_SSOT`: Shared Decimal helpers are SSOT for base↔entry
- PASS `MATH_BASE`: 2 BOX×24 = 48 base (got 48)
- PASS `MATH_DISPLAY`: 48 base ÷ 24 = 2 BOX
- PASS `MATH_LABEL`: formatBaseQtyInEntryUom labels BOX
