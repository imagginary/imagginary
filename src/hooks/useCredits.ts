import { useEffect, useReducer } from 'react';
import { licenseService } from '../services/LicenseService';

/** Re-renders the component when the licence or the credit balance changes. */
export function useCredits() {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => licenseService.subscribe(rerender), []);
  return licenseService.getBalance();
}
