/**
 * Header login posts JSON and stays on the page that called it.
 * The /login form posts as a browser form and must land on /teacher.
 * @param {{ asJson: boolean, ok: boolean }} input
 */
export function loginResult({ asJson, ok }) {
  if (!ok) {
    if (asJson) {
      return { kind: "json", status: 401, body: { message: "Invalid credentials" } };
    }
    return { kind: "redirect", status: 303, path: "/login?error=1" };
  }

  if (asJson) {
    return { kind: "json", status: 200, body: { success: true } };
  }

  return { kind: "redirect", status: 303, path: "/teacher" };
}
