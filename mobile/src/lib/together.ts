/** Pictures drawn at the same time. More would only wait in OpenRouter's queue. */
const HANDS = 3;

/** Does the work for every item, a few at a time, starting them in order. */
export async function together<T>(items: readonly T[], work: (item: T) => Promise<void>) {
  const waiting = [...items];
  const hand = async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) await work(next);
  };
  await Promise.all(Array.from({ length: Math.min(HANDS, items.length) }, hand));
}
