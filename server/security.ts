export function protectSdkDebugLogging(environment: NodeJS.ProcessEnv = process.env) {
  // The Cerebras SDK logs request headers when DEBUG=true. Its authorization
  // header contains the active API key, so keep that SDK mode disabled.
  if (environment.DEBUG?.toLowerCase() === 'true') environment.DEBUG = 'false';
}
