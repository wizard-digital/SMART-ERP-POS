# Transfer dispatch/receive UoM integrity

Passed: **true**

- PASS `ACTION_QTY_TO_BASE`: Shared actionQtyToBase converts entry display → base
- PASS `BUILD_ALL_STAGES`: buildPayload converts on approve AND dispatch/receive
- PASS `NO_STAGE_BYPASS`: No approve-only conversion ternary that skips dispatch/receive
- PASS `PARTIAL_RECEIVE_NO_AUTO_DAMAGE`: Under-receive does not auto-quarantine remainder to DAMAGE
- PASS `MATH_PKT`: 1 PKT → 10 base
- PASS `MATH_DISPLAY`: 10 base → 1 PKT; 1 base → 0.1 PKT (explains the bug symptom)
