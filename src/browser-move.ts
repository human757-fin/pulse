import { exportBrowserIdentity, importBrowserIdentity } from './crypto';

export const UMBRA_ORIGIN = 'https://umbra.solarfyi.dev';
export const PREVIOUS_UMBRA_ORIGIN = 'https://pulse.overclockd.shop';
const query = new URLSearchParams(location.search);
export const sendingBrowserKey = location.origin === PREVIOUS_UMBRA_ORIGIN && query.has('move-browser-key');

async function healthy(origin: string): Promise<boolean> {
  try {
    const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(2500), redirect: 'error' });
    return response.ok && (await response.json()).ok === true;
  } catch { return false; }
}

export async function preferredHostedOrigin(): Promise<string> {
  return await healthy(UMBRA_ORIGIN) ? UMBRA_ORIGIN : PREVIOUS_UMBRA_ORIGIN;
}

export async function hostedVoiceUrl(): Promise<string> {
  try {
    const response = await fetch(`${UMBRA_ORIGIN}/voice`, { signal: AbortSignal.timeout(2500), redirect: 'error' });
    if (response.status === 404 && await response.text() === 'Umbra voice signaling') return 'wss://umbra.solarfyi.dev/voice';
  } catch { /* Keep the established voice endpoint if the new route is unavailable. */ }
  return 'wss://voice.overclockd.shop/voice';
}

function renderCard(app: HTMLElement, title: string) {
  app.innerHTML = '<main class="auth-page"><section class="auth-card"><div class="auth-brand"><img src="/pulse-mark.svg" alt=""><span>Umbra</span></div><h1></h1><p class="auth-subtitle" role="status"></p><div class="auth-form"></div></section></main>';
  app.querySelector('h1')!.textContent = title;
  return { status: app.querySelector('[role=status]')!, actions: app.querySelector('.auth-form')! };
}

export function receiveBrowserKey(app: HTMLElement): boolean {
  if (location.origin !== UMBRA_ORIGIN || !query.has('receive-browser-key') || !window.opener) return false;
  const source = window.opener as Window;
  const { status, actions } = renderCard(app, 'Move your browser key');
  status.textContent = 'Waiting for the key from the previous Umbra address…';
  const finish = document.createElement('a');
  finish.href = '/';
  finish.textContent = 'Continue to Umbra';
  finish.hidden = true;
  actions.append(finish);
  const timer = window.setTimeout(() => cleanup('No key arrived. Return to the previous tab and try again.'), 15_000);
  function cleanup(message: string) {
    window.clearTimeout(timer);
    window.removeEventListener('message', receive);
    status.textContent = message;
    finish.hidden = false;
  }
  async function receive(event: MessageEvent) {
    if (event.origin !== PREVIOUS_UMBRA_ORIGIN || event.source !== source || event.data?.type !== 'umbra:browser-key') return;
    window.removeEventListener('message', receive);
    try {
      await importBrowserIdentity(event.data.identity);
      const peerPins = event.data.peerPins;
      if (Array.isArray(peerPins)) for (const [key, pin] of peerPins.slice(0, 1000)) {
        if (typeof key === 'string' && /^pulse\.peer-key\.[a-f0-9]{32}$/.test(key) && typeof pin === 'string'
          && /^EC\|P-256\|[A-Za-z0-9_-]{43}\|[A-Za-z0-9_-]{43}$/.test(pin) && !localStorage.getItem(key)) localStorage.setItem(key, pin);
      }
      cleanup('Your browser key is ready. Sign in with your existing Umbra account.');
      source.postMessage({ type: 'umbra:browser-key-saved' }, PREVIOUS_UMBRA_ORIGIN);
    } catch (error) { cleanup(error instanceof Error ? error.message : 'The browser key could not be saved.'); }
  }
  window.addEventListener('message', receive);
  source.postMessage({ type: 'umbra:browser-key-ready' }, PREVIOUS_UMBRA_ORIGIN);
  return true;
}

export function showBrowserKeyMove(app: HTMLElement, userId: string) {
  if (app.querySelector('#move-browser-key')) return;
  const { status, actions } = renderCard(app, 'Move to the new Umbra address');
  status.textContent = 'Copy this browser’s encryption key to umbra.solarfyi.dev so you can open your existing encrypted chats there.';
  const move = document.createElement('button');
  move.id = 'move-browser-key';
  move.className = 'primary-button';
  move.type = 'button';
  move.textContent = 'Move browser key';
  const back = document.createElement('a');
  back.href = '/';
  back.textContent = 'Back to Umbra';
  actions.append(move, back);
  move.onclick = () => {
    const destination = window.open(`${UMBRA_ORIGIN}/?receive-browser-key`, '_blank');
    if (!destination) { status.textContent = 'Allow pop-ups for this page and try again.'; return; }
    move.disabled = true;
    status.textContent = 'Connecting to the new Umbra address…';
    const timer = window.setTimeout(() => finish('The new address did not respond. Your key is still in this browser.'), 15_000);
    let sent = false;
    function finish(message: string) {
      window.clearTimeout(timer);
      window.removeEventListener('message', send);
      status.textContent = message;
      move.disabled = false;
    }
    async function send(event: MessageEvent) {
      if (event.origin !== UMBRA_ORIGIN || event.source !== destination) return;
      if (sent && event.data?.type === 'umbra:browser-key-saved') { finish('Browser key copied. Continue in the new tab.'); return; }
      if (sent || event.data?.type !== 'umbra:browser-key-ready') return;
      sent = true;
      try {
        const identity = await exportBrowserIdentity(userId);
        const peerPins = Object.keys(localStorage).filter(key => key.startsWith('pulse.peer-key.')).map(key => [key, localStorage.getItem(key)]);
        destination!.postMessage({ type: 'umbra:browser-key', identity, peerPins }, UMBRA_ORIGIN);
      } catch (error) { finish(error instanceof Error ? error.message : 'The browser key could not be copied.'); }
    }
    window.addEventListener('message', send);
  };
}
