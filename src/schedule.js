// Review scheduling for expressions, on top of ts-fsrs. Cards are stored as plain JSON.
import { createEmptyCard, fsrs, Rating } from "ts-fsrs";

const scheduler = fsrs({ enable_fuzz: false });

const toStored = (card) => ({
  ...card,
  due: card.due.toISOString(),
  last_review: card.last_review ? card.last_review.toISOString() : null,
});

const fromStored = (card) => ({
  ...card,
  due: new Date(card.due),
  last_review: card.last_review ? new Date(card.last_review) : undefined,
});

// How one practice attempt maps to a grade: a target that was not used at all
// has to come back soon; used but wrong comes back sooner than used correctly.
export function gradeFor({ used, correct }) {
  if (!used) return Rating.Again;
  return correct ? Rating.Good : Rating.Hard;
}

export function review(storedCard, grade, now = new Date()) {
  const card = storedCard ? fromStored(storedCard) : createEmptyCard(now);
  return toStored(scheduler.next(card, now, grade).card);
}

export function isDue(storedCard, now = new Date()) {
  return Boolean(storedCard) && new Date(storedCard.due) <= now;
}
