import { getSql, isDatabaseConfigured } from "@/lib/db";

/**
 * Persist a completed check. Returns the new row id, or null if logging fails.
 * A missing database is not an error: the checker still returns feedback.
 */
export async function saveCheck({ studentText, topicText, mode, status, feedback }) {
  if (!isDatabaseConfigured()) return null;

  try {
    const sql = getSql();
    const rows = await sql`
      insert into checks (student_text, topic_text, mode, status, feedback)
      values (
        ${studentText},
        ${topicText},
        ${mode},
        ${status},
        ${sql.json(feedback ?? {})}
      )
      returning id
    `;
    return rows[0]?.id ?? null;
  } catch (error) {
    console.error("Failed to insert check:", error);
    return null;
  }
}
