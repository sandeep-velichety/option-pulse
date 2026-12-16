export { kellySizer } from "./kelly.js";
export type { SizerOutput } from "./kelly.js";
export { riskGate } from "./gate.js";
export type { PortfolioState, GateConfig } from "./types.js";
export { DEFAULT_GATE_CONFIG } from "./types.js";
export { evaluateExit, DEFAULT_EXIT_CONFIG } from "./exit.js";
export type { ExitReason, ExitConfig, ExitInput, ExitDecision } from "./exit.js";
export { managePosition, DEFAULT_MANAGE_CONFIG, STOCK_MANAGE_CONFIG } from "./averaging.js";
export type { ManageReason, ManageConfig, ManageInput, ManageResult } from "./averaging.js";
export { wholeShares } from "./shares.js";
export type { WholeShares } from "./shares.js";

export {
  MAX_POSITION_NAV_FRACTION,
  ASYM_PER_POSITION_NAV_FRACTION,
  ASYM_AGGREGATE_NAV_FRACTION,
  KELLY_FRACTION,
} from "./limits.js";

export { auditPositions, AUDITED_LIMITS, GROSS_EXPOSURE_NOTE_FRACTION } from "./audit.js";
export type { AuditPosition, PositionFinding, AuditResult } from "./audit.js";
