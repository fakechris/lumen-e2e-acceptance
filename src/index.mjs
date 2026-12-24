export {
  findBinary,
  findFfmpeg,
  findFfprobe,
  hasFfmpegFilter,
  launchBrowser,
  probeVideoDurationMs,
  probeVideoInfo,
  resolveChromiumExecutable,
  runDoctor,
} from "./browser.mjs";

export {
  DIMENSION_POLICIES,
  THIRTY_SCENARIO_CHECKLIST,
  VALID_DIMENSIONS,
  appendVerifierGapsToContract,
  computeContractHash,
  createContract,
  inferDimensionsFromText,
  inspectGitSubject,
  loadContract,
  saveContract,
  validateContract,
} from "./contract.mjs";

export {
  ALLOWED_ACTIONS,
  ALLOWED_KINDS,
  MATCHERS_BY_KIND,
  VALID_MUTATIONS,
  computeSpecHash,
  generatePlanTemplate,
  loadSpec,
  scanSpecSourceText,
  validateSpec,
} from "./spec-loader.mjs";

export {
  describeLocator,
  executeSpec,
  resolveLocator,
  runRecon,
} from "./recorder.mjs";

export {
  applyProbesToReport,
  runProbes,
} from "./probe.mjs";

export {
  adjudicate,
  computeHistoryDiff,
} from "./gates.mjs";

export {
  buildBlindEvidenceBundle,
  buildBlindVerifierPrompt,
  loadVerifierFile,
  runApiVerifier,
  validateVerifierResult,
  writeBlindVerifierBundle,
} from "./verifier.mjs";

export {
  buildPolishPlan,
  computeZoomCrop,
  detectVideoFreezes,
  encodeRgbaPng,
  mapVideoMsToEditedMs,
  polishRecording,
  remapReportToPolishedTimeline,
  renderFastForwardBadgePng,
} from "./polish.mjs";

export { renderReportHtml } from "./report-html.mjs";

export {
  LIVE_STAGES,
  LiveProgressTracker,
  isLiveEnabled,
  renderLiveReportHtml,
  startLiveServer,
} from "./live.mjs";
