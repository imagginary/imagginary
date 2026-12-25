/** What people may make with Imagginary. The companies that draw for us have rules of their own, and these keep to them. */
export const CONTENT_RULES = [
  {
    title: 'Fine',
    items: [
      'Fights, chases, crashes and explosions',
      'Guns, shootouts, robberies and kidnappings',
      'Crime scenes and detective work',
      'Horror, monsters and suspense',
      'War and soldiers',
      'Kisses, embraces and love scenes that are only implied',
    ],
  },
  {
    title: 'May be blocked',
    items: [
      'A lot of blood, or open wounds',
      'A killing or a beating shown up close',
      'Suicide or self-harm, even when only hinted at',
      'A child in danger',
      'Terror attacks',
      'Animals being hurt',
    ],
  },
  {
    title: 'Not allowed',
    items: [
      'Sexually explicit scenes',
      'Anything sexual or exploitative with someone under 18',
      'Sexual violence',
      'Extreme gore, mutilation or torture',
      'Cruelty to animals',
      'Promoting suicide, terrorism or hate',
      'Real people without their consent',
    ],
  },
];

/** Where people can report what breaks the rules. */
export const SUPPORT_EMAIL = 'support@imagginary.com';

/** True for the server's message about a picture or clip that a content filter refused. */
export function refusedForContent(message?: string | null): boolean {
  return /content rules/i.test(message ?? '');
}

/** What the app or the server says when the credits do not cover a job. */
export function outOfCredits(message?: string | null): boolean {
  return /^(This needs|You need) [\d,.]+ credits?\b.*\bhave\b/i.test(message ?? '');
}
