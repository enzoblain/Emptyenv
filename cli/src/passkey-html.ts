/**
 * The local page shown to the owner: one card, one decision at a time. The
 * steps come from the command, which keeps running in the terminal.
 *
 * @param nonce - allows this page's own script and style, and nothing else
 */
export function passkeyHtml(nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Emptyenv owner passkey</title>
<style nonce="${nonce}">
  :root {
    color-scheme: light dark;
    --canvas: light-dark(#f4f4f5, #111113);
    --surface: light-dark(#ffffff, #1b1b1e);
    --text: light-dark(#18181b, #f4f4f5);
    --muted: light-dark(#52525b, #a9a9b2);
    --border: light-dark(#d9d9de, #34343a);
    --control: light-dark(#85858f, #7c7c86);
    --accent: light-dark(#1d4ed8, #3264dc);
    --error: light-dark(#b42318, #ff9a90);
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--canvas); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
  main { max-width: 520px; margin: 0 auto; padding: 48px 16px; }
  section { padding: 24px; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; }
  .product { margin: 0 0 16px; color: var(--muted); font-size: 14px; }
  h1 { margin: 0 0 8px; font-size: 22px; line-height: 1.3; }
  h1:focus { outline: none; }
  p { margin: 0 0 16px; }
  dl { margin: 0 0 24px; border-top: 1px solid var(--border); }
  dl div { padding: 12px 0; border-bottom: 1px solid var(--border); }
  dt { color: var(--muted); font-size: 14px; }
  dd { margin: 0; overflow-wrap: anywhere; }
  #error { color: var(--error); }
  .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
  button { min-height: 44px; padding: 8px 16px; border: 1px solid var(--control); border-radius: 8px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
  button.primary { border-color: var(--accent); background: var(--accent); color: #fff; font-weight: 600; }
  button[aria-disabled="true"] { opacity: .7; cursor: default; }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <p class="product">Emptyenv, on this computer only</p>
  <section aria-labelledby="title">
    <h1 id="title" tabindex="-1">Connecting to the terminal…</h1>
    <p id="text" hidden></p>
    <dl id="details" hidden></dl>
    <p id="error" role="alert" hidden></p>
    <div class="actions" id="actions" hidden>
      <button type="button" id="reject"></button>
      <button type="button" id="confirm" class="primary"></button>
    </div>
  </section>
  <noscript><p>Turn on JavaScript to use a passkey.</p></noscript>
</main>
<script nonce="${nonce}">
const $ = (id) => document.getElementById(id);
const decode = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const encode = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

async function create(step) {
  const { response, rawId } = await navigator.credentials.create({ publicKey: {
    rp: { id: 'localhost', name: 'Emptyenv' },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: step.name, displayName: step.name },
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  } });
  const spki = response.getPublicKey();
  if (!spki) throw new Error('unsupported key');
  return { credentialId: encode(rawId), publicKey: encode(spki) };
}

async function approve(step) {
  const { response } = await navigator.credentials.get({ publicKey: {
    rpId: 'localhost',
    challenge: decode(step.challenge),
    userVerification: 'required',
    allowCredentials: step.credentialId ? [{ type: 'public-key', id: decode(step.credentialId) }] : [],
  } });
  return {
    authenticatorData: encode(response.authenticatorData),
    clientData: encode(response.clientDataJSON),
    signature: encode(response.signature),
  };
}

function show(step) {
  $('title').textContent = step.title;
  $('text').textContent = step.text ?? '';
  $('text').hidden = !step.text;
  $('details').replaceChildren(...(step.details ?? []).map(([label, value]) => {
    const row = document.createElement('div');
    row.append(document.createElement('dt'), document.createElement('dd'));
    row.children[0].textContent = label;
    row.children[1].textContent = value;
    return row;
  }));
  $('details').hidden = !step.details?.length;
  $('error').hidden = true;
  $('actions').hidden = !step.action;
  $('confirm').textContent = step.action ?? '';
  $('reject').textContent = step.type === 'create' ? 'Cancel' : 'Reject';
  // Announces the new step and puts the keyboard at its start.
  $('title').focus();
}

/** Resolves once the owner decided and the terminal has the answer. */
function decide(step) {
  return new Promise((resolve) => {
    let busy = false;
    const send = async (answer) => {
      const reply = await fetch('answer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ step: step.id, ...answer }) });
      if (!reply.ok) throw new Error('refused');
      resolve();
    };
    const run = async (work, failure) => {
      if (busy) return;
      busy = true;
      $('error').hidden = true;
      $('confirm').setAttribute('aria-disabled', 'true');
      $('reject').setAttribute('aria-disabled', 'true');
      try {
        await work();
      } catch {
        $('error').textContent = failure;
        $('error').hidden = false;
      } finally {
        busy = false;
        $('confirm').removeAttribute('aria-disabled');
        $('reject').removeAttribute('aria-disabled');
        $('confirm').textContent = step.action;
      }
    };
    $('confirm').onclick = () => run(async () => {
      $('confirm').textContent = 'Waiting for the passkey…';
      const result = await (step.type === 'create' ? create : approve)(step);
      await send({ result });
    }, 'The passkey was not used, so nothing changed. Try again, or use the other button to stop the command.');
    $('reject').onclick = () => run(() => send({ rejected: true }), 'The terminal did not answer. Run the command again.');
  });
}

(async () => {
  if (!window.PublicKeyCredential) {
    show({ title: 'This browser has no passkeys', text: 'Open this address in a recent version of Safari, Chrome, Edge or Firefox.' });
    return;
  }
  let last = 0;
  for (;;) {
    let step;
    try {
      const reply = await fetch('step?after=' + last);
      if (reply.status === 204) continue;
      if (!reply.ok) throw new Error();
      step = await reply.json();
    } catch {
      show({ title: 'The command has stopped', text: 'Look at the terminal for the result. To try again, run the command again.' });
      return;
    }
    last = step.id;
    show(step);
    if (step.type === 'done') return;
    if (step.action) await decide(step);
  }
})();
</script>
</body>
</html>
`;
}
