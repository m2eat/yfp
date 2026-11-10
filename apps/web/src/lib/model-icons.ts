/**
 * LobeHub's brand icons and its rules for telling which brand a model id or provider belongs to. Loaded lazily: the
 * mappings reference a few hundred SVG icons, which only pages that show models need.
 */
import { modelMappings } from '@lobehub/icons/es/features/modelConfig.js';
import { providerMappings } from '@lobehub/icons/es/features/providerConfig.js';
import type { ComponentType, CSSProperties } from 'react';

export type BrandIcon = ComponentType<{ size?: number | string; className?: string; style?: CSSProperties }>;

type Mapping = { Icon: BrandIcon & { Color?: BrandIcon }; keywords: string[] };

/** models.dev provider ids LobeHub knows under another name. */
const providerAliases: Record<string, string> = {
  'amazon-bedrock': 'bedrock',
  'azure-openai': 'azure',
  'google-vertex': 'vertexai',
  'google-vertex-anthropic': 'vertexai',
  siliconflow: 'siliconcloud',
  zai: 'zhipu',
  'zai-coding-plan': 'glmcodingplan',
  'kimi-for-coding': 'kimicodingplan',
  'github-models': 'github',
};

/** Providers named in Chinese, or known by their API host, mapped to LobeHub's provider keyword. */
const providerHints: Array<[RegExp, string]> = [
  [/火山|豆包|volces\.com|volcengine/i, 'volcengine'],
  [/百炼|通义|dashscope|aliyuncs\.com/i, 'bailian'],
  [/智谱|bigmodel\.cn/i, 'zhipu'],
  [/月之暗面|moonshot\.(cn|ai)/i, 'moonshot'],
  [/深度求索|deepseek\.com/i, 'deepseek'],
  [/混元|腾讯/i, 'hunyuan'],
  [/文心|千帆|baidubce\.com/i, 'wenxin'],
  [/硅基|siliconflow/i, 'siliconcloud'],
  [/阶跃|stepfun/i, 'stepfun'],
  [/minimax|minimaxi\.com/i, 'minimax'],
  [/openrouter\.ai/i, 'openrouter'],
  [/api\.openai\.com/i, 'openai'],
  [/anthropic\.com/i, 'anthropic'],
  [/googleapis\.com/i, 'google'],
  [/api\.x\.ai/i, 'xai'],
];

const modelRules = (modelMappings as unknown as Mapping[]).map(mapping => ({
  Icon: mapping.Icon,
  patterns: mapping.keywords.map(keyword => new RegExp(keyword, 'i')),
}));

const providerIcons = new Map<string, Mapping['Icon']>();
for (const mapping of providerMappings as unknown as Mapping[]) {
  for (const keyword of mapping.keywords) {
    const key = keyword.toLowerCase();
    if (!providerIcons.has(key)) providerIcons.set(key, mapping.Icon);
  }
}

/** The coloured variant when the brand has one, else the single-colour mark that follows the text colour. */
function variant(Icon: Mapping['Icon']): BrandIcon {
  return Icon.Color ?? Icon;
}

export function modelIcon(modelId: string): BrandIcon | null {
  const id = modelId.toLowerCase();
  const rule = modelRules.find(candidate => candidate.patterns.some(pattern => pattern.test(id)));
  return rule ? variant(rule.Icon) : null;
}

/** Spellings of a provider id or name to try against LobeHub's exact-match provider keywords. */
function providerKeys(value: string): string[] {
  const lower = value.trim().toLowerCase();
  if (!lower) return [];
  const regional = lower.replace(/[-_ ]?(cn|china|intl|global)$/, '');
  const keys = [providerAliases[lower], lower, regional, providerAliases[regional]]
    .filter((key): key is string => Boolean(key))
    .flatMap(key => [key, key.replace(/[^a-z0-9]/g, '')]);
  // "moonshotai", "zhipuai", "fireworks-ai": the brand without the trailing "ai".
  return [...new Set([...keys, ...keys.filter(key => /.{3}ai$/.test(key)).map(key => key.replace(/[-_ ]?ai$/, ''))])];
}

/** The first candidate (models.dev id, name, base URL, protocol) that names a brand LobeHub has an icon for. */
export function providerIcon(...candidates: Array<string | null | undefined>): BrandIcon | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const hint = providerHints.find(([pattern]) => pattern.test(candidate))?.[1];
    for (const key of [...providerKeys(candidate), ...(hint ? [hint] : [])]) {
      const Icon = providerIcons.get(key);
      if (Icon) return variant(Icon);
    }
  }
  return null;
}
