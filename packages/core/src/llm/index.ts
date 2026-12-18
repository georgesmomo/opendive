/** LLM provider layer: router, presets, discovery, error classification, call settings, fallback. */
export { createLlmRouter } from './router';
export type {
  LlmRouterApi,
  LlmRouterOptions,
  ModelListing,
  ModelListSource,
  RoleTestResult,
  TestConnectionOptions,
} from './router';
export { callSettings } from './call-settings';
export type { CallSettings, CallSettingsOptions, SdkReasoning } from './call-settings';
export { PRESETS, getPreset, isChatKind } from './presets';
export { classifyError, LlmError, shouldFallback, extractProviderMessage } from './errors';
export type { ClassifyContext, LlmErrorCode, LlmErrorInit } from './errors';
export { withFallback } from './fallback';
export type { FallbackEvent, FallbackOptions, ModelSource } from './fallback';
export { inferCapabilities, mergeCapabilities, isIrrelevantModel } from './capabilities';
export {
  checkRoleBindings,
  defaultModelFor,
  defaultRolesFor,
  describeIssue,
  isChatRole,
  MODEL_ROLES,
  preferredModels,
  profileModel,
  rankForRole,
  roleFit,
} from './model-catalog';
export type { ChatRole, FitReason, ModelFamily, ModelFlags, ModelProfile, ModelRole, RankedModel, RoleBindingIssue, RoleFit, RoleFitResult } from './model-catalog';
export { computeCost, lookupStaticPricing, STATIC_PRICING } from './pricing';
export type { Pricing } from './pricing';
export {
  discoverModels,
  ModelListingUnsupported,
  parseAnthropicModels,
  parseGoogleModels,
  parseLmStudioModels,
  parseOllamaTags,
  parseOpenAiStyleModels,
  parseOpenRouterModels,
} from './discovery';
