/**
 * The pages behind the links in our emails. Each asks for a click before it
 * does anything, because mail scanners open links on their own.
 */

function page(title: string, text: string, form: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title} - Delta</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #fff6f4; color: #241019; font: 17px/1.5 system-ui, sans-serif; }
  main { width: min(400px, calc(100vw - 48px)); }
  h1 { font-size: 30px; line-height: 1.2; margin: 0 0 12px; }
  input, button { box-sizing: border-box; width: 100%; font: inherit; border-radius: 14px; padding: 14px 16px; }
  label { display: block; margin: 24px 0 16px; font-weight: 600; }
  input { margin-top: 6px; border: 1px solid #cbb3bb; background: #fff; color: inherit; }
  button { margin-top: 8px; border: 0; background: #b3204a; color: #fff; font-weight: 600; cursor: pointer; }
  button:disabled { opacity: .6; }
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p id="text" role="status">${text}</p>
<form id="form">${form}</form>
</main>
<script>
const token = new URLSearchParams(location.search).get("token") || "";
const form = document.getElementById("form"), text = document.getElementById("text");
async function send(path, body, done) {
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (res.ok) { form.remove(); text.textContent = done; return; }
    const problem = await res.json().catch(() => ({}));
    text.textContent = res.status === 404
      ? "This link has expired or was already used. Ask for a new one in the app."
      : problem.message || "Something went wrong. Try again.";
  } catch { text.textContent = "Could not reach Delta. Check your connection and try again."; }
  button.disabled = false;
}
form.addEventListener("submit", (event) => { event.preventDefault(); ${script} });
</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    },
  });
}

export const verifyEmailPage = () =>
  page(
    "Confirm your email",
    "One tap and you are done.",
    `<button>Confirm email</button>`,
    `send("/auth/verify-email", { token }, "Your email is confirmed. You can go back to the app.");`,
  );

export const resetPasswordPage = () =>
  page(
    "Choose a new password",
    "Use at least 8 characters, with upper and lower case letters, a number and a symbol.",
    `<label>New password<input name="password" type="password" minlength="8" maxlength="128" autocomplete="new-password" required></label><button>Save password</button>`,
    `send("/auth/password/reset", { token, newPassword: form.password.value }, "Your password is changed. Sign in with it in the app.");`,
  );
