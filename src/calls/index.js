import { DemoProvider } from './demo-provider.js';
import { BolnaProvider } from './bolna-provider.js';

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
  return new DemoProvider();
}

export { DemoProvider, BolnaProvider };
