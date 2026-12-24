import React from 'react';

interface Props {
  title: string;
  looks: Record<string, string>;
  onChange: (looks: Record<string, string>) => void;
  disabled: boolean;
}

/** How the people or places of a script look. One text counts for every shot. */
export default function ScriptLooks({ title, looks, onChange, disabled }: Props) {
  return (
    <>
      {Object.entries(looks).map(([name, look]) => (
        <label key={name} className="flex gap-3 text-xs">
          <span className="w-28 shrink-0 pt-1.5 text-gray-300 break-words">{name}<span className="block text-[10px] text-gray-600">{title}</span></span>
          <textarea
            rows={2}
            value={look}
            disabled={disabled}
            onChange={(e) => onChange({ ...looks, [name]: e.target.value })}
            className="flex-1 bg-gray-800 border border-gray-700 focus:border-imagginary-500 rounded px-2.5 py-1.5 text-xs text-gray-100 outline-none transition-colors resize-none"
          />
        </label>
      ))}
    </>
  );
}
