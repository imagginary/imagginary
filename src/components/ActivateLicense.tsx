import React, { useState, useCallback } from 'react';
import { X, Loader2, CheckCircle, AlertCircle, Star, Zap, ExternalLink } from 'lucide-react';
import { License } from '../types';
import { licenseService, creditCost, PLANS, ROLLOVER_MONTHS } from '../services/LicenseService';
import type { TopupPack } from '../services/LicenseService';
import { TOPUPS, VOICE_CLONING } from '../../supabase/functions/_shared/pricing';
import { useCredits } from '../hooks/useCredits';
import CreditUsageBar from './CreditUsageBar';

interface ActivateLicenseProps {
  currentLicense: License | null;
  onLicenseChange: () => void;
  onClose: () => void;
  onOpenPrivacy: () => void;
}

const n = (value: number) => value.toLocaleString('en-US');
const perMonth = (annualUsd: number) => (annualUsd / 12).toFixed(2);
const clips = (tier: 'pro' | 'studio') => Math.floor(PLANS[tier].monthlyCredits / creditCost('motion'));

/** Opens a checkout page and returns the reason if it could not. */
async function checkout(item: Parameters<typeof licenseService.openCheckout>[0]): Promise<string | null> {
  const result = await licenseService.openCheckout(item);
  return result.success ? null : result.error ?? 'The checkout page could not be opened';
}

function TierBadge({ tier }: { tier: 'pro' | 'studio' }) {
  return tier === 'studio' ? (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold tracking-widest uppercase bg-violet-900/40 text-violet-300 border border-violet-700/40">
      <Star className="w-2.5 h-2.5" /> Studio
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold tracking-widest uppercase bg-imagginary-900/40 text-imagginary-300 border border-imagginary-700/40">
      <Zap className="w-2.5 h-2.5" /> Pro
    </span>
  );
}

function CommunityView({ onLicenseChange, onClose, onOpenPrivacy }: Omit<ActivateLicenseProps, 'currentLicense'>) {
  const [key, setKey] = useState('');
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');

  const handleActivate = useCallback(async () => {
    setError(null);
    setValidating(true);
    const result = await licenseService.validate(key);
    setValidating(false);
    if (result.valid) {
      onLicenseChange();
      onClose();
    } else {
      setError(result.error ?? 'Invalid key.');
    }
  }, [key, onLicenseChange, onClose]);

  return (
    <div className="p-6 space-y-5">
      <div>
        <p className="text-base font-bold text-gray-100">Unlock Pro Features</p>
        <p className="text-xs text-gray-500 mt-1">
          Motion generation, voice synthesis, pose engine, revision history, and more.
        </p>
      </div>

      {/* Billing cycle toggle */}
      <div className="flex items-center gap-3 justify-center">
        <button
          onClick={() => setBillingCycle('monthly')}
          className={`px-4 py-1.5 rounded-full text-sm transition-colors ${
            billingCycle === 'monthly'
              ? 'bg-imagginary-500 text-black font-medium'
              : 'text-gray-500 hover:text-gray-300'
          }`}
        >
          Monthly
        </button>
        <button
          onClick={() => setBillingCycle('annual')}
          className={`px-4 py-1.5 rounded-full text-sm transition-colors ${
            billingCycle === 'annual'
              ? 'bg-imagginary-500 text-black font-medium'
              : 'text-gray-500 hover:text-gray-300'
          }`}
        >
          Annual
          <span className="ml-1.5 text-xs bg-green-900/60 text-green-400 px-1.5 py-0.5 rounded">
            Save 17%
          </span>
        </button>
      </div>

      {/* Pricing cards */}
      <div className="grid grid-cols-2 gap-3">
        {/* Pro */}
        <div
          className="rounded-xl border border-imagginary-800/50 bg-imagginary-950/30 p-4 flex flex-col gap-3 cursor-pointer hover:border-imagginary-600 transition-colors"
          onClick={async () => setError(await checkout(billingCycle === 'annual' ? 'pro_annual' : 'pro'))}
        >
          <div>
            <div className="flex items-center gap-1.5 mb-1">
              <Zap className="w-3.5 h-3.5 text-imagginary-400" />
              <span className="text-xs font-bold text-imagginary-300 uppercase tracking-wide">Pro</span>
            </div>
            {billingCycle === 'monthly' ? (
              <p className="text-xl font-bold text-gray-100">
                ${PLANS.pro.monthlyUsd}<span className="text-sm font-normal text-gray-500">/mo</span>
              </p>
            ) : (
              <div>
                <p className="text-xl font-bold text-gray-100">
                  ${perMonth(PLANS.pro.annualUsd)}<span className="text-sm font-normal text-gray-500">/mo</span>
                </p>
                <p className="text-xs text-gray-600 mt-0.5">billed ${PLANS.pro.annualUsd}/yr</p>
              </div>
            )}
          </div>
          <ul className="space-y-1 text-[11px] text-gray-400">
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-imagginary-500 shrink-0 mt-px" />{n(PLANS.pro.monthlyCredits)} credits/month — that is {n(PLANS.pro.monthlyCredits)} panels or {clips('pro')} motion clips</li>
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-imagginary-500 shrink-0 mt-px" />Unused credits roll over up to {ROLLOVER_MONTHS} months</li>
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-imagginary-500 shrink-0 mt-px" />Character-consistent panels + region edits</li>
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-imagginary-500 shrink-0 mt-px" />Lip sync + motion clips</li>
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-imagginary-500 shrink-0 mt-px" />Style Vault Pro styles</li>
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-imagginary-500 shrink-0 mt-px" />Pose Engine + Voice Layer</li>
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-imagginary-500 shrink-0 mt-px" />PDF + FCPXML export</li>
          </ul>
          <button
            className="mt-auto flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-lg text-xs font-semibold bg-imagginary-600 hover:bg-imagginary-500 text-black transition-colors"
          >
            <ExternalLink className="w-3 h-3" />
            Upgrade to Pro
          </button>
        </div>

        {/* Studio */}
        <div
          className="rounded-xl border border-violet-800/50 bg-violet-950/20 p-4 flex flex-col gap-3 cursor-pointer hover:border-violet-600 transition-colors"
          onClick={async () => setError(await checkout(billingCycle === 'annual' ? 'studio_annual' : 'studio'))}
        >
          <div>
            <div className="flex items-center gap-1.5 mb-1">
              <Star className="w-3.5 h-3.5 text-violet-400" />
              <span className="text-xs font-bold text-violet-300 uppercase tracking-wide">Studio</span>
            </div>
            {billingCycle === 'monthly' ? (
              <p className="text-xl font-bold text-gray-100">
                ${PLANS.studio.monthlyUsd}<span className="text-sm font-normal text-gray-500">/mo</span>
              </p>
            ) : (
              <div>
                <p className="text-xl font-bold text-gray-100">
                  ${perMonth(PLANS.studio.annualUsd)}<span className="text-sm font-normal text-gray-500">/mo</span>
                </p>
                <p className="text-xs text-gray-600 mt-0.5">billed ${PLANS.studio.annualUsd}/yr</p>
              </div>
            )}
          </div>
          <ul className="space-y-1 text-[11px] text-gray-400">
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-violet-500 shrink-0 mt-px" />Everything in Pro</li>
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-violet-500 shrink-0 mt-px" />{n(PLANS.studio.monthlyCredits)} credits/month — that is {n(PLANS.studio.monthlyCredits)} panels or {clips('studio')} motion clips</li>
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-violet-500 shrink-0 mt-px" />Shared Studio collaboration</li>
            {VOICE_CLONING && <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-violet-500 shrink-0 mt-px" />Custom voice cloning</li>}
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-violet-500 shrink-0 mt-px" />Broadcast resolution (1536×864)</li>
            <li className="flex items-start gap-1.5"><CheckCircle className="w-3 h-3 text-violet-500 shrink-0 mt-px" />Train your own styles, {PLANS.studio.loraRuns} a month</li>
          </ul>
          <button
            className="mt-auto flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-lg text-xs font-semibold bg-violet-700 hover:bg-violet-600 text-white transition-colors"
          >
            <ExternalLink className="w-3 h-3" />
            Upgrade to Studio
          </button>
        </div>
      </div>
      <p className="text-[11px] text-gray-500 text-center">
        Pro and Studio are only for people who are 18 or older.{' · '}
        <button onClick={onOpenPrivacy} className="underline hover:text-gray-300">Your work and privacy</button>
      </p>

      {/* Divider */}
      <div className="flex items-center gap-3">
        <div className="flex-1 h-px bg-gray-800" />
        <span className="text-[11px] text-gray-600">Already purchased?</span>
        <div className="flex-1 h-px bg-gray-800" />
      </div>

      {/* Key input */}
      <div className="space-y-2">
        <input
          type="text"
          value={key}
          onChange={(e) => { setKey(e.target.value); setError(null); }}
          onKeyDown={(e) => e.key === 'Enter' && !validating && key.trim() && handleActivate()}
          placeholder="Paste your license key (lk_live_…)"
          className="w-full bg-gray-900 border border-gray-700 focus:border-imagginary-500 rounded-lg px-3 py-2.5 text-sm text-gray-100 placeholder-gray-600 outline-none transition-colors font-mono"
        />

        {error && (
          <div className="flex items-start gap-2 text-xs text-red-400">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-px" />
            {error}
          </div>
        )}

        <button
          onClick={handleActivate}
          disabled={!key.trim() || validating}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold bg-gray-800 hover:bg-gray-700 text-gray-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors border border-gray-700"
        >
          {validating ? (
            <><Loader2 className="w-4 h-4 animate-spin" /> Validating…</>
          ) : (
            'Activate'
          )}
        </button>

        <p className="text-[10px] text-gray-700 text-center">
          After payment, Dodo Payments will email you a license key
        </p>
      </div>
    </div>
  );
}

function ActivatedView({ license, onLicenseChange, onClose }: {
  license: License;
  onLicenseChange: () => void;
  onClose: () => void;
}) {
  const [deactivating, setDeactivating] = useState(false);
  const [showTopup, setShowTopup] = useState(false);
  const [topupCode, setTopupCode] = useState('');
  const [topupLoading, setTopupLoading] = useState(false);
  const [topupResult, setTopupResult] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  const tier = license.tier === 'studio' ? 'studio' : 'pro';
  const balance = useCredits();
  const subCredits = balance.subscriptionCredits;
  const topUpCredits = balance.topUpCredits;
  const daysUntilNext = licenseService.getDaysUntilNextCredit();
  const monthlyPool = PLANS[tier].monthlyCredits;

  const handleDeactivate = useCallback(async () => {
    setDeactivating(true);
    await licenseService.deactivate();
    onLicenseChange();
    onClose();
  }, [onLicenseChange, onClose]);

  const handleRedeemTopup = useCallback(async () => {
    setTopupLoading(true);
    setTopupResult(null);
    const result = await licenseService.redeemTopup(topupCode.trim());
    if (result.success) {
      setTopupResult(`✓ ${n(result.credits ?? 0)} credits added to your account`);
      setTopupCode('');
    } else {
      setTopupResult(`✗ ${result.error}`);
    }
    setTopupLoading(false);
  }, [topupCode]);

  return (
    <div className="p-6 space-y-5">
      <div className="flex flex-col items-center text-center gap-3 py-4">
        <CheckCircle className="w-10 h-10 text-green-400" />
        <div>
          <p className="text-sm font-bold text-gray-100 mb-2">License Active</p>
          <TierBadge tier={tier} />
        </div>
        <p className="text-xs text-gray-500">{license.email}</p>
      </div>

      <div className="text-xs text-gray-400 bg-gray-800/50 rounded-lg p-3 mb-4">
        <p className="text-amber-400 font-medium mb-1">✦ Cloud generation is active</p>
        <p>Panels, edits, motion and lip sync now run in the cloud, with nothing to install. If a job fails, its credits come back.</p>
      </div>

      {/* Credit balance */}
      <div className="border-t border-gray-800 pt-3 space-y-3">
        <div className="space-y-1">
          <div className="flex justify-between text-[10px]">
            <span className="text-gray-400">
              {n(subCredits)} plan{topUpCredits > 0 ? ` + ${n(topUpCredits)} top-up = ${n(subCredits + topUpCredits)}` : ''} credits
            </span>
            <span className="text-gray-600">+{n(monthlyPool)}{daysUntilNext !== null ? ` in ${daysUntilNext}d` : ' every month'}</span>
          </div>
          <CreditUsageBar showCosts={false} />
        </div>

        {/* Buy more credits */}
        <div className="space-y-2 pt-3 border-t border-gray-800">
          <p className="text-[10px] text-gray-500 font-medium uppercase tracking-wide">Buy more credits</p>
          <div className="grid grid-cols-3 gap-2">
            {(Object.keys(TOPUPS) as TopupPack[]).map((pack) => (
              <button
                key={pack}
                onClick={async () => setCheckoutError(await checkout(pack))}
                className="flex flex-col items-center gap-1 py-2.5 px-2 bg-gray-800 hover:bg-gray-700 border border-gray-700 hover:border-gray-600 rounded-lg transition-colors"
              >
                <span className="text-xs font-medium text-gray-200">{n(TOPUPS[pack].credits)}</span>
                <span className="text-[9px] text-gray-500">credits</span>
                <span className="text-[10px] text-amber-400 font-medium">${TOPUPS[pack].usd}</span>
              </button>
            ))}
          </div>
          <p className="text-[9px] text-gray-700">Top-up credits never expire. After buying, enter the code you get by email below.</p>
        </div>

        {checkoutError && <p className="text-[10px] text-red-400">{checkoutError}</p>}

        {/* Top-up redemption */}
        <div>
          <button
            onClick={() => setShowTopup(!showTopup)}
            className="text-xs text-gray-600 hover:text-gray-400 underline"
          >
            {showTopup ? 'Hide' : 'Redeem top-up code'}
          </button>

          {showTopup && (
            <div className="space-y-2 pt-2">
              <input
                value={topupCode}
                onChange={(e) => setTopupCode(e.target.value)}
                placeholder="Paste your top-up code"
                className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-1.5 text-xs text-gray-300 focus:outline-none focus:border-gray-500"
              />
              <button
                onClick={handleRedeemTopup}
                disabled={!topupCode.trim() || topupLoading}
                className="w-full py-1.5 bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs rounded transition-colors disabled:opacity-50"
              >
                {topupLoading ? 'Validating…' : 'Redeem'}
              </button>
              {topupResult && (
                <p className={`text-[10px] ${topupResult.startsWith('✓') ? 'text-green-500' : 'text-red-400'}`}>
                  {topupResult}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {license?.tier === 'pro' && (
        <div className="border border-violet-500/30 rounded-xl p-4 bg-violet-500/5">
          <div className="flex items-center gap-2 mb-2">
            <span className="text-violet-400 font-semibold text-sm">✦ Upgrade to Studio</span>
            <span className="text-xs bg-violet-500/20 text-violet-300 px-2 py-0.5 rounded-full">${PLANS.studio.monthlyUsd}/mo</span>
          </div>
          <ul className="text-xs text-gray-400 space-y-1 mb-3">
            <li>· {n(PLANS.studio.monthlyCredits)} credits/month ({PLANS.studio.monthlyCredits / PLANS.pro.monthlyCredits}× more than Pro)</li>
            <li>· Shared Studio — real-time collaboration</li>
            {VOICE_CLONING && <li>· Custom voice cloning</li>}
            <li>· Broadcast resolution (1536×864)</li>
            <li>· Train your own styles, {PLANS.studio.loraRuns} a month</li>
          </ul>
          <button
            onClick={async () => setCheckoutError(await checkout('studio'))}
            className="w-full py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-medium transition-colors"
          >
            Upgrade to Studio →
          </button>
        </div>
      )}

      <div className="space-y-2">
        <button
          onClick={() => licenseService.openCustomerPortal()}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700 transition-colors"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Manage Subscription →
        </button>

        <button
          onClick={handleDeactivate}
          disabled={deactivating}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-medium text-gray-600 hover:text-red-400 disabled:opacity-40 transition-colors"
        >
          {deactivating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
          {deactivating ? 'Deactivating…' : 'Deactivate on this machine'}
        </button>
      </div>
    </div>
  );
}

export default function ActivateLicense({ currentLicense, onLicenseChange, onClose, onOpenPrivacy }: ActivateLicenseProps) {
  const isActivated = currentLicense !== null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-gray-950 border border-gray-800 rounded-xl shadow-2xl w-full max-w-md mx-4 flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky header — always visible regardless of scroll position */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-800 flex-shrink-0">
          <div className="flex items-center gap-2">
            {isActivated && currentLicense.tier !== 'community' ? (
              <TierBadge tier={currentLicense.tier === 'studio' ? 'studio' : 'pro'} />
            ) : (
              <span className="text-sm font-semibold text-gray-100">Imagginary Pro</span>
            )}
          </div>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300 transition-colors">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable content area */}
        <div className="overflow-y-auto flex-1">
          {isActivated ? (
            <ActivatedView
              license={currentLicense}
              onLicenseChange={onLicenseChange}
              onClose={onClose}
            />
          ) : (
            <CommunityView onLicenseChange={onLicenseChange} onClose={onClose} onOpenPrivacy={onOpenPrivacy} />
          )}
        </div>
      </div>
    </div>
  );
}
