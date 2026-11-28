# PROOF: Supplier Airtel Pay-From (LIVE measured)

- Database: `rehearsal_henber`
- Airtel default GL: **1040**
- Centenary: **1031 HENBER MAWANDA**
- Verdict: **PASS**

## Gates (executed, not grepped)
- PASS `G1_SERVER_AIRTEL_DEFAULT_1040`: defaultCreditAccountForMethod(AIRTEL_MONEY)=1040
- PASS `G2_SERVER_MOMO_DEFAULT_1040`: defaultCreditAccountForMethod(MOBILE_MONEY)=1040
- PASS `G3_SERVER_BANK_DEFAULT_103x`: defaultCreditAccountForMethod(BANK_TRANSFER)=1030
- PASS `G4_AIRTEL_IS_MOBILE_MONEY_METHOD`: paymentMethodIsMobileMoney(AIRTEL_MONEY)=true
- PASS `G5_HENBER_HAS_MOMO_BOOK`: momo id=b68061a6-1e46-4018-80c9-96dccce98ff1 gl=1040 name=Mobile Money
- PASS `G6_HENBER_HAS_CENTENARY_OR_1031`: centenary id=0ca18c45-b0cd-4593-a26e-cc4c9456d644 gl=1031 name=HENBER MAWANDA
- PASS `G7_CLIENT_AIRTEL_FILTER_EXCLUDES_1031`: airtelEligibleCodes=["1040"] defaultId=b68061a6-1e46-4018-80c9-96dccce98ff1
- PASS `G8_CLIENT_AIRTEL_DEFAULT_IS_MOMO_NOT_CENTENARY`: pickDefaultPayFromAccount(AIRTEL)=b68061a6-1e46-4018-80c9-96dccce98ff1; centenaryId=0ca18c45-b0cd-4593-a26e-cc4c9456d644
- PASS `G9_CLIENT_METHOD_NEEDS_PAY_FROM`: AIRTEL/MOMO require pay-from; CASH does not
- PASS `G10_SERVER_REJECTS_AIRTEL_PLUS_CENTENARY`: rejected as expected: Airtel/MTN Mobile Money cannot pay from "HENBER MAWANDA" (GL 1031). Select a Mobile Money account (104x), not a bank account.
- PASS `G11_SERVER_AIRTEL_PLUS_MOMO_CREDITS_104x`: credit=1040 book=Mobile Money

## SSOT
- Server: `SamplePOS.Server/src/modules/supplier-payments/supplierPaymentPayFrom.ts`
- Client: `samplepos.client/src/utils/supplierPaymentPayFrom.ts`