import { DemoProvider } from './demo-provider.js';
import { BolnaProvider } from './bolna-provider.js';
import { BrowserDealerProvider } from './browser-dealer-provider.js';

/**
 * Pick the call provider for the resolved mode. config.mode is already 'demo' when
 * MODE=live was requested but keys are missing (see resolveMode in config.js).
 */
export function createProvider(config, env = process.env) {
  if (config.mode === 'live') {
    return new BolnaProvider({
      apiKey: env.BOLNA_API_KEY,
      agentId: env.BOLNA_AGENT_ID,
      fromPhoneNumber: env.BOLNA_FROM_PHONE_NUMBER,
    });
  }
  // Default without keys: dealers can answer on /dealer.html; the rest are simulated.
  if (env.DEALER_CONSOLES === 'off') return new DemoProvider();
  return new BrowserDealerProvider();
}

export { DemoProvider, BolnaProvider, BrowserDealerProvider };
