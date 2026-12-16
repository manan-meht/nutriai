// Guidance mode's palette: charcoal and lavender, always dark whatever the
// system theme, because the change of palette is how the screen says you are
// in a different mode. Mirrors the .guidance-theme tokens (--gm-*) in the
// web app's src/app/globals.css; keep the two in step.
//
// Lavender is used sparingly, one accent per card. "Over" is a soft amber,
// never red. The next-meal card ("hero") used to be a light lavender surface;
// since 2026-12-15 it's a dark card like the rest (it stood out too much),
// so the hero tokens are the ordinary card's, with the lavender accent.

export const GM = {
  page: '#131217',
  card: '#1B1A21',
  raised: '#23222A',
  track: '#2D2B36',
  border: 'rgba(255, 255, 255, 0.08)',
  borderStrong: 'rgba(255, 255, 255, 0.14)',
  text: '#ECEAF2',
  textSecondary: '#ABA7BA',
  textMuted: '#8E8A9E',
  accent: '#B7A4FF',
  accentHover: '#C9BAFF',
  accentText: '#C9BAFF',
  accentSoft: 'rgba(183, 164, 255, 0.12)',
  accentBorder: 'rgba(183, 164, 255, 0.35)',
  onAccent: '#1C1530',
  over: '#F5B544',
  overText: '#F5C46B',
  overSoft: 'rgba(245, 181, 68, 0.08)',
  overBorder: 'rgba(245, 181, 68, 0.35)',
  errorText: '#FCA5A5',
  hero: '#1B1A21',
  heroText: '#ECEAF2',
  heroTextSecondary: '#ABA7BA',
  heroTextMuted: '#8E8A9E',
  heroAccent: '#C9BAFF',
  heroButton: '#B7A4FF',
  heroBorder: 'rgba(255, 255, 255, 0.08)',
  heroError: '#FCA5A5',
} as const;

/** The smallest tap target, in points (Apple HIG and Material both ask 44–48). */
export const GM_TAP = 44;
