import type { CredentialsProvider } from './types.js';
import { encryptedYamlProvider } from './encrypted_yaml_provider.js';

const registry: { provider: CredentialsProvider } = { provider: encryptedYamlProvider };

export const getProvider = (): CredentialsProvider => registry.provider;

/**
 * True when the active provider is the built-in encrypted-YAML provider.
 */
export const isDefaultProvider = (): boolean => registry.provider === encryptedYamlProvider;

export const setProvider = ( provider: CredentialsProvider ): void => {
  registry.provider = provider;
};
