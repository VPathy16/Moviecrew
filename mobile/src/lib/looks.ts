import { blocks, type Block } from '../design/tokens.ts';

/** A frame in each director's style, so a style is chosen by eye. */
export const LOOKS: Record<string, number> = {
  'epic-spectacle': require('../../assets/looks/epic-spectacle.jpg'),
  'mind-bender': require('../../assets/looks/mind-bender.jpg'),
  'masala-mass': require('../../assets/looks/masala-mass.jpg'),
  'kinetic-action': require('../../assets/looks/kinetic-action.jpg'),
  'storybook-symmetry': require('../../assets/looks/storybook-symmetry.jpg'),
  'pulp-dialogue': require('../../assets/looks/pulp-dialogue.jpg'),
  'suspense-master': require('../../assets/looks/suspense-master.jpg'),
  'neon-noir': require('../../assets/looks/neon-noir.jpg'),
  'gothic-fantasy': require('../../assets/looks/gothic-fantasy.jpg'),
  'quiet-realism': require('../../assets/looks/quiet-realism.jpg'),
  'golden-romance': require('../../assets/looks/golden-romance.jpg'),
  'bright-comedy': require('../../assets/looks/bright-comedy.jpg'),
};

/** Key art for each kind of story. A kind without any is a flat card with its name. */
export const GENRES: Record<string, number> = {
  action: require('../../assets/genres/action.jpg'),
  comedy: require('../../assets/genres/comedy.jpg'),
  drama: require('../../assets/genres/drama.jpg'),
  romance: require('../../assets/genres/romance.jpg'),
  thriller: require('../../assets/genres/thriller.jpg'),
  horror: require('../../assets/genres/horror.jpg'),
  scifi: require('../../assets/genres/scifi.jpg'),
  fantasy: require('../../assets/genres/fantasy.jpg'),
  crime: require('../../assets/genres/crime.jpg'),
  family: require('../../assets/genres/family.jpg'),
};

/** The film every new phone starts with, so the first screen shows what the app makes. */
export const SAMPLE = {
  title: 'The Tea Stall',
  poster: require('../../assets/sample-poster.png') as number,
  film: require('../../assets/sample-film.mp4') as number,
};

export const blockAt = (index: number): Block => blocks[index % blocks.length]!;
