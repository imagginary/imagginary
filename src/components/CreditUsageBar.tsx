import React from 'react';
import { licenseService, ROLLOVER_MONTHS } from '../services/LicenseService';
import { useCredits } from '../hooks/useCredits';
import { FEATURES, VOICE_CLONING } from '../../supabase/functions/_shared/pricing';
import type { Feature } from '../../supabase/functions/_shared/pricing';

const SHOWN: Feature[] = ['panel', 'character_panel', 'best_panel', 'inpaint', 'pose', 'motion', 'motion_transfer', 'lipsync', 'motion_premium', 'voice', 'lora'];

interface Props {
  showCosts?: boolean;
}

/** What is left of the monthly credits, plus top-ups. */
export default function CreditUsageBar({ showCosts = false }: Props) {
  const { subscriptionCredits, topUpCredits, tier } = useCredits();
  if (tier === 'community') return null;

  const monthly = licenseService.getMonthlyCredits();
  // Rolled-over credits can make the balance larger than one month's worth.
  const total = Math.max(monthly, subscriptionCredits) + topUpCredits;
  const width = (credits: number) => `${total > 0 ? Math.min(100, (credits / total) * 100) : 0}%`;
  const share = monthly > 0 ? subscriptionCredits / monthly : 0;
  const color = share > 0.5 ? 'bg-green-500' : share > 0.2 ? 'bg-amber-500' : 'bg-red-500';
  const n = (credits: number) => credits.toLocaleString('en-US');

  return (
    <div className="space-y-2">
      <div className="w-full bg-gray-800 rounded-full h-1.5 overflow-hidden flex">
        <div className={`${color} h-full transition-all`} style={{ width: width(subscriptionCredits) }} title={`${n(subscriptionCredits)} plan credits left`} />
        {topUpCredits > 0 && (
          <div className="bg-violet-500 h-full transition-all" style={{ width: width(topUpCredits) }} title={`${n(topUpCredits)} top-up credits left`} />
        )}
      </div>
      <p className="text-[9px] text-gray-600">
        {n(subscriptionCredits + topUpCredits)} credits left
        {topUpCredits > 0 && <span className="text-violet-400/70"> · {n(topUpCredits)} from top-ups</span>}
        {` · +${n(monthly)} every month, unused ones roll over up to ${ROLLOVER_MONTHS} months`}
      </p>
      {showCosts && (
        <div className="space-y-1 pt-1">
          <p className="text-[9px] text-gray-600 font-medium uppercase tracking-wide">What things cost</p>
          {SHOWN.filter((f) => (f !== 'lora' || tier === 'studio') && (f !== 'voice' || VOICE_CLONING)).map((f) => {
            const { label, credits, unit } = FEATURES[f];
            return (
              <div key={f} className="flex justify-between text-[9px]">
                <span className="text-gray-600">{label}</span>
                <span className="text-gray-500">{credits} {credits === 1 ? 'credit' : 'credits'} per {unit}</span>
              </div>
            );
          })}
          <p className="text-[9px] text-gray-600 pt-1">Everything drawn on your own computer is free.</p>
        </div>
      )}
    </div>
  );
}
