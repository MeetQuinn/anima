import type { ApiKeys, ApiKeysRequest } from '@shared/api-keys';
import { apiRequest, jsonInit } from './client';

export const apiKeysKey = ['server', 'api-keys'] as const;
export const fetchApiKeys = (): Promise<ApiKeys> => apiRequest('/api/settings/api-keys');
export const saveApiKeys = (keys: ApiKeysRequest): Promise<ApiKeys> =>
  apiRequest('/api/settings/api-keys', jsonInit('PUT', keys));
