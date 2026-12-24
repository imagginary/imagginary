import React from 'react';
import { AlertTriangle, Check, X } from 'lucide-react';
import { CONTENT_RULES, SUPPORT_EMAIL } from '../data/ContentRules';
import InfoModal from './InfoModal';

const LOOK = [
  { Icon: Check, color: 'text-emerald-400' },
  { Icon: AlertTriangle, color: 'text-amber-400' },
  { Icon: X, color: 'text-red-400' },
];

export default function ContentRulesModal({ onClose }: { onClose: () => void }) {
  return (
    <InfoModal title="What you can make" wide onClose={onClose}>
      <p>
        Crime, action, horror and war belong in film, and you can storyboard them here. What matters is how graphic
        a picture is. These rules apply to everything you make with Imagginary.
      </p>

      <div className="grid grid-cols-3 gap-4">
        {CONTENT_RULES.map(({ title, items }, i) => {
          const { Icon, color } = LOOK[i];
          return (
            <section key={title} className="border border-gray-800 rounded-lg p-3">
              <h3 className={`flex items-center gap-1.5 font-semibold mb-2 ${color}`}><Icon className="w-3.5 h-3.5" /> {title}</h3>
              <ul className="space-y-1.5 text-gray-300">{items.map((item) => <li key={item}>{item}</li>)}</ul>
            </section>
          );
        })}
      </div>

      <p>
        <span className="text-gray-200">A tip:</span> show the moment before or after. A raised knife, a shadow on the wall
        or a shocked face often says more than the injury itself.
      </p>
      <p>
        <span className="text-gray-200">If something is blocked,</span> your credits come back. Try a milder description.
        The services that draw for Pro and Studio check every picture, and sometimes they block a normal scene by mistake.
      </p>
      <p>
        <span className="text-gray-200">On your own computer</span> nothing is checked, so keeping to these rules is up to you.
      </p>
      <p>
        <span className="text-gray-200">To report something,</span> write to {SUPPORT_EMAIL}. Whoever makes what is not
        allowed can lose their license, and we report sexual content with anyone under 18 to the authorities.
      </p>
    </InfoModal>
  );
}
