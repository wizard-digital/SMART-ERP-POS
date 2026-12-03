# PROOF — Transfer dispatch lines integrity

Dispatch workspace never confirms blank lines; getById LEFT JOINs lots; server rejects empty dispatch; UI blocks Confirm + shows integrity banner

Proven at: 2026-12-02T03:47:51.117Z

- PASS `LEFT_JOIN_LOTS`: getById uses LEFT JOIN product_lots so lines are not dropped
- PASS `SERVER_NO_EMPTY_DISPATCH`: dispatchTransfer rejects empty / fully dispatched lines
- PASS `UI_BLOCK_CONFIRM`: Confirm dispatch disabled + toast when lines missing
- PASS `ACTIONABLE_SSOT`: hasActionableFulfillQty + nextActionableFulfillStages SSOT
