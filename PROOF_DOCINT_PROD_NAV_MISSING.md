# PROOF — Document Intelligence missing in production

**Verdict:** Deploy **succeeded**, but UI/API wiring was **never committed**, so tenants correctly do not see Doc Intelligence.

## Deploy

| Field | Value |
|---|---|
| Run | https://github.com/wizard-digital/SMART-ERP-POS/actions/runs/49177362993 |
| Conclusion | success |
| SHA | `1443501a` |

## Live SPA fingerprint (`henber.wizarddigital-inv.com`)

Index asset `/assets/index-CTa-M_hp.js` (1,015,808 bytes):

| String | Count |
|---|---|
| `document-intelligence` | **0** |
| `DocumentIntelligence` | **0** |
| `Doc Intelligence` | **0** |
| `partner-transfers` | 6 |
| `Partner Transfers` | 1 |

Partner Transfers is live (matches Bina screenshot). Doc Intelligence is absent from the shipped SPA.

## Root cause

These files were modified locally but **not** in the DocInt commits:

- `samplepos.client/src/App.tsx` — route
- `samplepos.client/src/components/inventory/inventoryNavConfig.ts` — **Doc Intelligence** tab
- `samplepos.client/src/pages/inventory/PurchaseOrdersPage.tsx` — Import supplier documents
- `SamplePOS.Server/src/server.ts` — `/api/document-intelligence` mount + worker

Module code (`DocumentIntelligencePage`, server module) was committed; navigation and mount were not.
