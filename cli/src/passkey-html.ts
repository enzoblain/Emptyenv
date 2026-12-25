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

async function create(step, signal) {
  const { response, rawId } = await navigator.credentials.create({ signal, publicKey: {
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

async function approve(step, signal) {
  const { response } = await navigator.credentials.get({ signal, publicKey: {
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

const STOPPED = { title: 'The command has stopped waiting', text: 'Look at the terminal for the result. To try again, run the command again.' };

/** Lets the owner answer one step. Returns what cancels it. */
function decide(step) {
  const cancel = new AbortController();
  let busy = false;
  const setBusy = (value) => {
    busy = value;
    for (const id of ['confirm', 'reject']) {
      if (value) $(id).setAttribute('aria-disabled', 'true');
      else $(id).removeAttribute('aria-disabled');
    }
  };
  setBusy(false);
  const send = async (answer) => {
    let accepted = false;
    try {
      const reply = await fetch('answer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ step: step.id, ...answer }) });
      accepted = reply.ok;
    } catch {}
    // Nobody waits for this answer any more, so trying again cannot help.
    if (!accepted && !cancel.signal.aborted) show(STOPPED);
  };
  $('confirm').onclick = async () => {
    if (busy) return;
    setBusy(true);
    $('error').hidden = true;
    $('confirm').textContent = 'Waiting for the passkey…';
    let result;
    try {
      result = await (step.type === 'create' ? create : approve)(step, cancel.signal);
    } catch {
      if (cancel.signal.aborted) return;
      $('error').textContent = 'The passkey was not used, so nothing changed. Try again, or use the other button to stop the command.';
      $('error').hidden = false;
      $('confirm').textContent = step.action;
      setBusy(false);
      return;
    }
    await send({ result });
  };
  $('reject').onclick = async () => {
    if (busy) return;
    setBusy(true);
    await send({ rejected: true });
  };
  return cancel;
}

(async () => {
  if (!window.PublicKeyCredential) {
    show({ title: 'This browser has no passkeys', text: 'Open this address in a recent version of Safari, Chrome, Edge or Firefox.' });
    return;
  }
  let last = 0;
  let decision;
  for (;;) {
    let step;
    try {
      // Also asked while a decision is open: the command may move on or stop.
      const reply = await fetch('step?after=' + last);
      if (reply.status === 204) continue;
      if (!reply.ok) throw new Error();
      step = await reply.json();
    } catch {
      step = { ...STOPPED, type: 'done' };
    }
    decision?.abort();
    last = step.id;
    show(step);
    if (step.type === 'done') return;
    decision = step.action ? decide(step) : undefined;
  }
})();
</script>
</body>
</html>
`;
}
