import type postgres from "postgres";
import { randomUUID } from "node:crypto";

/**
 * Questions for the browser specs (issue #333), put into the seed's current step and taken away after, so what the
 * other specs read of the season stays as it was: a jersey size asked of each student (seven choices, a dropdown), a
 * lunch asked of each student (tiles), a ride asked of each family, and a hat size whose due date has passed.
 */
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
export const QUESTIONS = { size: "Jersey size", lunch: "Band camp lunch", ride: "How will you get to the first game?", hat: "Hat size" } as const;
export type SeededQuestions = Record<keyof typeof QUESTIONS, { id: string; choice: (label: string) => string }> & { seasonId: string; stepId: string };

export async function seedQuestions(sql: postgres.Sql): Promise<SeededQuestions> {
  const [step] = await sql`SELECT s.id, s.season_id FROM season_step s JOIN season x ON x.id = s.season_id WHERE x.is_current AND s.name = 'Uniforms'`;
  const add = async (title: string, appliesTo: "family" | "student", labels: string[], o: { help?: string; due: number; required?: boolean }) => {
    const choices = labels.map((label) => ({ id: randomUUID(), label }));
    const [r] = await sql`INSERT INTO requirement (step_id, kind, title, required, applies_to, due_on, covers, position, question)
      VALUES (${step!.id}, 'question', ${title}, ${o.required ?? true}, ${appliesTo}, ${day(o.due)}, 'everyone', 90, ${sql.json({ help: o.help ?? null, choices })}) RETURNING id`;
    return { id: r!.id as string, choice: (label: string) => choices.find((c) => c.label === label)!.id };
  };
  return {
    seasonId: step!.season_id as string, stepId: step!.id as string,
    size: await add(QUESTIONS.size, "student", ["Youth M", "Youth L", "Adult S", "Adult M", "Adult L", "Adult XL", "Adult 2XL"], { help: "Unisex sizes. They run small.", due: 20 }),
    lunch: await add(QUESTIONS.lunch, "student", ["Turkey sandwich", "Veggie wrap", "Bringing lunch from home"], { due: 20 }),
    ride: await add(QUESTIONS.ride, "family", ["On the bus", "We will drive"], { due: 34, required: false }),
    hat: await add(QUESTIONS.hat, "student", ["Small", "Medium", "Large"], { due: -5 }),
  };
}

export async function removeQuestions(sql: postgres.Sql, q: SeededQuestions): Promise<void> {
  const ids = [q.size.id, q.lunch.id, q.ride.id, q.hat.id];
  await sql`DELETE FROM requirement_answer WHERE requirement_id IN ${sql(ids)}`;
  await sql`DELETE FROM requirement WHERE id IN ${sql(ids)}`;
}
