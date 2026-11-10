import { useEffect, useState } from 'react';
import { IconAIStrokedLevel3 } from '@douyinfe/semi-icons';
import type { AssistantModelProvider } from '@yfp/contracts';
import type { BrandIcon } from '@/lib/model-icons';
import './model-icon.css';

type Icons = typeof import('@/lib/model-icons');

let loaded: Icons | null = null;
let loading: Promise<Icons> | null = null;

/** LobeHub's icons, loaded once on first use. */
function useBrandIcons(): Icons | null {
  const [icons, setIcons] = useState(loaded);
  useEffect(() => {
    if (icons) return;
    let current = true;
    loading ??= import('@/lib/model-icons').then(module => (loaded = module));
    loading.then(module => { if (current) setIcons(module); }, () => undefined);
    return () => { current = false; };
  }, [icons]);
  return icons;
}

/** Provider kinds named after a brand; `openai-compatible` says nothing about who serves the models. */
const kindBrands: Partial<Record<AssistantModelProvider, string>> = { openai: 'openai', anthropic: 'anthropic', google: 'google' };

export type ProviderRef = { catalogId?: string | null; name?: string | null; baseUrl?: string | null; kind?: AssistantModelProvider | null };

function providerBrand(icons: Icons, provider: ProviderRef | undefined): BrandIcon | null {
  return provider ? icons.providerIcon(provider.catalogId, provider.name, provider.baseUrl, provider.kind ? kindBrands[provider.kind] : null) : null;
}

function Glyph({ Icon, size, className }: { Icon: BrandIcon | null; size: number; className?: string }) {
  return <span aria-hidden="true" className={`brand-icon${className ? ` ${className}` : ''}`} style={{ width: size, height: size, fontSize: size }}>
    {Icon ? <Icon size={size} /> : <IconAIStrokedLevel3 className="brand-icon__fallback" />}
  </span>;
}

/** The brand of a model, from its id; falls back to its provider's brand, then a generic AI mark. */
export function ModelIcon({ modelId, provider, size = 16, className }: { modelId: string; provider?: ProviderRef; size?: number; className?: string }) {
  const icons = useBrandIcons();
  const Icon = icons ? icons.modelIcon(modelId) ?? providerBrand(icons, provider) : null;
  return <Glyph className={className} Icon={Icon} size={size} />;
}

/** The brand of a model provider, from its models.dev id, its name, its endpoint or its protocol. */
export function ProviderIcon({ provider, size = 16, className }: { provider: ProviderRef; size?: number; className?: string }) {
  const icons = useBrandIcons();
  return <Glyph className={className} Icon={icons ? providerBrand(icons, provider) : null} size={size} />;
}
