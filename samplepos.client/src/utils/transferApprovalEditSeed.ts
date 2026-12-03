/**
 * Approval workspace edit seeding — only re-hydrate when the server/UoM seed key changes.
 * Prevents wiping Reason / Approved Qty on every React render (e.g. unstable Map identity).
 */

export function buildTransferApprovalEditSeedKey(parts: {
  transferId: string;
  stage: string;
  lineSeedKey: string;
  uomSeedKey: string;
}): string {
  return `${parts.transferId}|${parts.stage}|${parts.lineSeedKey}|${parts.uomSeedKey}`;
}

export function shouldReseedTransferEdits(
  previousKey: string,
  nextKey: string,
): boolean {
  return previousKey !== nextKey;
}
