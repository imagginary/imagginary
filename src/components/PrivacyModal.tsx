import React from 'react';
import InfoModal from './InfoModal';

/** Who gets what. Keep this in step with the server code: a promise here that is not true is worse than none. */
const COMPANIES = [
  {
    name: 'Google',
    job: 'reads your scripts and describes videos you upload.',
    keeps: 'It may keep a copy for up to 55 days, only to check for abuse or where the law asks for it. It does not use it to improve its products.',
  },
  {
    name: 'Fal',
    job: 'makes pictures and clips from your shot descriptions and pictures.',
    keeps: 'We ask it to keep no history and to delete the files after one day. Makers of single models may keep records of their own. Styles you train stay there, so that you can use them again.',
  },
  {
    name: 'OpenAI',
    job: 'draws a panel when you choose Best quality. It gets the shot description and pictures through Fal.',
    keeps: 'It says that it may keep a copy for up to 30 days, only to check for abuse, or longer where the law asks for it, and that it does not train its models with it.',
  },
  {
    name: 'Microsoft',
    job: 'speaks lines with the free online voices, on every plan.',
    keeps: 'It gets only those lines. How long it keeps them is up to Microsoft.',
  },
];

export default function PrivacyModal({ onClose }: { onClose: () => void }) {
  return (
    <InfoModal title="Your work and privacy" onClose={onClose}>
      <div>
        <p className="text-base font-semibold text-gray-100">Nothing you create is stored on our servers.</p>
        <p className="mt-1.5 text-gray-300">
          Not your scripts, shots, pictures, clips or voices. Your projects are saved on your own computer.
        </p>
        <p className="mt-1.5">
          We do keep your email address and plan, and for each cloud job its type, cost, time and a link to the result.
          Payments go through Dodo Payments.
        </p>
      </div>

      <section>
        <h3 className="font-semibold text-gray-200 mb-2">Companies that do part of the work</h3>
        <ul className="space-y-2.5">
          {COMPANIES.map(({ name, job, keeps }) => (
            <li key={name} className="border border-gray-800 rounded-lg p-3">
              <span className="text-gray-200"><b>{name}</b> {job}</span> {keeps}
            </li>
          ))}
        </ul>
        <p className="mt-2.5">Google, Fal and OpenAI are only used on Pro and Studio. On the free plan, scripts are read and pictures are drawn on your own computer.</p>
      </section>

      <p>
        <span className="text-gray-200">Shared projects</span> are kept in your team's own Supabase account.{' '}
        <span className="text-gray-200">With your own key</span> for ElevenLabs or Fal, your work goes straight to that company, under your account there.{' '}
        <span className="text-gray-200">Usage statistics</span> are only sent if you said yes, and never contain your work.
      </p>
    </InfoModal>
  );
}
