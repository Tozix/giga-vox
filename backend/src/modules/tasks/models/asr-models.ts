export const DEFAULT_ASR_MODEL = 'v4_rnnt';

export const V4_ASR_MODELS = [
  'v4_rnnt',
  'v4_ctc',
  'multilingual_v2_rnnt',
] as const;

export const LEGACY_ASR_MODELS = [
  'v3_e2e_rnnt',
  'v3_e2e_ctc',
  'v3_rnnt',
  'v3_ctc',
  'v2_rnnt',
  'v2_ctc',
] as const;

export const SUPPORTED_ASR_MODELS = [
  ...V4_ASR_MODELS,
  ...LEGACY_ASR_MODELS,
] as const;

export type AsrModel = (typeof SUPPORTED_ASR_MODELS)[number];
