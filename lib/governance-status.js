// Governance writes (propose, vote, execute, withdraw, claim bond) open only
// once the chain has reached GOVERNANCE_V2_BLOCK, where node 0.6.79 installs
// governance v2 on 0x...03. The v1 contract never pays locked ASE back, so the
// site must not send any to it. The switch is driven by the chain height the
// pages fetch from the node: unknown height means closed.
export const GOVERNANCE_V2_BLOCK = 330000;

// Emergency override. Set to true to hide every governance write regardless
// of chain height.
export const GOVERNANCE_FORCE_PAUSE = false;

// Height alone is not enough: if the 0.6.79 rollout slipped past the block,
// v1 would still be live. fetchChainHeight() confirms v2 by calling a method
// only v2 has (getForfeitedBonds) and records it here.
let v2Confirmed = false;
export function setGovernanceV2Confirmed(v) {
  v2Confirmed = v === true;
}
export function governanceV2Confirmed() {
  return v2Confirmed;
}

export function governanceOpen(chainHeight) {
  if (GOVERNANCE_FORCE_PAUSE) return false;
  return v2Confirmed && typeof chainHeight === 'number' && Number.isFinite(chainHeight) && chainHeight >= GOVERNANCE_V2_BLOCK;
}

export const GOVERNANCE_PAUSED_NOTE =
  'Voting and new proposals are paused while the governance contract is upgraded. They reopen at block 330,000 with the network update, around Thu 1 Oct 18:00 UTC. ASE locked for a vote will be withdrawable once voting on that proposal ends.';

export const GOVERNANCE_FORCE_PAUSE_NOTE =
  'Voting and new proposals are paused for maintenance. Check back soon.';

export const GOVERNANCE_HEIGHT_UNKNOWN_NOTE =
  'Could not read the current block height from the network, so voting and new proposals are hidden for now. Reload the page to try again.';

// Note to show while governanceOpen() is false. heightFailed is true when the
// chain height request failed (as opposed to still loading).
export function governancePausedNote(chainHeight, heightFailed) {
  if (GOVERNANCE_FORCE_PAUSE) return GOVERNANCE_FORCE_PAUSE_NOTE;
  if (heightFailed && (chainHeight == null || !Number.isFinite(chainHeight))) return GOVERNANCE_HEIGHT_UNKNOWN_NOTE;
  return GOVERNANCE_PAUSED_NOTE;
}
