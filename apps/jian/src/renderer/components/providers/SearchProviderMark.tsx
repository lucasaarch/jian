import type { WebSearchProvider } from '../../api/web-search';
import braveLogo from '../../assets/provider-logos/brave-search.svg?no-inline';
import tavilyDarkLogo from '../../assets/provider-logos/tavily-dark.svg?no-inline';
import tavilyLightLogo from '../../assets/provider-logos/tavily-light.svg?no-inline';

export function SearchProviderMark({
  provider,
  size = 24,
}: {
  provider: WebSearchProvider;
  size?: number;
}) {
  if (provider === 'brave') {
    return (
      <img src={braveLogo} alt="" width={size} height={size} className="shrink-0 object-contain" />
    );
  }
  return (
    <>
      <img
        src={tavilyLightLogo}
        alt=""
        width={size}
        height={size}
        className="shrink-0 object-contain dark:hidden"
      />
      <img
        src={tavilyDarkLogo}
        alt=""
        width={size}
        height={size}
        className="hidden shrink-0 object-contain dark:block"
      />
    </>
  );
}
