import { healthOn } from "@/lib/student-health/state";

/**
 * Beside every press that makes a student inactive or moves one, while the club keeps students' health details. It is
 * said for every student, so it never gives away who has some.
 */
export async function HealthNote({ of = "this student" }: { of?: "this student" | "its students" }) {
  return (await healthOn()) ? <p>Any health details for {of} are deleted.</p> : null;
}
