import { License, LicenseTier, CreditBalance } from '../types';
import { PLANS, ROLLOVER_MONTHS, creditCost } from '../../supabase/functions/_shared/pricing';
import type { Feature, TopupPack } from '../../supabase/functions/_shared/pricing';

const VALIDATION_INTERVAL = 24 * 60 * 60 * 1000;
const OFFLINE_GRACE = 7 * 24 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
/** Coming back to the app asks for the balance at most this often. */
const BALANCE_INTERVAL = 15 * 1000;

export type { Feature, TopupPack };
export { creditCost, PLANS, ROLLOVER_MONTHS };

type Credits = Omit<CreditBalance, 'tier'>;
const NO_CREDITS: Credits = { subscriptionCredits: 0, topUpCredits: 0, nextCreditAt: null, loraRunsUsed: 0, loraRunsLimit: 0 };

/**
 * The licence and the credit balance.
 *
 * Credits live on the server: it takes them when a job starts and gives them back if the
 * job fails. This class only keeps the last known balance, for display and for quick
 * "can I afford this?" checks. The main process pushes a new balance after every job.
 */
class LicenseService {
  private license: License | null = null;
  private credits: Credits = NO_CREDITS;
  private loading: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  private askedAt = 0;

  load(): Promise<void> {
    this.loading ??= this.doLoad();
    return this.loading;
  }

  private async doLoad(): Promise<void> {
    window.electronAPI?.onCreditsChanged?.((credits) => this.setCredits(credits));
    // Credits are bought in the browser, so the balance may be new when the user comes back from there.
    window.addEventListener('focus', () => {
      if (this.license && Date.now() - this.askedAt > BALANCE_INTERVAL) void this.refreshCredits();
    });
    try {
      this.license = (await window.electronAPI?.getLicense?.()) ?? null;
      this.notify();
      if (!this.license) return;
      // Neither call may hold up the first screen: they need the network.
      this.refreshCredits();
      this.revalidateIfDue();
    } catch {
      this.license = null;
    }
  }

  /** Calls `listener` whenever the licence or the balance changes. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(): void { this.listeners.forEach((l) => l()); }

  private setCredits(credits: Partial<Credits>): void {
    this.credits = { ...NO_CREDITS, ...credits };
    this.notify();
  }

  /** Asks the server for the balance. Offline, the last known one is used. */
  async refreshCredits(): Promise<void> {
    this.askedAt = Date.now();
    try {
      const credits = await window.electronAPI?.getCredits?.();
      if (credits) this.setCredits(credits);
    } catch { /* offline — keep the last known balance */ }
  }

  private async revalidateIfDue(): Promise<void> {
    const license = this.license;
    if (!license) return;
    const age = Date.now() - (license.lastValidatedAt ?? 0);
    if (age < VALIDATION_INTERVAL) return;

    const result = await window.electronAPI?.validateLicense?.(license.key).catch(() => null);
    if (result?.valid) {
      this.license = (await window.electronAPI?.getLicense?.()) ?? license;
      this.notify();
      return;
    }
    // Only a clear "no" from the payment provider ends a plan. A server or network
    // problem does not, until it has lasted a week.
    if (result?.rejected || age > OFFLINE_GRACE) {
      await window.electronAPI?.clearLicense?.();
      this.license = null;
      this.notify();
    }
  }

  async validate(key: string): Promise<{ valid: boolean; error?: string }> {
    const trimmed = key.trim();
    if (!trimmed) return { valid: false, error: 'Please enter a license key.' };
    try {
      const result = await window.electronAPI!.validateLicense(trimmed);
      if (result.valid) {
        this.license = (await window.electronAPI!.getLicense()) ?? null;
        await this.refreshCredits();
      }
      return { valid: result.valid, error: result.error };
    } catch (err) {
      return { valid: false, error: err instanceof Error ? err.message : 'Validation failed.' };
    }
  }

  async deactivate(): Promise<void> {
    await window.electronAPI?.clearLicense?.();
    this.license = null;
    this.setCredits(NO_CREDITS);
  }

  /** Adds a top-up purchase to this account. Each purchase code works once. */
  async redeemTopup(code: string): Promise<{ success: boolean; credits?: number; error?: string }> {
    const result = await window.electronAPI!.redeemTopup(code);
    if (result.success) await this.refreshCredits();
    return result;
  }

  openCheckout(item: 'pro' | 'studio' | 'pro_annual' | 'studio_annual' | TopupPack) {
    return window.electronAPI!.openCheckout(item);
  }

  openCustomerPortal(): void { window.electronAPI!.openCustomerPortal(); }

  getTier(): LicenseTier { return this.license?.tier ?? 'community'; }
  isPro(): boolean { return this.getTier() !== 'community'; }
  isStudio(): boolean { return this.getTier() === 'studio'; }
  getLicense(): License | null { return this.license; }
  getEmail(): string | null { return this.license?.email ?? null; }

  getBalance(): CreditBalance { return { ...this.credits, tier: this.getTier() }; }
  getRemainingCredits(): number { return this.credits.subscriptionCredits + this.credits.topUpCredits; }
  getMonthlyCredits(): number {
    const tier = this.getTier();
    return tier === 'community' ? 0 : PLANS[tier].monthlyCredits;
  }

  /** Quick check before starting a job. The server makes the real decision. */
  hasCredits(cost: number): boolean { return this.isPro() && this.getRemainingCredits() >= cost; }

  /** Days until the next monthly credits, or null when unknown. */
  getDaysUntilNextCredit(): number | null {
    const at = this.credits.nextCreditAt;
    return at ? Math.max(0, Math.ceil((at - Date.now()) / DAY)) : null;
  }
}

export const licenseService = new LicenseService();
