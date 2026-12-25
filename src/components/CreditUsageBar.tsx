import React from 'react';
import { licenseService, ROLLOVER_MONTHS } from '../services/LicenseService';
import { useCredits } from '../hooks/useCredits';
import { FEATURES, VOICE_CLONING } from '../../supabase/functions/_shared/pricing';
import type { Feature } from '../../supabase/functions/_shared/pricing';

const SHOWN: Feature[] = ['panel', 'character_panel', 'best_panel', 'inpaint', 'pose', 'motion', 'motion_transfer', 'lipsync', 'motion_premium', 'voice', 'lora'];

interface Props {
  showCosts?: boolean;
}

/** How many credits are left, plan and top-ups together. */
export default function CreditUsageBar({ showCosts = false }: Props) {
  const { subscriptionCredits, topUpCredits, tier } = useCredits();
  if (tier === 'community') return null;

  const monthly = licenseService.getMonthlyCredits();
  // A number and no bar: with credits rolled over from last month a bar stays full while they are used.
  const left = subscriptionCredits + topUpCredits;
  const share = monthly > 0 ? left / monthly : 0;
  const color = share > 0.5 ? 'text-green-400' : share > 0.2 ? 'text-amber-400' : 'text-red-400';
  const n = (credits: number) => credits.toLocaleString('en-US');

  return (
    <div className="space-y-2">
      <p className={`text-lg font-semibold leading-none ${color}`}>{n(left)} <span className="text-xs font-normal text-gray-400">credits left</span></p>
      <p className="text-[9px] text-gray-600">
        {topUpCredits > 0 && <span className="text-violet-400/70">{n(topUpCredits)} of them from top-ups · </span>}
        {`+${n(monthly)} every month, unused ones roll over up to ${ROLLOVER_MONTHS} months`}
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
