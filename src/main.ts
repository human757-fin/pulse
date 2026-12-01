import './style.css';
import './servers.css';
import './refresh.css';
import './accessibility.css';
import { AttachmentDrafts } from './attachment-drafts';
import { installCompatibilityPicture } from './video-picture';
import { TaskQueue } from './task-queue';
import { saveDesktopDownload } from './download-save';
import QRCode from 'qrcode';
import packageInfo from '../package.json';
import { createAttachmentCipher, createGroupAttachmentCipher, decryptFile, decryptMessage, encryptMessage, initializeIdentity, voiceEncryptionKey } from './crypto';
import { VoiceClient, type ScreenShareSettings, type VoiceParticipant, type VoiceState, type VoiceUpdate } from './voice';
import { mountUmbraSettings, readUmbraConnection, showUmbraApproval, showUmbraPicker } from './umbra';
import { hostedVoiceUrl, preferredHostedOrigin, PREVIOUS_UMBRA_ORIGIN, receiveBrowserKey, sendingBrowserKey, showBrowserKeyMove, UMBRA_ORIGIN } from './browser-move';

type Presence = 'online' | 'idle' | 'away' | 'dnd' | 'offline';
type User = { id: string; username: string; email?: string; emailVerified?: boolean; twoFactorEnabled?: boolean; authenticatorEnabled?: boolean; displayName?: string; bio?: string; profileVersion?: string; avatar?: string; banner?: string; presence?: Presence; presencePreference?: Exclude<Presence, 'offline'>; customStatus?: string; encryptionReady?: boolean };
type ChatMessage = { id: string; from: User; text: string; createdAt: string; editedAt?: string; iv?: string; ciphertext?: string; selfCopy?: boolean; encryptionVersion: number; umbraNonce?: string };
type Friends = { friends: User[]; incoming: User[]; outgoing: User[] };
type GroupChat = { id: string; name: string; members: User[] };
type ServerChannel = { id: string; name: string; categoryId?: string; private?: boolean; allowedUserIds?: string[]; allowedRoleIds?: string[]; accessible?: boolean; type: 'text' | 'voice' };
type ServerPermission = 'manage_channels' | 'invite_members' | 'manage_roles' | 'send_messages' | 'connect_voice';
type ServerRole = { id: string; name: string; color: string; permissions: ServerPermission[] };
type PulseServer = { id: string; name: string; ownerId: string; categories?: { id: string; name: string }[]; inviteCode: string; members: User[]; channels: ServerChannel[]; roles: ServerRole[]; memberRoles: Record<string, string[]>; defaultPermissions: ServerPermission[]; currentPermissions: ServerPermission[] };
type IncomingCall = { id: string; room: string; expiresAt: number; caller: User };
type SuggestionStatus = '' | 'started' | 'not-doing' | 'will-do' | 'done';
type AdminSuggestion = { id: string; text: string; createdAt: string; status: SuggestionStatus; user: User };
const app = document.querySelector<HTMLDivElement>('#app')!;
const appVersion = packageInfo.version;
app.addEventListener('contextmenu', event => event.preventDefault());
const hasDraggedFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types || []).includes('Files');
document.addEventListener('dragover', event => { if (hasDraggedFiles(event)) event.preventDefault(); }, true);
document.addEventListener('drop', event => { if (hasDraggedFiles(event)) event.preventDefault(); }, true);
const runningInTauri = window.location.protocol === 'tauri:' || '__TAURI_INTERNALS__' in window;
let umbraConnection = readUmbraConnection();
if (umbraConnection) sessionStorage.setItem('pulse.umbra-protect-key', '1');
const configuredApi = import.meta.env.VITE_UMBRA_API_URL || import.meta.env.VITE_PULSE_API_URL;
let hostedOrigin = PREVIOUS_UMBRA_ORIGIN;
let hostedSignal = 'wss://voice.overclockd.shop/voice';
let apiBase = (configuredApi || (runningInTauri ? hostedOrigin : window.location.origin)).replace(/\/$/, '');
let token = localStorage.getItem('pulse.authToken') || '';
localStorage.removeItem('pulse.voiceToken');
let me: User | undefined;
let friends: Friends = { friends: [], incoming: [], outgoing: [] };
let messages: ChatMessage[] = [];
let messageSearch = '';
let editingMessageId = '';
let activeFriend: User | undefined;
let groups: GroupChat[] = [];
let servers: PulseServer[] = [];
let activeServer: PulseServer | undefined;
let creatingServer = false;
let creatingServerChannel = false;
let invitingServerMember = false;
let managingServerRoles = false;
let creatingServerRole = false;
let blockedUsers: string[] = [];
let blockedProfiles: User[] = [];
let activeGroup: GroupChat | undefined;
let creatingGroup = false;
let groupPreselectedMemberIds: string[] = [];
let noticeTimer: number | undefined;
let voiceState: VoiceState = 'disconnected';
let voiceMessage = 'Not connected';
let voicePeers: string[] = [];
let callParticipants: VoiceParticipant[] = [];
let voiceVideoPeers: string[] = [];
let screenSharing = false;
let screenViewOpen = false;
let screenQualityOpen = false;
let voiceRoom = '';
let callFriend: User | undefined;
let callGroup: GroupChat | undefined;
let callServer: PulseServer | undefined;
let callServerChannel: ServerChannel | undefined;
let incomingCall: IncomingCall | undefined;
let outgoingCallInviteId = '';
let voiceMuted = false;
let voiceDeafened = false;
let unreadCounts: Record<string, number> = {};
let authMode: 'login' | 'signup' = umbraConnection || sendingBrowserKey || window.location.origin === UMBRA_ORIGIN ? 'login' : 'signup';
let authPhase: 'credentials' | 'verify-email' | 'verify-two-factor' = 'credentials';
let pendingAuth: { challengeId: string; email?: string; username?: string; password?: string; method?: 'email' | 'totp' } | undefined;
let authError = '';
let notice = '';
let busy = false;
let attachmentStatus = '';
const attachmentDrafts = new AttachmentDrafts();
const sendingConversations = new Set<string>();
function canCompose(target: User | GroupChat) {
  const server = servers.find(item => item.channels.some(channel => channel.id === target.id));
  return !server || server.currentPermissions.includes('send_messages');
}
function stageAttachments(files: File[], target: User | GroupChat) {
  if (!canCompose(target)) throw new Error('You do not have permission to send messages here.');
  if (sendingConversations.has(target.id)) throw new Error('Wait for the current upload to finish.');
  if (editingMessageId) throw new Error('Finish editing your message before attaching files.');
  attachmentDrafts.add(target.id, files);
  if ((activeFriend || activeGroup)?.id === target.id) render();
}
function setAttachmentStatus(value: string) { attachmentStatus = value; const status = app.querySelector<HTMLElement>('#attachment-status'); if (status) { status.textContent = value; status.setAttribute('role', 'status'); } }
let settingsOpen = false;
let serverSettingsOpen = false;
const collapsedChannelGroups = new Set<string>();
const pendingServerInvite = new URLSearchParams(window.location.search).get('invite');
let serverInviteHandled = false;
function channelMembers(server: PulseServer, channel: ServerChannel) {
  return server.members.filter(member => !channel.private || member.id === server.ownerId || (channel.allowedUserIds || []).includes(member.id) || (channel.allowedRoleIds || []).some(role => (server.memberRoles[member.id] || []).includes(role)));
}
let presenceMenuOpen = false;
let presenceSaveError = '';
let lastPresencePing = 0;
let lastUserActivity = Date.now();
let presencePreference: Exclude<Presence, 'offline'> = 'online';
let settingsTab: 'profile' | 'security' | 'calls' | 'updates' | 'suggestions' | 'admin' = 'profile';
let adminSuggestions: AdminSuggestion[] = [];
let adminSuggestionsLoading = false;
let adminSuggestionsError = '';
let audioInputDeviceId = localStorage.getItem('pulse.audioInput') || '';
let audioOutputDeviceId = localStorage.getItem('pulse.audioOutput') || '';
let audioDevices: MediaDeviceInfo[] = [];
let audioDeviceMessage = 'Using Windows default audio devices.';
let audioDevicesLoading = false;
let screenResolution = localStorage.getItem('pulse.screenResolution') || '1080';
let screenFps = localStorage.getItem('pulse.screenFps') || '30';
let friendsPanel: 'friends' | 'requests' | 'add' = 'friends';
let securityChallenge: { challengeId: string; purpose: string; email: string } | undefined;
let securityError = '';
let totpSetup: { challengeId: string; secret: string; account: string; issuer: string } | undefined;
let availableUpdate: { version: string; body?: string; install: () => Promise<void> } | undefined;
let updateInstalling = false;
let updateError = '';
let updateChecking = false;
let updateCheckMessage = 'Umbra checks for updates when it starts.';
let totpRecoveryCodes: string[] = [];
let totpError = '';
let cryptoReady = false;
const decryptedCache = new Map<string, string>();
const attachmentUrlCache = new Map<string, string>();
const videoValidationErrors = new Map<string, string>();
const pendingAttachmentLoads = new Map<string, Promise<{ url: string; name: string }>>();
const attachmentTransfers = new TaskQueue(2);
const downloadQueue = new TaskQueue(2);
const saveQueue = new TaskQueue(1);
const previewTransfers = new Map<string, { percent: number; error?: string }>();
type DownloadState = { state: 'queued' | 'downloading' | 'saving' | 'ready' | 'requested' | 'cancelled' | 'complete' | 'error'; percent: number; error?: string };
const attachmentDownloads = new Map<string, DownloadState>();
function downloadLabel(value: DownloadState) {
  if (value.state === 'queued') return 'Download queued';
  if (value.state === 'saving') return `Saving file · ${value.percent}%`;
  if (value.state === 'ready') return 'Ready to save. Click the download icon again.';
  if (value.state === 'requested') return 'Sent to browser downloads';
  if (value.state === 'cancelled') return 'Save cancelled. Click download to try again.';
  return value.state === 'complete' ? 'Download complete' : value.state === 'error' ? value.error || 'Download failed. Try again.' : `Downloading and decrypting · ${value.percent}%`;
}
function downloadActive(value?: DownloadState) { return !!value && ['queued', 'downloading', 'saving'].includes(value.state); }
function updateDownload(id: string, value: DownloadState) {
  attachmentDownloads.set(id, value);
  app.querySelectorAll<HTMLElement>(`[data-download-status="${id}"]`).forEach(status => {
    status.hidden = false;
    status.dataset.state = value.state;
    status.textContent = downloadLabel(value);
  });
  app.querySelectorAll<HTMLButtonElement>(`[data-attachment-download="${id}"].attachment-icon-download`).forEach(button => {
    button.innerHTML = value.state === 'complete' ? downloadCompleteIcon : downloadAttachmentIcon;
    button.dataset.state = value.state;
    button.disabled = downloadActive(value);
    button.title = downloadLabel(value);
    button.setAttribute('aria-label', downloadLabel(value));
  });
}
function attachmentDownloadControl(id: string, name: string) {
  const state = attachmentDownloads.get(id);
  const cached = attachmentUrlCache.get(id);
  if (!runningInTauri && cached && (state?.state === 'ready' || state?.state === 'requested')) return `<a class="attachment-icon-download" data-browser-save="${esc(id)}" href="${esc(cached)}" download="${esc(name)}" title="Save ${esc(name)}" aria-label="Save ${esc(name)}">${downloadAttachmentIcon}</a>`;
  const label = state?.state === 'complete' ? 'Download complete. Download again' : state?.state === 'downloading' ? downloadLabel(state) : `Download ${name}`;
  return `<button type="button" class="attachment-icon-download" data-attachment-download="${esc(id)}" data-state="${state?.state || ''}" title="${esc(label)}" aria-label="${esc(label)}" ${downloadActive(state) ? 'disabled' : ''}>${state?.state === 'complete' ? downloadCompleteIcon : downloadAttachmentIcon}</button>`;
}
let previewObserver: IntersectionObserver | undefined;
const senderEnvelopeMigrations = new Set<string>();
const voice = new VoiceClient((update: VoiceUpdate) => { voiceState = update.state; voiceMessage = update.message; voicePeers = update.peers; callParticipants = update.participants; voiceVideoPeers = update.videoPeers; screenSharing = update.sharingScreen; if (update.state === 'disconnected') { voiceRoom = ''; callFriend = undefined; callGroup = undefined; callServer = undefined; callServerChannel = undefined; callParticipants = []; screenViewOpen = false; screenQualityOpen = false; void cancelOutgoingCallInvite(); } render(); });
voice.setPreferredAudioDevices(audioInputDeviceId, audioOutputDeviceId);
const esc = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const presenceLabel = (presence?: Presence) => ({ online: 'Online', idle: 'Idle', away: 'Away', dnd: 'Do Not Disturb', offline: 'Offline' }[presence || 'offline']);
const groupChatIcon = '<span class="group-chat-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 19v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1m1-13a3 3 0 0 1 0 6m2 2a5 5 0 0 1 3 4v1"/></svg></span>';
const pulseGlyph = '<img src="/pulse-mark.svg" width="24" height="24" alt="">';
const avatarWithPresence = (user: User, className = '') => avatar(user, className).replace('</span>', `<i class="presence-mark ${user.presence || 'offline'}" title="${presenceLabel(user.presence)}" aria-label="${presenceLabel(user.presence)}"></i></span>`);
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const signalUrl = () => localStorage.getItem('pulse.signalUrl') || import.meta.env.VITE_UMBRA_SIGNAL_URL || import.meta.env.VITE_PULSE_SIGNAL_URL
  || ((runningInTauri ? apiBase : window.location.origin) === UMBRA_ORIGIN ? hostedSignal
    : runningInTauri ? hostedSignal
      : window.location.hostname.startsWith('pulse.') ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.hostname.replace(/^pulse\./, 'voice.')}/voice` : 'ws://127.0.0.1:8787');

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${apiBase}/api${path}`, { ...options, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers } });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result as T;
}

let passwordResetOpen = false;
let passwordResetStage: 'email' | 'code' | 'done' = 'email';
let passwordResetEmail = '';
let passwordResetChallenge = '';

function renderPasswordReset() {
  const done = passwordResetStage === 'done';
  const verify = passwordResetStage === 'code';
  const fields = verify
    ? `<label>Email reset code<input name="code" required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"></label><label>New password<input name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="128"></label><label>Confirm new password<input name="confirmPassword" type="password" autocomplete="new-password" required minlength="10" maxlength="128"></label><label>Authenticator or recovery code <small>Only if you enabled authenticator 2FA</small><input name="secondFactor" autocomplete="off" maxlength="24"></label>`
    : `<label>Account email<input name="email" type="email" autocomplete="email" required maxlength="254" value="${esc(passwordResetEmail)}"></label>`;
  app.innerHTML = `<main class="auth-page"><section class="auth-card"><div class="auth-brand"><img src="/pulse-mark.svg" alt=""><span>Umbra</span></div><h1>${done ? 'Password reset' : verify ? 'Choose a new password' : 'Forgot your password?'}</h1><p class="auth-subtitle">${done ? 'Your password has changed and previous sessions are signed out. Sign in again to continue.' : verify ? 'If this email belongs to a verified account, a code is on its way. It expires in 10 minutes. Check your spam folder too.' : 'Enter the verified email address linked to your Umbra account.'}</p>${done ? '' : `<form id="password-reset-form" class="auth-form">${fields}<p id="password-reset-error" class="form-error" role="alert"></p><button class="primary-button" type="submit">${verify ? 'Reset password' : 'Send reset code'}</button></form>`}<div class="auth-switch">${verify ? '<button type="button" id="reset-request-again">Request a new code</button>' : ''}<button type="button" id="reset-back">Back to sign in</button></div></section></main>`;
  app.querySelector('#reset-back')?.addEventListener('click', () => { passwordResetOpen = false; passwordResetStage = 'email'; passwordResetChallenge = ''; authMode = 'login'; authPhase = 'credentials'; authError = ''; pendingAuth = undefined; renderAuth(); });
  app.querySelector('#reset-request-again')?.addEventListener('click', () => { passwordResetStage = 'email'; passwordResetChallenge = ''; renderPasswordReset(); });
  const form = app.querySelector<HTMLFormElement>('#password-reset-form');
  if (!form) return;
  form.onsubmit = async event => {
    event.preventDefault();
    const values = new FormData(form);
    const error = form.querySelector<HTMLElement>('#password-reset-error')!;
    error.textContent = '';
    if (verify && values.get('password') !== values.get('confirmPassword')) { error.textContent = 'Passwords do not match.'; return; }
    const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
    if (submit.disabled) return;
    submit.disabled = true; submit.textContent = 'Please wait…';
    try {
      if (verify) {
        await api('/auth/password-reset/complete', { method: 'POST', body: JSON.stringify({ challengeId: passwordResetChallenge, code: values.get('code'), password: values.get('password'), secondFactor: values.get('secondFactor') }) });
        passwordResetStage = 'done'; passwordResetChallenge = '';
      } else {
        passwordResetEmail = String(values.get('email') || '').trim();
        const result = await api<{ challengeId: string }>('/auth/password-reset', { method: 'POST', body: JSON.stringify({ email: passwordResetEmail }) });
        passwordResetChallenge = result.challengeId; passwordResetStage = 'code';
      }
      if (passwordResetOpen) renderPasswordReset();
    } catch (failure) { error.textContent = failure instanceof Error ? failure.message : 'Could not reset your password. Try again.'; }
    finally { submit.disabled = false; submit.textContent = verify ? 'Reset password' : 'Send reset code'; }
  };
}

function renderAuth() {
  document.querySelector<HTMLDialogElement>('#umbra-picker')?.close();
  app.classList.remove('settings-view');
  if (passwordResetOpen) { renderPasswordReset(); return; }
  const verification = authPhase !== 'credentials';
  const title = authPhase === 'verify-email' ? 'Check your email' : authPhase === 'verify-two-factor' ? 'Two-factor code' : authMode === 'signup' ? 'Create your Umbra account' : 'Welcome back';
  const subtitle = authPhase === 'verify-email' ? `Enter the six-digit code we sent to ${esc(pendingAuth?.email || '')}.` : authPhase === 'verify-two-factor' && pendingAuth?.method === 'totp' ? 'Enter the six-digit code from your authenticator app or an unused recovery code.' : authPhase === 'verify-two-factor' ? 'Enter the sign-in code sent to your verified email.' : authMode === 'signup' ? 'Verify your email, then add friends and start talking.' : 'Sign in with your username or verified email.';
  const fields = verification
    ? `<label>${authPhase === 'verify-two-factor' && pendingAuth?.method === 'totp' ? 'Authenticator or recovery code' : 'Email code'}<input name="code" required ${authPhase === 'verify-two-factor' && pendingAuth?.method === 'totp' ? 'autocomplete="one-time-code" maxlength="19" placeholder="6-digit or recovery code"' : 'inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" minlength="6" maxlength="6" placeholder="6-digit code"'}/></label>`
    : authMode === 'signup'
      ? '<label>Username<input name="username" required minlength="3" maxlength="24" pattern="[A-Za-z0-9._]+" autocomplete="username" placeholder="Your username"/></label><label>Email<input name="email" type="email" required maxlength="254" autocomplete="email" placeholder="you@example.com"/></label><label>Password<input name="password" required minlength="10" maxlength="128" type="password" autocomplete="new-password" placeholder="At least 10 characters"/></label><small>Usernames are 3–24 characters: letters, numbers, dots, and underscores.</small>'
      : '<label>Username or email<input name="username" required autocomplete="username" placeholder="Username or email"/></label><label>Password<input name="password" required minlength="10" maxlength="128" type="password" autocomplete="current-password" placeholder="Your password"/></label>';
  app.innerHTML = `<main class="auth-page"><section class="auth-card"><div class="auth-brand"><img src="/pulse-mark.svg" alt=""><span>Umbra</span></div><div class="eyebrow">YOUR SPACE, YOUR PEOPLE</div><h1>${title}</h1><p class="auth-subtitle">${subtitle}</p><form id="auth-form" class="auth-form">${fields}<p class="form-error">${esc(authError)}</p><button class="primary-button" type="submit" ${busy ? 'disabled' : ''}>${busy ? 'Please wait…' : authPhase === 'verify-email' ? 'Verify email' : authPhase === 'verify-two-factor' ? 'Verify and sign in' : authMode === 'signup' ? 'Send verification code' : 'Sign in'}</button></form>${verification ? `<div class="auth-switch">${authPhase === 'verify-email' ? '<button id="auth-resend">Resend code</button>' : ''}<button id="auth-back">Back</button></div>` : `<div class="auth-switch">${authMode === 'signup' ? 'Already have an account?' : 'New to Umbra?'} <button id="auth-switch">${authMode === 'signup' ? 'Sign in' : 'Create an account'}</button></div>`}<footer>Umbra is in early access. Messages are stored on the Umbra server.</footer></section></main>`;
  if (authMode === 'login' && authPhase === 'credentials') {
    app.querySelector('#auth-form')?.insertAdjacentHTML('afterend', '<div class="auth-switch"><button type="button" id="forgot-password">Forgot password?</button></div>');
    if (window.location.origin === UMBRA_ORIGIN) app.querySelector('#auth-form')?.insertAdjacentHTML('afterend', `<div class="auth-switch"><a href="${PREVIOUS_UMBRA_ORIGIN}/?move-browser-key">Move a browser key from the old address</a></div>`);
    app.querySelector('#forgot-password')?.addEventListener('click', () => { passwordResetOpen = true; passwordResetStage = 'email'; passwordResetChallenge = ''; renderAuth(); });
  }
  app.querySelector<HTMLButtonElement>('#auth-switch')?.addEventListener('click', () => { authMode = authMode === 'signup' ? 'login' : 'signup'; authPhase = 'credentials'; pendingAuth = undefined; authError = ''; renderAuth(); });
  app.querySelector<HTMLButtonElement>('#auth-back')?.addEventListener('click', () => { authPhase = 'credentials'; pendingAuth = undefined; authError = ''; renderAuth(); });
  app.querySelector<HTMLButtonElement>('#auth-resend')?.addEventListener('click', async () => {
    if (!pendingAuth?.email) return;
    busy = true; authError = ''; renderAuth();
    try { const result = await api<{ challengeId: string }>('/auth/email-code', { method: 'POST', body: JSON.stringify({ email: pendingAuth.email, username: pendingAuth.username, purpose: 'signup' }) }); pendingAuth.challengeId = result.challengeId; }
    catch (error) { authError = error instanceof Error ? error.message : 'Could not resend code.'; }
    finally { busy = false; renderAuth(); }
  });
  app.querySelector<HTMLFormElement>('#auth-form')!.onsubmit = async e => {
    e.preventDefault(); const form = new FormData(e.currentTarget as HTMLFormElement); busy = true; authError = ''; renderAuth();
    try {
      if (authPhase === 'credentials' && authMode === 'signup') {
        const email = String(form.get('email') || '').trim().toLowerCase(); const username = String(form.get('username') || '').trim(); const password = String(form.get('password') || '');
        const result = await api<{ challengeId: string }>('/auth/email-code', { method: 'POST', body: JSON.stringify({ email, username, purpose: 'signup' }) });
        pendingAuth = { challengeId: result.challengeId, email, username, password }; authPhase = 'verify-email';
      } else if (authPhase === 'credentials') {
        const result = await api<{ token?: string; user?: User; requiresTwoFactor?: boolean; challengeId?: string; method?: 'email' | 'totp' }>('/login', { method: 'POST', body: JSON.stringify({ username: form.get('username'), password: form.get('password') }) });
        if (result.requiresTwoFactor && result.challengeId) { pendingAuth = { challengeId: result.challengeId, method: result.method || 'email' }; authPhase = 'verify-two-factor'; }
        else if (result.token && result.user) await completeSignIn({ token: result.token, user: result.user });
      } else if (pendingAuth) {
        if (authPhase === 'verify-two-factor' && pendingAuth.method === 'totp') {
          const verified = await api<{ token: string; user: User }>('/auth/totp/login', { method: 'POST', body: JSON.stringify({ challengeId: pendingAuth.challengeId, code: form.get('code') }) });
          await completeSignIn(verified);
        } else {
          const verified = await api<{ emailProof?: string; token?: string; user?: User }>('/auth/verify-code', { method: 'POST', body: JSON.stringify({ challengeId: pendingAuth.challengeId, code: form.get('code') }) });
          if (authPhase === 'verify-email' && verified.emailProof) {
          const created = await api<{ token: string; user: User }>('/signup', { method: 'POST', body: JSON.stringify({ username: pendingAuth.username, email: pendingAuth.email, password: pendingAuth.password, emailProof: verified.emailProof }) });
          await completeSignIn(created);
          } else if (authPhase === 'verify-two-factor' && verified.token && verified.user) await completeSignIn({ token: verified.token, user: verified.user });
        }
      }
    } catch (error) { authError = error instanceof Error ? error.message : 'Umbra could not complete that request.'; }
    finally { busy = false; if (!me) renderAuth(); }
  };
}

async function completeSignIn(result: { token: string; user: User }) {
  token = result.token; me = await hydrateProfile(result.user); presencePreference = me.presencePreference || 'online'; lastUserActivity = Date.now(); localStorage.setItem('pulse.authToken', token); pendingAuth = undefined; authPhase = 'credentials';
  try { await initializeAccountCrypto(me); } catch (error) { notice = `Encryption setup failed: ${error instanceof Error ? error.message : 'try signing in again'}`; }
  await syncPresence();
  await refreshFriends(); render();
}

async function fetchProfile(user: User): Promise<User> {
  const result = await api<{ profile: Pick<User, 'displayName' | 'bio' | 'avatar' | 'banner'> }>(`/profile/${encodeURIComponent(user.id)}`);
  return { ...user, ...result.profile };
}
async function hydrateProfile(user: User): Promise<User> {
  try { return await fetchProfile(user); } catch { return user; }
}
async function refreshFriends() {
  const previous = new Map(friends.friends.map(friend => [friend.id, friend]));
  const updated = await api<Friends>('/friends');
  updated.friends = await Promise.all(updated.friends.map(async friend => {
    const cached = previous.get(friend.id);
    return cached && cached.profileVersion === friend.profileVersion ? { ...friend, avatar: cached.avatar, banner: cached.banner } : hydrateProfile(friend);
  }));
  friends = updated;
  try { const result = await api<{ blockedUsers: string[]; users: User[] }>('/blocks'); blockedUsers = result.blockedUsers || []; blockedProfiles = result.users || []; } catch { blockedUsers = []; blockedProfiles = []; }
  if (activeFriend) activeFriend = friends.friends.find(friend => friend.id === activeFriend!.id) || activeFriend;
  if (callFriend) callFriend = friends.friends.find(friend => friend.id === callFriend!.id) || callFriend;
  await refreshGroups();
  await refreshServers();
}
async function syncPresence() {
  if (!me || !token) return;
  lastPresencePing = Date.now();
  try {
    const result = await api<{ user: User }>('/presence', { method: 'POST', body: JSON.stringify({ presence: presencePreference, customStatus: me.customStatus || '', active: !document.hidden && Date.now() - lastUserActivity < 5 * 60_000 }) });
    me = { ...me, ...result.user };
  } catch { /* Presence refresh is best effort; chat and calls remain usable. */ }
}
async function refreshGroups() {
  try {
    const previous = new Map(groups.flatMap(group => group.members.map(member => [member.id, member] as const)));
    const result = await api<{ groups: GroupChat[] }>('/groups');
    groups = await Promise.all(result.groups.map(async group => ({ ...group, members: await Promise.all(group.members.map(async member => { if (member.id === me?.id) return me; const cached = previous.get(member.id); return cached && cached.profileVersion === member.profileVersion ? { ...member, avatar: cached.avatar, banner: cached.banner, bio: cached.bio } : hydrateProfile(member); })) })));
    if (activeGroup) activeGroup = groups.find(group => group.id === activeGroup!.id) || activeGroup;
  } catch { groups = []; }
}
async function refreshServers() {
  try {
    const previousLayout = JSON.stringify(servers.map(server => [server.id, server.name, server.categories, server.channels, server.memberRoles]));
    const result = await api<{ servers: PulseServer[] }>('/servers');
    servers = await Promise.all(result.servers.map(async server => ({
      ...server,
      members: await Promise.all(server.members.map(async member => member.id === me?.id ? me : hydrateProfile(member))),
    }))) as PulseServer[];
    if (activeServer) {
      activeServer = servers.find(server => server.id === activeServer!.id);
      if (!activeServer) { activeGroup = undefined; messages = []; }
      else if (activeGroup) {
        const channel = activeServer.channels.find(item => item.id === activeGroup!.id) || activeServer.channels[0];
        activeGroup = channel && channel.accessible !== false ? { id: channel.id, name: channel.name, members: channelMembers(activeServer, channel) } : undefined;
        if (!activeGroup) messages = [];
      }
    }
    if (callServer) {
      callServer = servers.find(server => server.id === callServer!.id) || callServer;
      if (!callServer.channels.some(channel => channel.id === callServerChannel?.id && channel.accessible !== false)) leaveCall();
      if (callGroup && callServer) callGroup = { ...callGroup, members: callServer.members };
    }
    if (previousLayout !== JSON.stringify(servers.map(server => [server.id, server.name, server.categories, server.channels, server.memberRoles])) && activeServer && !serverSettingsOpen) render();
  } catch { servers = []; }
}
const displayName = (user: User) => user.displayName?.trim() || user.username;
const avatar = (user: User, className = '') => `<span class="avatar ${className}"${user.avatar ? ` style="background-image:url('${esc(user.avatar)}');background-size:cover;background-position:center;color:transparent"` : ''}>${user.avatar ? '' : esc(displayName(user)[0]?.toUpperCase() || '?')}</span>`;
const attachmentPrefix = 'PULSE_ATTACHMENT_V1:';
const attachmentV2Prefix = 'PULSE_ATTACHMENT_V2:';
function messageBody(text: string) {
  const content = messageContent(text);
  if (!text.startsWith(attachmentV2Prefix)) return content;
  try {
    const { id } = JSON.parse(text.slice(attachmentV2Prefix.length));
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return content;
    const state = attachmentDownloads.get(id);
    const attribute = !runningInTauri && (state?.state === 'ready' || state?.state === 'requested') ? 'data-browser-save' : 'data-attachment-download';
    const downloadable = content.replace(/<a (?![^>]*data-browser-save)(?=[^>]*\bdownload=)/g, `<a ${attribute}="${id}" `);
    return `${downloadable}<p class="attachment-transfer-status" data-download-status="${id}" data-state="${state?.state || ''}" role="status" ${state ? '' : 'hidden'}>${state ? esc(downloadLabel(state)) : ''}</p>`;
  } catch { return content; }
}
function messageContent(text: string) {
  if (text.startsWith(attachmentV2Prefix)) {
    try {
      const file = JSON.parse(text.slice(attachmentV2Prefix.length)) as { id?: string; name?: string; type?: string; size?: number; chunkCount?: number; ivPrefix?: string; chunkHashes?: string[] };
      const allowed = attachmentTypes;
      if (!file.id || !/^[a-f0-9]{32}$/.test(file.id) || !file.name || !allowed.includes(file.type || '') || !Number.isSafeInteger(file.size) || file.size! <= 0 || file.size! > maxAttachmentBytes || (file.chunkCount !== undefined && (!Number.isSafeInteger(file.chunkCount) || file.chunkCount !== Math.ceil(file.size! / attachmentChunkBytes) || !file.ivPrefix || bytesFromBase64(file.ivPrefix).length !== 8))) throw new Error('invalid attachment');
      const type = file.type!; const name = esc(file.name.slice(0, 120)); const url = attachmentUrlCache.get(file.id);
      if (!url && type.startsWith('video/')) {
        const transfer = previewTransfers.get(file.id);
        const error = transfer?.error;
        const status = error || (transfer ? `Preparing video preview · ${transfer.percent}%` : `${formatFileSize(file.size!)} · preview loads when visible`);
        return `<div class="video-preview-card" data-video-preview="${esc(file.id)}"><div class="video-preview-thumb"><button type="button" class="video-preview-play ${error ? '' : 'loading'}" data-attachment-load="${esc(file.id)}" aria-label="${error ? 'Retry video preview' : 'Preparing video preview'}" title="${error ? 'Retry video preview' : 'Preparing video preview'}" ${error ? '' : 'disabled'}>${error ? 'Retry' : '…'}</button><small>VIDEO</small></div><div class="video-preview-info"><strong>${name}</strong><small data-video-progress="${esc(file.id)}" ${error ? 'role="alert"' : 'role="status"'}>${esc(status)}</small><div class="video-preview-actions">${attachmentDownloadControl(file.id, file.name)}</div></div></div>`;
      }
      if (!url) return `<button type="button" class="attachment-load" data-attachment-load="${esc(file.id)}">${type.startsWith('image/') ? 'Load image' : 'Download file'} · ${name} <span>${formatFileSize(file.size!)}</span></button>`;
      if (type.startsWith('video/')) return `<div class="message-attachment"><div class="video-player-shell" data-video-shell="${esc(file.id)}"><video class="message-attachment-video" data-video-file="${esc(file.id)}" preload="metadata" playsinline webkit-playsinline tabindex="0" aria-label="${name}. Press Space to play or pause; arrow keys seek or adjust volume." src="${esc(url)}"></video>${attachmentDownloadControl(file.id, file.name)}<button type="button" class="video-center-play" data-video-play aria-label="Play video" title="Play video">▶</button><div class="pulse-video-controls"><button type="button" class="video-toggle" data-video-toggle aria-label="Play video" title="Play / pause">${videoPlayIcon}</button><span class="video-time" data-video-time>0:00 / --:--</span><input class="video-seek" data-video-seek type="range" min="0" max="1000" value="0" aria-label="Seek video"><button type="button" class="video-volume-toggle" data-video-volume-toggle aria-label="Mute video" title="Mute">${videoVolumeIcon(false)}</button><input class="video-volume" data-video-volume type="range" min="0" max="1" step="0.05" value="1" aria-label="Video volume"><button type="button" class="video-compatibility" data-video-compatibility aria-label="Toggle compatibility video display" aria-pressed="false" title="Try compatibility display if the picture is black"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 4h18v13H3V4Zm5 17h8m-4-4v4M7 8h10m-10 4h6"/></svg></button><button type="button" class="video-fullscreen" data-video-fullscreen aria-label="Fullscreen" title="Fullscreen">${videoFullscreenIcon}</button></div></div><p class="video-playback-error" ${videoValidationErrors.has(file.id) ? '' : 'hidden'}>${esc(videoValidationErrors.get(file.id) || '')}</p></div>`;
      if (type.startsWith('image/')) return `<div class="message-attachment"><a href="${esc(url)}" download="${name}"><img class="message-attachment-image" src="${esc(url)}" alt="${name}"/></a><a class="attachment-name" href="${esc(url)}" download="${name}">${name}</a></div>`;
      return `<div class="message-attachment-file"><span class="attachment-file-icon">${type === 'application/pdf' ? 'PDF' : 'TXT'}</span><a href="${esc(url)}" download="${name}">${name}</a></div>`;
    } catch { return '<p>Could not display this attachment.</p>'; }
  }
  if (!text.startsWith(attachmentPrefix)) return `<p>${esc(text)}</p>`;
  try {
    const file = JSON.parse(text.slice(attachmentPrefix.length)) as { name?: string; type?: string; data?: string };
    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', 'text/plain'];
    if (!file.name || !allowed.includes(file.type || '') || !file.data || !/^data:(?:image\/(?:png|jpeg|webp|gif)|application\/pdf|text\/plain);base64,[A-Za-z0-9+/]+={0,2}$/.test(file.data) || !file.data.startsWith(`data:${file.type};base64,`)) throw new Error('invalid attachment');
    const name = esc(file.name.slice(0, 120)); const url = esc(file.data);
    if ((file.type || '').startsWith('image/')) return `<div class="message-attachment"><a href="${url}" download="${name}"><img class="message-attachment-image" src="${url}" alt="${name}"/></a><a class="attachment-name" href="${url}" download="${name}">${name}</a></div>`;
    return `<div class="message-attachment-file"><span class="attachment-file-icon">${file.type === 'application/pdf' ? 'PDF' : 'TXT'}</span><a href="${url}" download="${name}">${name}</a></div>`;
  } catch { return '<p>Could not display this attachment.</p>'; }
}
function readImage(file: File | undefined, maxBytes: number, label: string, allowGif = false): Promise<string | undefined> {
  if (!file) return Promise.resolve(undefined);
  if (!['image/png', 'image/jpeg', 'image/webp', ...(allowGif ? ['image/gif'] : [])].includes(file.type)) return Promise.reject(new Error(`${label} must be PNG, JPEG, WebP${allowGif ? ', or GIF' : ''}.`));
  if (file.size > maxBytes) return Promise.reject(new Error(`${label} must be smaller than ${Math.round(maxBytes / 1024)} KB.`));
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error(`Could not read ${label.toLowerCase()}.`)); reader.readAsDataURL(file); });
}
const fetchFriendKey = async (userId: string) => (await api<{ publicKey: JsonWebKey }>(`/keys/${encodeURIComponent(userId)}`)).publicKey;
async function initializeAccountCrypto(user: User) {
  cryptoReady = false;
  const movingAddress = sendingBrowserKey || window.location.origin === UMBRA_ORIGIN;
  const protectKey = movingAddress || umbraConnection || sessionStorage.getItem('pulse.umbra-protect-key');
  const registeredKey = protectKey && user.encryptionReady ? await fetchFriendKey(user.id) : undefined;
  await initializeIdentity(user.id, async publicKey => { await api('/keys', { method: 'POST', body: JSON.stringify({ publicKey }) }); }, registeredKey,
    movingAddress ? 'Move your browser key from the old Umbra address to open your existing chats.' : undefined);
  cryptoReady = true;
}
async function refreshMessages(target: User | GroupChat | undefined = activeGroup || activeFriend) {
  if (!target) { messages = []; return; }
  const isGroup = 'members' in target;
  const result = await api<{ messages: ChatMessage[] }>(isGroup ? `/groups/${encodeURIComponent(target.id)}/messages` : `/messages?with=${encodeURIComponent(target.username)}`);
  if (!isGroup) await refreshUnread();
  const decrypted = await Promise.all(result.messages.map(async message => {
    const previousMessage = messages.find(item => item.id === message.id);
    if (previousMessage && previousMessage.editedAt !== message.editedAt) decryptedCache.delete(message.id);
    const senderProfile = message.from.id === me!.id ? me! : isGroup ? target.members.find(member => member.id === message.from.id) || message.from : target;
    const from = { ...message.from, displayName: senderProfile.displayName || message.from.displayName, avatar: senderProfile.avatar, banner: senderProfile.banner, bio: senderProfile.bio };
    message = { ...message, from };
    if (message.encryptionVersion === 2) return { ...message, text: 'This message was sent before your account had group encryption set up.' };
    const fromUmbra = message.encryptionVersion === 3 && /^[a-f0-9]{32}$/.test(message.umbraNonce || '');
    if ((message.encryptionVersion !== 1 && !fromUmbra) || !message.ciphertext || !message.iv) return { ...message, text: 'This older message was sent before encryption was enabled.' };
    if (decryptedCache.has(message.id)) return { ...message, text: decryptedCache.get(message.id)! };
    try {
      // Direct-message senders decrypt their own copy using the conversation peer's key.
      // Group messages already have a per-member envelope, so each client uses its sender's key.
      const decryptionPeerId = !isGroup && message.from.id === me!.id && !message.selfCopy ? target.id : message.from.id;
      const text = await decryptMessage(me!.id, decryptionPeerId, message.iv, message.ciphertext, fetchFriendKey, fromUmbra ? message.umbraNonce : undefined);
      if (fromUmbra && !text.startsWith(attachmentV2Prefix)) throw new Error('This clip could not be opened.');
      decryptedCache.set(message.id, text);
      if (!fromUmbra && !isGroup && message.from.id === me!.id && !message.selfCopy && message.iv && message.ciphertext && !senderEnvelopeMigrations.has(message.id)) {
        senderEnvelopeMigrations.add(message.id);
        void encryptMessage(me!.id, me!.id, text, fetchFriendKey)
          .then(selfEnvelope => api(`/messages/${encodeURIComponent(message.id)}`, { method: 'PATCH', body: JSON.stringify({ iv: message.iv, ciphertext: message.ciphertext, selfEnvelope }) }))
          .catch(() => undefined)
          .finally(() => senderEnvelopeMigrations.delete(message.id));
      }
      return { ...message, text };
    } catch (error) { return { ...message, text: error instanceof Error ? error.message : 'Could not decrypt this message.' }; }
  }));
  if (isGroup ? activeGroup?.id !== target.id : activeFriend?.id !== target.id) return;
  const changed = decrypted.length !== messages.length || decrypted.some((message, index) => message.id !== messages[index]?.id || message.text !== messages[index]?.text || message.editedAt !== messages[index]?.editedAt);
  messages = decrypted;
  if (changed && me) render();
}
async function refreshUnread() {
  if (!me) return;
  const result = await api<{ unread: Record<string, number> }>('/messages/unread');
  unreadCounts = result.unread || {};
}
function openFriend(friend: User) { activeServer = undefined; activeGroup = undefined; activeFriend = friend; messageSearch = ''; editingMessageId = ''; void refreshMessages(friend).then(render).catch(e => { notice = e.message; render(); }); }
function openGroup(group: GroupChat) { activeServer = undefined; activeFriend = undefined; activeGroup = group; messages = []; messageSearch = ''; editingMessageId = ''; void refreshMessages(group).then(render).catch(e => { notice = e.message; render(); }); }
function openServer(server: PulseServer, channelId = server.channels.find(item => item.type === 'text' && item.accessible !== false)?.id) {
  const channel = server.channels.find(item => item.id === channelId && item.accessible !== false) || server.channels.find(item => item.type === 'text' && item.accessible !== false);
  if (activeServer?.id !== server.id) managingServerRoles = false;
  activeServer = server; activeFriend = undefined; activeGroup = channel && channel.accessible !== false ? { id: channel.id, name: channel.name, members: channelMembers(server, channel) } : undefined;
  settingsOpen = false; messages = []; messageSearch = ''; editingMessageId = '';
  if (activeGroup) void refreshMessages(activeGroup).then(render).catch(error => { notice = error.message; render(); }); else render();
}
function chatRoom(friend: User) { return `dm-${[me?.id, friend.id].sort().join('-')}`; }

async function cancelOutgoingCallInvite() {
  const id = outgoingCallInviteId; outgoingCallInviteId = '';
  if (id && token) try { await api(`/calls/invites/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch {}
}
async function refreshIncomingCall() {
  if (!me) return;
  if (callActiveState()) { incomingCall = undefined; return; }
  const result = await api<{ invites: IncomingCall[] }>('/calls/incoming');
  incomingCall = result.invites[0];
}
function callActiveState() { return voiceState === 'connected' || voiceState === 'waiting' || voiceState === 'connecting' || voiceState === 'reconnecting'; }
function callRailMarkup() {
  if (callActiveState() && (callFriend || callGroup)) return `<button type="button" class="rail-call-user" data-call-return title="Return to active call" aria-label="Return to active call">${callGroup ? groupChatIcon : avatar(callFriend!, 'rail-call-avatar')}<span class="rail-call-dot"></span></button>`;
  if (incomingCall) return `<button type="button" class="incoming-call-rail" data-join-call title="Join ${esc(displayName(incomingCall.caller))}'s call" aria-label="Join call with ${esc(displayName(incomingCall.caller))}"><span class="incoming-call-avatar">${avatar(incomingCall.caller, 'rail-call-avatar')}<span class="incoming-call-speaker" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4Z"/><path d="M16 9a5 5 0 0 1 0 6m2-9a9 9 0 0 1 0 12"/></svg></span></span><small>JOIN CALL</small></button>`;
  return '';
}
async function joinIncomingCall() {
  const invite = incomingCall;
  if (!invite || !me) return;
  try {
    const result = await api<{ caller: User }>(`/calls/invites/${encodeURIComponent(invite.id)}/accept`, { method: 'POST', body: '{}' });
    incomingCall = undefined;
    activeFriend = { ...invite.caller, ...result.caller }; activeGroup = undefined; messages = []; messageSearch = '';
    settingsOpen = false; friendsPanel = 'friends';
    await refreshMessages(activeFriend);
    render();
    await toggleCall(false);
  } catch (error) { incomingCall = undefined; showError(error); }
}

async function toggleCall(invitePeer = true) {
  if (callActiveState()) { voiceRoom = ''; voice.leave(); return; }
  if (!me || !activeFriend) return;
  if (!cryptoReady) { showError(new Error('This device’s encryption key is not ready. Sign out and back in, then retry.')); return; }
  const endpoint = signalUrl();
  try {
    const target = activeFriend;
    const key = await voiceEncryptionKey(me.id, target.id, fetchFriendKey);
    if (invitePeer) {
      const invite = await api<{ id: string }>('/calls/invite', { method: 'POST', body: JSON.stringify({ friendId: target.id }) });
      outgoingCallInviteId = invite.id;
    }
    callFriend = target;
    voiceRoom = chatRoom(target);
    callGroup = undefined; callServer = undefined; callServerChannel = undefined;
    await voice.join(endpoint, voiceRoom, target.id, token, key, 'dm', async peerId => voiceEncryptionKey(me!.id, peerId, fetchFriendKey));
  } catch (error) { await cancelOutgoingCallInvite(); showError(error); }
}
async function toggleGroupCall(group: GroupChat) {
  if (voiceState === 'connected' || voiceState === 'waiting' || voiceState === 'connecting' || voiceState === 'reconnecting') { voiceRoom = ''; voice.leave(); return; }
  if (!me) return;
  if (!cryptoReady) { showError(new Error('This device’s encryption key is not ready. Sign out and back in, then retry.')); return; }
  const endpoint = signalUrl();
  try {
    const callReadyMembers = group.members.filter(member => member.id !== me!.id && member.encryptionReady !== false);
    if (!callReadyMembers.length) throw new Error('At least one other group member needs to sign in with an updated Umbra client before you can call.');
    const key = await voiceEncryptionKey(me.id, callReadyMembers[0].id, fetchFriendKey);
    callFriend = undefined; callGroup = group; callServer = undefined; callServerChannel = undefined; voiceRoom = `group-${group.id}`;
    await voice.join(endpoint, voiceRoom, group.id, token, key, 'group', peerId => voiceEncryptionKey(me!.id, peerId, fetchFriendKey));
  } catch (error) { showError(error); }
}
async function joinServerVoice(server: PulseServer, channel: ServerChannel) {
  if (!me || channel.type !== 'voice') return;
  if (callServer?.id === server.id && callServerChannel?.id === channel.id && callActiveState()) { leaveCall(); return; }
  if (callActiveState()) voice.leave();
  try {
    callFriend = undefined; callServer = server; callServerChannel = channel;
    callGroup = { id: channel.id, name: channel.name, members: server.members };
    voiceRoom = `server-${server.id}-${channel.id}`;
    await voice.join(signalUrl(), voiceRoom, channel.id, token, undefined, 'server');
  } catch (error) { showError(error); }
}
function leaveCall() { void cancelOutgoingCallInvite(); voiceRoom = ''; callFriend = undefined; callGroup = undefined; callServer = undefined; callServerChannel = undefined; callParticipants = []; voice.leave(); }

function setupServerPanels() {
  if (pendingServerInvite && me && !serverInviteHandled) {
    serverInviteHandled = true;
    void api<{ server: PulseServer }>('/servers/join', { method: 'POST', body: JSON.stringify({ code: pendingServerInvite }) }).then(result => { if (!servers.some(item => item.id === result.server.id)) servers.push(result.server); openServer(result.server); }).catch(showError);
  }
  const server = activeServer; if (!server) return;
  const canManage = server.currentPermissions.includes('manage_channels');
  const openChannelCreator = (categoryId = '') => {
    creatingServerChannel = true; creatingServerRole = false; creatingServer = false; creatingGroup = false;
    invitingServerMember = false; serverSettingsOpen = false;
    render();
    const category = app.querySelector<HTMLSelectElement>('#create-server-channel select[name="categoryId"]');
    if (category) category.value = categoryId;
  };
  const categories = server.categories || [];
  const options = (selected = '') => `<option value="">No group</option>${categories.map(item => `<option value="${esc(item.id)}" ${item.id === selected ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}`;
  const update = (next: PulseServer) => { servers = servers.map(item => item.id === next.id ? next : item); activeServer = next; render(); };
  const request = async (path: string, body: unknown, method = 'PATCH') => {
    const result = await api<{ server: PulseServer }>(`/servers/${server.id}${path}`, { method, body: JSON.stringify(body) }); update(result.server);
  };
  app.querySelector('.server-sidebar-actions')?.remove();
  app.querySelector('#server-invite-form')?.remove();
  app.querySelector<HTMLButtonElement>('#server-menu-invite')?.addEventListener('click', () => { invitingServerMember = true; serverSettingsOpen = false; render(); });
  app.querySelector<HTMLButtonElement>('#server-menu-settings')?.addEventListener('click', () => { serverSettingsOpen = true; invitingServerMember = false; render(); });
  if (canManage) {
    const createChannel = document.createElement('button');
    createChannel.type = 'button';
    createChannel.textContent = 'Create channel';
    createChannel.onclick = () => openChannelCreator();
    app.querySelector('#server-menu-settings')?.before(createChannel);
  }
  const channelForm = app.querySelector('#create-server-channel');
  channelForm?.insertAdjacentHTML('afterbegin', `<label>Channel group<select name="categoryId">${options()}</select></label>`);
  channelForm?.querySelector('.creation-form-actions')?.insertAdjacentHTML('beforebegin', `<label class="role-permission"><input name="private" type="checkbox">Private channel</label><fieldset><legend>Allow roles (private channels)</legend>${server.roles.map(role => `<label class="role-permission"><input type="checkbox" name="roles" value="${role.id}">${esc(role.name)}</label>`).join('') || '<small>No roles yet.</small>'}</fieldset><fieldset><legend>Allow members (private channels)</legend>${server.members.filter(member => member.id !== server.ownerId).map(member => `<label class="role-permission"><input type="checkbox" name="users" value="${member.id}">${esc(displayName(member))}</label>`).join('')}</fieldset>`);
  const channelContainer = app.querySelector('.server-channel-group')?.parentElement;
  if (channelContainer && !managingServerRoles) {
    const rows = new Map(server.channels.map(channel => [channel.id, app.querySelector<HTMLElement>(`[data-server-${channel.type === 'voice' ? 'voice' : 'channel'}="${channel.id}"]`)]));
    const grouped = document.createElement('div'); grouped.className = 'channel-categories';
    for (const category of [{ id: '', name: 'Channels' }, ...categories]) {
      const section = document.createElement('section');
      section.innerHTML = `<button type="button" class="channel-category-toggle" aria-expanded="${!collapsedChannelGroups.has(category.id)}"><svg class="channel-chevron" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg><span>${esc(category.name)}</span></button>`;
      section.querySelector('button')!.onclick = () => { if (collapsedChannelGroups.has(category.id)) collapsedChannelGroups.delete(category.id); else collapsedChannelGroups.add(category.id); render(); };
      const heading = document.createElement('div');
      heading.className = 'channel-category-heading';
      heading.append(section.querySelector('button')!);
      if (canManage) {
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'channel-category-add';
        add.textContent = '+';
        add.setAttribute('aria-label', `Create channel in ${category.name}`);
        add.title = `Create channel in ${category.name}`;
        add.onclick = () => openChannelCreator(category.id);
        heading.append(add);
      }
      section.append(heading);
      for (const channel of server.channels.filter(item => (item.categoryId || '') === category.id)) {
        const row = rows.get(channel.id); if (!row) continue;
        const members: Element[] = []; let next = row.nextElementSibling;
        while (next?.classList.contains('voice-channel-member')) { members.push(next); next = next.nextElementSibling; }
        if (channel.private) row.querySelector('strong')?.insertAdjacentHTML('beforeend', ' <small title="Private channel">· private</small>');
        if (channel.accessible === false) (row as HTMLButtonElement).disabled = true;
        row.hidden = collapsedChannelGroups.has(category.id); section.append(row);
        members.forEach(member => { (member as HTMLElement).hidden = row.hidden; section.append(member); });
      }
      grouped.append(section);
    }
    channelContainer.querySelectorAll('.server-channel-group, .section-title').forEach(element => element.remove());
    channelContainer.append(grouped);
  }
  if (!serverSettingsOpen && !invitingServerMember) return;
  const inviteLink = `${hostedOrigin}/?invite=${encodeURIComponent(server.inviteCode)}`;
  const inviteBody = `<label class="invite-search">Search friends<input id="invite-friend-search" type="search" placeholder="Search your friends" autocomplete="off"></label><div class="invite-friend-list">${friends.friends.map(friend => {
    const joined = server.members.some(member => member.id === friend.id);
    return `<div class="invite-friend-row" data-invite-name="${esc(`${displayName(friend)} ${friend.username}`.toLowerCase())}">${avatarWithPresence(friend, 'tiny')}<span><strong>${esc(displayName(friend))}</strong><small>${esc(friend.customStatus || presenceLabel(friend.presence))}</small></span><button type="button" data-invite-friend="${esc(friend.id)}" ${joined ? 'disabled' : ''}>${joined ? 'Joined' : 'Invite'}</button></div>`;
  }).join('') || '<p>No friends yet. Share the invite link below.</p>'}</div><p id="invite-empty" hidden>No matching friends.</p><div class="invite-link-box"><label>Or send a server invite link<input readonly value="${esc(inviteLink)}" aria-label="Server invite link"></label><button type="button" id="copy-invite-link">Copy</button></div>`;
  const accessForms = canManage ? server.channels.map(channel => `<details class="channel-settings"><summary>${channel.type === 'voice' ? 'Voice' : '#'} ${esc(channel.name)}</summary><form data-channel-access="${channel.id}" class="creation-form"><label>Channel group<select name="categoryId">${options(channel.categoryId)}</select></label><label class="role-permission"><input type="checkbox" name="private" ${channel.private ? 'checked' : ''}>Private channel</label><p>Private channels are only available to the owner and the selected members or roles. Server permissions still apply.</p><fieldset><legend>Allowed roles</legend>${server.roles.map(role => `<label class="role-permission"><input type="checkbox" name="roles" value="${role.id}" ${(channel.allowedRoleIds || []).includes(role.id) ? 'checked' : ''}>${esc(role.name)}</label>`).join('') || '<small>No roles yet.</small>'}</fieldset><fieldset><legend>Allowed members</legend>${server.members.filter(member => member.id !== server.ownerId).map(member => `<label class="role-permission"><input type="checkbox" name="users" value="${member.id}" ${(channel.allowedUserIds || []).includes(member.id) ? 'checked' : ''}>${esc(displayName(member))}</label>`).join('')}</fieldset><button type="submit" class="primary-button">Save channel</button></form></details>`).join('') : '';
  const settingsBody = `${server.ownerId === me?.id ? `<form id="server-overview" class="creation-form"><label>Server name<input name="name" value="${esc(server.name)}" maxlength="60" required></label><button class="primary-button">Save server</button></form>` : `<p>${server.members.length} members · Server settings are managed by the owner.</p>`}${server.currentPermissions.includes('manage_roles') ? '<button type="button" class="create-role-trigger" id="settings-server-roles">Manage roles and permissions</button>' : ''}${canManage ? `<form id="create-channel-category" class="creation-form"><label>New channel group<input name="name" required maxlength="60" placeholder="e.g. Community"></label><button class="primary-button">Create group</button></form><h3>Channels and access</h3>${accessForms}` : ''}`;
  app.insertAdjacentHTML('beforeend', `<div class="creation-modal-layer"><section class="creation-modal server-dialog" role="dialog" aria-modal="true" aria-labelledby="creation-modal-title"><header><div><h2 id="creation-modal-title">${invitingServerMember ? `Invite friends to ${esc(server.name)}` : 'Server settings'}</h2><p>${invitingServerMember ? 'Invite your friends or share a link.' : esc(server.name)}</p></div><button type="button" id="creation-modal-close" aria-label="Close">×</button></header><div class="creation-modal-scroll">${invitingServerMember ? inviteBody : settingsBody}<p id="server-panel-error" role="alert"></p></div></section></div>`);
  const report = (error: unknown) => { const element = app.querySelector('#server-panel-error'); if (element) element.textContent = error instanceof Error ? error.message : 'Could not save changes.'; };
  app.querySelector<HTMLInputElement>('#invite-friend-search')?.addEventListener('input', event => { const query = (event.target as HTMLInputElement).value.toLowerCase(); let visible = 0; app.querySelectorAll<HTMLElement>('[data-invite-name]').forEach(row => { row.hidden = !row.dataset.inviteName!.includes(query); if (!row.hidden) visible++; }); app.querySelector<HTMLElement>('#invite-empty')!.hidden = visible > 0; });
  app.querySelector<HTMLButtonElement>('#copy-invite-link')?.addEventListener('click', async event => { try { await navigator.clipboard.writeText(inviteLink); (event.target as HTMLButtonElement).textContent = 'Copied!'; } catch (error) { report(error); } });
  app.querySelectorAll<HTMLButtonElement>('[data-invite-friend]').forEach(button => button.onclick = async () => { button.disabled = true; try { await request('/members', { userId: button.dataset.inviteFriend }, 'POST'); } catch (error) { button.disabled = false; report(error); } });
  app.querySelector('#settings-server-roles')?.addEventListener('click', () => { serverSettingsOpen = false; managingServerRoles = true; render(); });
  app.querySelector<HTMLFormElement>('#server-overview')?.addEventListener('submit', async event => { event.preventDefault(); try { await request('', { name: new FormData(event.currentTarget as HTMLFormElement).get('name') }); } catch (error) { report(error); } });
  app.querySelector<HTMLFormElement>('#create-channel-category')?.addEventListener('submit', async event => { event.preventDefault(); try { await request('/categories', { name: new FormData(event.currentTarget as HTMLFormElement).get('name') }, 'POST'); } catch (error) { report(error); } });
  app.querySelectorAll<HTMLFormElement>('[data-channel-access]').forEach(form => form.onsubmit = async event => { event.preventDefault(); const data = new FormData(form); try { await api(`/servers/${server.id}/channel-group`, { method: 'PATCH', body: JSON.stringify({ channelId: form.dataset.channelAccess, categoryId: data.get('categoryId') }) }); await request(`/channels/${form.dataset.channelAccess}/access`, { private: data.has('private'), allowedUserIds: data.getAll('users'), allowedRoleIds: data.getAll('roles') }); } catch (error) { report(error); } });
}

const maxAttachmentBytes = 750_000_000;
const attachmentChunkBytes = 8 * 1024 * 1024;
function formatFileSize(bytes: number) { return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`; }
function base64Bytes(bytes: Uint8Array) { let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary); }
function bytesFromBase64(value: string) { return Uint8Array.from(atob(value), character => character.charCodeAt(0)); }
async function rawAttachmentRequest(path: string, method: 'GET' | 'PUT', body?: ArrayBuffer): Promise<ArrayBuffer> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 90_000);
  try {
    const response = await fetch(`${apiBase}/api${path}`, { method, signal: controller.signal, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/octet-stream' } : {}) }, ...(body ? { body } : {}) });
    if (!response.ok) { const result = await response.json().catch(() => ({})); throw new Error(result.error || `Attachment transfer failed (${response.status}).`); }
    return await response.arrayBuffer();
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Attachment transfer timed out. Check your connection and retry.');
    throw error;
  } finally { window.clearTimeout(timeout); }
}
const attachmentTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', 'text/plain', 'video/mp4', 'video/webm', 'application/octet-stream'];
function attachmentMime(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase() || '';
  const known: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', txt: 'text/plain', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm' };
  return known[extension] || (attachmentTypes.includes(file.type) ? file.type : 'application/octet-stream');
}
async function sendAttachment(file: File, target: User | GroupChat, onProgress?: (uploaded: number, total: number) => void) {
  setAttachmentStatus(`Preparing ${file.name}…`);
  if (!cryptoReady) throw new Error('Encryption is not ready. Sign out and back in before sending files.');
  const type = attachmentMime(file);
  if (file.size > maxAttachmentBytes) throw new Error(`Attachments must be 750 MB or smaller (${file.name}).`);
  if (!file.size) throw new Error('Empty files cannot be sent.');
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const ivPrefix = crypto.getRandomValues(new Uint8Array(8)); const ivPrefixBase64 = base64Bytes(ivPrefix);
  const chunkCount = Math.ceil(file.size / attachmentChunkBytes);
  const group = 'members' in target ? target : undefined;
  const groupKey = group ? crypto.getRandomValues(new Uint8Array(32)) : undefined;
  const recipients = group?.members.filter(member => member.encryptionReady !== false);
  if (group && !recipients?.some(member => member.id === me!.id)) throw new Error('Your group encryption key is not ready.');
  await api('/attachments', { method: 'POST', body: JSON.stringify({ ...('username' in target ? { to: target.username } : { groupId: target.id }), id, size: file.size, ivPrefix: ivPrefixBase64 }) });
  const cipher = groupKey ? await createGroupAttachmentCipher(groupKey, target.id) : await createAttachmentCipher(me!.id, target.id, fetchFriendKey);
  const chunkHashes: string[] = new Array(chunkCount);
  let nextIndex = 0; let uploaded = 0;
  const uploadWorker = async () => {
    while (nextIndex < chunkCount) {
      const index = nextIndex++;
      const start = index * attachmentChunkBytes;
      const plaintext = await file.slice(start, Math.min(start + attachmentChunkBytes, file.size)).arrayBuffer();
      const [digest, encrypted] = await Promise.all([crypto.subtle.digest('SHA-256', plaintext), cipher.encrypt(id, ivPrefix, index, plaintext)]);
      chunkHashes[index] = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
      await rawAttachmentRequest(`/attachments/${id}/${index}`, 'PUT', encrypted);
      uploaded += Math.min(attachmentChunkBytes, file.size - start); setAttachmentStatus(`Uploading ${file.name} · ${Math.floor(uploaded / file.size * 100)}%`); onProgress?.(uploaded, file.size);
    }
  };
  // Wait for all active workers before retrying a failed file.
  const uploads = await Promise.allSettled(Array.from({ length: Math.min(4, chunkCount) }, uploadWorker));
  const failure = uploads.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
  const content = attachmentV2Prefix + JSON.stringify({ id, name: file.name.slice(0, 120), type, size: file.size, chunkCount, ivPrefix: ivPrefixBase64, chunkHashes, ...(groupKey ? { groupKey: base64Bytes(groupKey), groupId: target.id } : {}) });
  if (group) {
    const envelopes: Record<string, { iv: string; ciphertext: string }> = {};
    for (const member of recipients!) envelopes[member.id] = await encryptMessage(me!.id, member.id, content, fetchFriendKey);
    await api(`/groups/${group.id}/messages`, { method: 'POST', body: JSON.stringify({ envelopes }) });
  } else {
    const envelope = await encryptMessage(me!.id, target.id, content, fetchFriendKey);
    const selfEnvelope = await encryptMessage(me!.id, me!.id, content, fetchFriendKey);
    await api('/messages', { method: 'POST', body: JSON.stringify({ to: (target as User).username, ...envelope, selfEnvelope }) });
  }
  setAttachmentStatus(`Sent ${file.name}`);
}

async function loadAttachment(id: string, target: User | GroupChat, onProgress?: (percent: number) => void, messageText?: string) {
  const message = messageText ? { text: messageText } : messages.find(item => item.text.startsWith(attachmentV2Prefix) && item.text.includes(`"id":"${id}"`));
  if (!message) throw new Error('Attachment details are missing from this chat.');
  const meta = JSON.parse(message.text.slice(attachmentV2Prefix.length)) as { name: string; type: string; size: number; chunkCount?: number; ivPrefix?: string; chunkHashes?: string[]; groupKey?: string; groupId?: string; clipKey?: string };
  if ('members' in target && !meta.clipKey && (!meta.groupKey || meta.groupId !== target.id)) throw new Error('Group attachment encryption details are invalid.');
  const cached = attachmentUrlCache.get(id);
  if (cached) return { url: cached, name: meta.name };
  const pending = pendingAttachmentLoads.get(id);
  if (pending) return pending;
  const ownId = me!.id;
  const task = attachmentTransfers.run(async () => {
    if (me?.id !== ownId) throw new Error('Sign in again to download this attachment.');
    if (attachmentDownloads.get(id)?.state === 'queued') updateDownload(id, { state: 'downloading', percent: 0 });
    const progress = (percent: number) => {
      if (attachmentDownloads.get(id)?.state === 'downloading') updateDownload(id, { state: 'downloading', percent });
      onProgress?.(percent);
    };
    let blob: Blob;
    if (meta.chunkCount && meta.ivPrefix) {
      const cipher = meta.clipKey ? await createGroupAttachmentCipher(bytesFromBase64(meta.clipKey), 'umbra') : meta.groupKey && meta.groupId ? await createGroupAttachmentCipher(bytesFromBase64(meta.groupKey), meta.groupId) : await createAttachmentCipher(me!.id, target.id, fetchFriendKey); const ivPrefix = bytesFromBase64(meta.ivPrefix); const parts: Uint8Array[] = [];
      for (let start = 0; start < meta.chunkCount; start += 3) {
        const batch = Array.from({ length: Math.min(3, meta.chunkCount - start) }, (_, offset) => start + offset);
        const encryptedChunks = await Promise.all(batch.map(index => rawAttachmentRequest(`/attachments/${id}/${index}`, 'GET')));
        for (let offset = 0; offset < batch.length; offset++) {
          const plaintext = await cipher.decrypt(id, ivPrefix, batch[offset], encryptedChunks[offset]);
          if (meta.chunkHashes) {
            const actualHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', plaintext)), byte => byte.toString(16).padStart(2, '0')).join('');
            if (actualHash !== meta.chunkHashes[batch[offset]]) throw new Error(`Attachment data failed its integrity check at chunk ${batch[offset] + 1}. Download it again or resend the original.`);
          }
          parts.push(new Uint8Array(plaintext));
        }
        progress(Math.min(100, Math.round((start + batch.length) / meta.chunkCount * 100)));
      }
      const actualSize = parts.reduce((total, part) => total + part.byteLength, 0);
      if (actualSize !== meta.size) throw new Error(`This video is incomplete (${formatFileSize(actualSize)} of ${formatFileSize(meta.size)} downloaded).`);
      blob = new Blob(parts, { type: meta.type });
    } else {
      const encrypted = await api<{ iv: string; ciphertext: string }>(`/attachments/${id}`);
      const bytes = await decryptFile(me!.id, target.id, id, encrypted.iv, encrypted.ciphertext, fetchFriendKey);
      blob = new Blob([bytes], { type: meta.type });
      progress(100);
    }
    if (meta.type === 'video/mp4' || meta.type === 'video/webm') {
      const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
      const signature = meta.type === 'video/mp4'
        ? String.fromCharCode(...header.slice(4, 8)) === 'ftyp' || String.fromCharCode(...header.slice(4, 8)) === 'styp'
        : header.length >= 4 && header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3;
      if (!signature) videoValidationErrors.set(id, `The decrypted bytes do not have a ${meta.type === 'video/mp4' ? 'MP4' : 'WebM'} container signature. The original file may be damaged or mislabeled; you can still download it to inspect.`);
      else videoValidationErrors.delete(id);
    }
    const url = URL.createObjectURL(blob);
    attachmentUrlCache.set(id, url);
    return { url, name: meta.name };
  });
  pendingAttachmentLoads.set(id, task);
  try { return await task; }
  finally { if (pendingAttachmentLoads.get(id) === task) pendingAttachmentLoads.delete(id); }
}
async function downloadAttachment(id: string, target: User | GroupChat) {
  if (downloadActive(attachmentDownloads.get(id))) return;
  const messageText = messages.find(item => item.text.startsWith(attachmentV2Prefix) && item.text.includes(`"id":"${id}"`))?.text;
  if (!messageText) { showError(new Error('Attachment details are missing. Reopen the chat and retry.')); return; }
  const owner = me?.id;
  updateDownload(id, { state: 'queued', percent: 0 });
  try {
    await downloadQueue.run(async () => {
      if (!owner || me?.id !== owner) throw new Error('Sign in again to download this attachment.');
      const file = await loadAttachment(id, target, undefined, messageText);
      if (runningInTauri) {
        updateDownload(id, { state: 'saving', percent: 0 });
        const saved = await saveQueue.run(async () => {
          if (me?.id !== owner) throw new Error('Sign in again to save this download.');
          return saveDesktopDownload(file.url, file.name, percent => updateDownload(id, { state: 'saving', percent }));
        });
        updateDownload(id, { state: saved ? 'complete' : 'cancelled', percent: saved ? 100 : 0 });
      } else updateDownload(id, { state: 'ready', percent: 100 });
      if ((activeFriend || activeGroup)?.id === target.id) render();
    });
  } catch (error) {
    updateDownload(id, { state: 'error', percent: 0, error: error instanceof Error ? error.message : String(error) || 'Download failed. Try again.' });
    showError(error);
  }
}
async function prepareVideoPreview(id: string, target: User | GroupChat) {
  if (pendingAttachmentLoads.has(id)) return pendingAttachmentLoads.get(id);
  previewTransfers.set(id, { percent: 0 });
  try {
    const file = await loadAttachment(id, target, percent => {
      previewTransfers.set(id, { percent });
      const status = app.querySelector<HTMLElement>(`[data-video-progress="${id}"]`);
      if (status) status.textContent = `Preparing video preview · ${percent}%`;
    });
    previewTransfers.delete(id);
    if ((activeFriend || activeGroup)?.id === target.id) render();
    return file;
  } catch (error) {
    previewTransfers.set(id, { percent: 0, error: error instanceof Error ? error.message : 'Video download failed. Try again.' });
    if ((activeFriend || activeGroup)?.id === target.id) render();
    throw error;
  }
}
function formatVideoTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const total = Math.floor(seconds); const minutes = Math.floor(total / 60); const remainder = String(total % 60).padStart(2, '0');
  return minutes >= 60 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`;
}
const videoPlayIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7L8 5Z" fill="currentColor" stroke="none"/></svg>';
const videoPauseIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zm6 0h4v14h-4z" fill="currentColor" stroke="none"/></svg>';
const videoVolumeIcon = (muted: boolean) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4Z"/><${muted ? 'path d="m17 9 5 6m0-6-5 6"' : 'path d="M16 9a5 5 0 0 1 0 6m2-9a9 9 0 0 1 0 12"'}/></svg>`;
const videoFullscreenIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/></svg>';
const downloadAttachmentIcon = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5"/></svg>';
const downloadCompleteIcon = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>';
const removeAttachmentIcon = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13M10 10v7m4-7v7"/></svg>';
function reportInlineVideoError(video: HTMLVideoElement, error?: unknown) {
  const status = video.closest('.message-attachment')?.querySelector<HTMLElement>('.video-playback-error');
  if (!status) return;
  const validation = videoValidationErrors.get(video.dataset.videoFile || '');
  const mediaCode = video.error?.code;
  const detail = error instanceof Error ? error.name : '';
  status.textContent = validation || (mediaCode === MediaError.MEDIA_ERR_NETWORK
    ? 'The video data could not be read. Try Download video and compare the saved file size.'
    : mediaCode === MediaError.MEDIA_ERR_DECODE || mediaCode === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED || detail === 'NotSupportedError'
      ? 'The file passed its container check, but Windows could not decode its video codec. Download it and open it in a player that supports this codec.'
      : detail === 'NotAllowedError'
        ? 'Playback was blocked by the app. Press the play button again.'
        : 'Umbra could not play this file. The download button is available below.');
  status.hidden = false;
}
async function playInlineVideo(video: HTMLVideoElement) {
  const play = video.closest('.video-player-shell')?.querySelector<HTMLButtonElement>('[data-video-play]');
  if (video.ended) video.currentTime = 0;
  try { await video.play(); if (play) { play.textContent = '▶'; play.setAttribute('aria-label', 'Play video'); } }
  catch (error) { reportInlineVideoError(video, error); }
}

let renderAfterVideoFullscreen = false;
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && renderAfterVideoFullscreen) { renderAfterVideoFullscreen = false; render(); }
});

function render() {
  if (document.fullscreenElement?.classList.contains('video-player-shell')) { renderAfterVideoFullscreen = true; return; }
  previewObserver?.disconnect();
  previewObserver = undefined;
  if (!me) { renderAuth(); return; }
  if (sendingBrowserKey) { showBrowserKeyMove(app, me.id); return; }
  if (umbraConnection) {
    showUmbraApproval(app, umbraConnection, me, cryptoReady, api, () => {
      umbraConnection = undefined;
      render();
    });
    return;
  }
  if (settingsOpen) { renderSettings(); return; }
  const videoPlayback = new Map(Array.from(app.querySelectorAll<HTMLVideoElement>('.message-attachment-video')).map(video => [video.dataset.videoFile || '', { currentTime: video.currentTime, paused: video.paused }] as const).filter(([id]) => !!id));
  const retainedPlayers = new Map(Array.from(app.querySelectorAll<HTMLElement>('[data-video-shell]')).map(shell => [shell.dataset.videoShell!, shell]));
  app.classList.remove('settings-view');
  const draft = app.querySelector<HTMLInputElement>('#message-input')?.value || '';
  const wasComposing = document.activeElement === app.querySelector<HTMLInputElement>('#message-input');
  const friend = activeFriend;
  const group = activeGroup;
  const conversation = friend || group;
  const callActive = voiceState === 'connected' || voiceState === 'waiting' || voiceState === 'connecting' || voiceState === 'reconnecting';
  const callVisible = callActive && (callServer ? activeServer?.id === callServer.id : ((!!friend && friend.id === callFriend?.id) || (!!group && group.id === callGroup?.id)));
  const screenSize = screenResolution === '720' ? { width: 1280, height: 720 } : screenResolution === '1440' ? { width: 2560, height: 1440 } : { width: 1920, height: 1080 };
  const screenShareSettings: ScreenShareSettings = { ...screenSize, fps: Number(screenFps) };
  const resolutionOptions = [['720', '720p'], ['1080', '1080p'], ['1440', '1440p']].map(([value, label]) => `<option value="${value}" ${screenResolution === value ? 'selected' : ''}>${label}</option>`).join('');
  const fpsOptions = ['15', '30', '60'].map(value => `<option value="${value}" ${screenFps === value ? 'selected' : ''}>${value} FPS</option>`).join('');
  const callMember = (userId: string) => callGroup?.members.find(member => member.id === userId) || (callFriend?.id === userId ? callFriend : undefined);
  const activeCallUsers = callGroup ? [me!, ...callParticipants.map(peer => callMember(peer.userId)).filter((member): member is User => !!member)] : [me!, ...(callFriend ? [callFriend] : [])];
  const callTitle = callServer && callServerChannel ? `${callServer.name} · ${callServerChannel.name}` : callGroup?.name || (callFriend ? displayName(callFriend) : 'Voice call');
  const callAvatars = activeCallUsers.slice(0, 5).map((member, index) => avatar(member, `active-call-avatar ${index === 0 ? 'call-self-avatar' : `call-peer-avatar ${voiceState === 'connected' ? 'connected' : ''}`}`)).join('');
  const callBar = callVisible ? `<section class="active-call-bar" aria-label="Voice call controls"><div class="active-call-info"><div class="active-call-avatars">${callAvatars}${activeCallUsers.length > 5 ? `<span class="call-avatar-overflow">+${activeCallUsers.length - 5}</span>` : ''}</div><div class="active-call-copy"><span class="call-context">${callGroup ? 'GROUP VOICE CALL' : 'DIRECT VOICE CALL'}</span><strong>${esc(callTitle)}</strong><span class="call-connection"><span class="call-live-dot ${voiceState === 'connected' ? 'connected' : ''}"></span>${esc(voiceState === 'connected' ? `${callParticipants.length + 1} in call` : voiceState === 'reconnecting' ? 'Reconnecting…' : voiceState === 'connecting' ? 'Connecting…' : callParticipants.length ? 'Connecting to group…' : 'Waiting for someone to join…')}</span></div></div><div class="active-call-actions"><div class="stream-menu-wrap"><div class="stream-split"><button type="button" id="screen-share-button" class="call-control compact screen-share-button ${screenSharing ? 'sharing' : ''}" aria-label="${screenSharing ? 'Stop screen share' : 'Share screen'}" title="${screenSharing ? 'Stop sharing' : 'Share screen'}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4m-2-8 2-2 2 2m-2-2v5"/></svg><span>${screenSharing ? 'Stop sharing' : 'Share screen'}</span></button><button type="button" id="screen-quality-toggle" class="stream-quality-toggle" aria-label="Stream quality settings" aria-expanded="${screenQualityOpen}" title="Stream settings"><span>⌄</span></button></div>${screenQualityOpen ? `<div class="screen-quality-menu" role="group" aria-label="Stream quality settings"><strong>Stream quality</strong><label><span>Resolution</span><select id="screen-resolution" aria-label="Screen resolution">${resolutionOptions}</select></label><label><span>Frame rate</span><select id="screen-fps" aria-label="Screen frame rate">${fpsOptions}</select></label></div>` : ''}</div><button type="button" id="watch-screen-button" class="call-control compact watch-screen-button ${screenViewOpen ? 'active' : ''}" aria-label="${screenViewOpen ? 'Hide screen share' : 'Watch screen share'}" title="${screenViewOpen ? 'Hide screen share' : 'Watch screen share'}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/></svg><span>${screenViewOpen ? 'Hide screen' : 'Watch screen'}</span></button><button type="button" id="call-mute" class="call-control compact call-mute-button ${voiceMuted ? 'muted' : ''}" aria-label="${voiceMuted ? 'Unmute microphone' : 'Mute microphone'}" title="${voiceMuted ? 'Unmute microphone' : 'Mute microphone'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4m-4 0h8"/>${voiceMuted ? '<path d="m4 4 16 16"/>' : ''}</svg><span>${voiceMuted ? 'Unmute' : 'Mute'}</span></button><button type="button" id="call-deafen" class="call-control compact call-deafen-button ${voiceDeafened ? 'deafened' : ''}" aria-label="${voiceDeafened ? 'Undeafen' : 'Deafen'}" title="${voiceDeafened ? 'Turn audio back on' : 'Deafen'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13a9 9 0 0 1 18 0v5h-5v-6h5M3 12h5v6H3v-5"/>${voiceDeafened ? '<path d="m4 4 16 16"/>' : ''}</svg><span>${voiceDeafened ? 'Undeafen' : 'Deafen'}</span></button><span class="call-action-divider"></span><button type="button" id="call-leave" class="call-control compact leave-call" aria-label="Leave call" title="Leave call"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 15.5c4.9-4.4 13.1-4.4 18 0l-2.3 3.2a1.5 1.5 0 0 1-1.8.5l-2.4-1a1.5 1.5 0 0 1-.9-1.4v-1.1a11 11 0 0 0-3.2 0v1.1a1.5 1.5 0 0 1-.9 1.4l-2.4 1a1.5 1.5 0 0 1-1.8-.5L3 15.5Z"/></svg><span>Leave</span></button></div></section>` : '';
  const callParticipantBar = callVisible ? `<section class="call-participant-bar" aria-label="People in ${esc(callTitle)}"><div class="call-participant-bar-heading"><strong>IN THE CALL</strong><span>${activeCallUsers.length} ${activeCallUsers.length === 1 ? 'person' : 'people'}</span></div><div class="call-participant-list">${activeCallUsers.map(member => { const self = member.id === me!.id; const participant = callParticipants.find(peer => peer.userId === member.id); const connected = self || !!participant; const voiceVolume = voice.getParticipantVolume(member.id); const streamVolume = voice.getParticipantVolume(member.id, true); return `<div class="call-person ${connected ? 'connected' : 'waiting'}">${avatar(member, 'call-person-avatar')}<span class="call-person-copy"><strong>${esc(displayName(member))}${self ? ' <small>(you)</small>' : ''}</strong><small>${self ? voiceMuted ? 'Microphone muted' : 'You' : connected ? 'In call' : 'Invited'}</small></span>${self && voiceMuted ? '<span class="call-person-muted" title="Microphone muted">⌁̸</span>' : ''}${!self && participant ? `<div class="participant-volume-controls"><label><span>Voice</span><input type="range" min="0" max="300" step="5" value="${voiceVolume}" data-participant-volume="${esc(member.id)}" aria-label="${esc(displayName(member))} voice volume"><output>${voiceVolume}%</output></label><label><span>Stream</span><input type="range" min="0" max="300" step="5" value="${streamVolume}" data-participant-stream-volume="${esc(member.id)}" aria-label="${esc(displayName(member))} stream volume"><output>${streamVolume}%</output></label></div>` : ''}</div>`; }).join('')}</div></section>` : '';
  const remoteStreamUsers = new Map(voiceVideoPeers.map(peerId => { const participant = callParticipants.find(peer => peer.id === peerId); return [peerId, participant?.userId ? callMember(participant.userId) : undefined] as const; }));
  const streamingUserIds = new Set([...remoteStreamUsers.values()].filter((member): member is User => !!member).map(member => member.id));
  if (screenSharing) streamingUserIds.add(me.id);
  const remoteStreamTiles = voiceVideoPeers.map(peerId => { const member = remoteStreamUsers.get(peerId); const name = member ? displayName(member) : callParticipants.find(peer => peer.id === peerId)?.name || 'Group member'; return `<figure class="call-stage-tile stream-tile" aria-label="${esc(name)} is sharing their screen"><video autoplay muted playsinline data-screen-peer="${esc(peerId)}"></video><span class="stream-live-badge">LIVE</span><figcaption>${member ? avatar(member, 'stage-caption-avatar') : ''}<strong>${esc(name)}</strong><span>Screen</span></figcaption></figure>`; }).join('');
  const callUserTiles = activeCallUsers.filter(member => !streamingUserIds.has(member.id)).map(member => { const self = member.id === me!.id; const connected = self || callParticipants.some(peer => peer.userId === member.id); return `<article class="call-stage-tile user-tile ${connected ? 'connected' : 'waiting'}" aria-label="${esc(displayName(member))}${self ? ', you' : ''}">${avatar(member, 'call-stage-avatar')}<footer><strong>${esc(displayName(member))}</strong>${self ? '<span>You</span>' : connected ? '<span>In call</span>' : '<span>Waiting</span>'}</footer></article>`; }).join('');
  const callScreenStage = callVisible && (screenSharing || voiceVideoPeers.length > 0 || screenViewOpen) ? `<section class="call-screen-stage call-stage-grid" aria-label="People and streams in this call">${screenSharing ? `<figure class="call-stage-tile stream-tile local" aria-label="You are sharing your screen"><video autoplay muted playsinline data-local-screen></video><span class="stream-live-badge">LIVE</span><figcaption>${avatar(me, 'stage-caption-avatar')}<strong>${esc(displayName(me))}</strong><span>Your screen</span></figcaption></figure>` : ''}${remoteStreamTiles}${callUserTiles}${!screenSharing && !voiceVideoPeers.length ? '<div class="screen-share-empty">No one is sharing a screen right now.</div>' : ''}</section>` : '';
  const railCall = callRailMarkup();
  const accountFooter = `<div class="account-footer-wrap">${presenceMenuOpen ? `<form class="presence-popover" id="presence-form"><strong>Set your status</strong><label>Activity<select name="presence"><option value="online" ${presencePreference === 'online' ? 'selected' : ''}>● Online</option><option value="idle" ${presencePreference === 'idle' ? 'selected' : ''}>◷ Idle</option><option value="dnd" ${presencePreference === 'dnd' ? 'selected' : ''}>⊖ Do Not Disturb</option><option value="away" ${presencePreference === 'away' ? 'selected' : ''}>◌ Away</option></select></label><label>Status<input name="customStatus" maxlength="80" value="${esc(me.customStatus || '')}" placeholder="What are you up to?"/></label><small>Up to 80 characters</small><p class="presence-error" role="alert">${esc(presenceSaveError)}</p><button class="primary-button" type="submit">Save status</button></form>` : ''}<div class="account-footer"><button type="button" class="account-identity" id="account-status-toggle" aria-expanded="${presenceMenuOpen}" title="Change activity and status">${avatarWithPresence(me, 'account-avatar')}<span class="account-identity-copy"><strong>${esc(displayName(me))}</strong><small>${callActive ? '☎ In a call' : esc(me.customStatus || presenceLabel(me.presence))}</small></span></button><div class="account-controls"><button type="button" class="account-control ${voiceMuted ? 'selected' : ''}" id="sidebar-mic" aria-label="${voiceMuted ? 'Unmute microphone' : 'Mute microphone'}" title="${voiceMuted ? 'Unmute microphone' : 'Mute microphone'}" ${callActive ? '' : 'disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4m-4 0h8"/>${voiceMuted ? '<path d="m4 4 16 16"/>' : ''}</svg></button><button type="button" class="account-control ${voiceDeafened ? 'selected' : ''}" id="sidebar-deafen" aria-label="${voiceDeafened ? 'Undeafen' : 'Deafen'}" title="${voiceDeafened ? 'Turn audio back on' : 'Deafen'}" ${callActive ? '' : 'disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13a9 9 0 0 1 18 0v5h-5v-6h5M3 12h5v6H3v-5"/>${voiceDeafened ? '<path d="m4 4 16 16"/>' : ''}</svg></button><button type="button" class="account-control account-settings-control" id="settings-open-sidebar" aria-label="Settings" title="Settings">⚙</button></div></div></div>`;
  const friendProfile = friend ? `<div class="profile-banner" ${friend.banner ? `style="background-image:url('${esc(friend.banner)}')"` : ''}></div><div class="profile-detail-avatar">${avatarWithPresence(friend, 'profile-detail-pic')}</div><section class="profile-detail-copy"><h2>${esc(displayName(friend))}</h2><span>@${esc(friend.username)}</span><small class="profile-presence ${friend.presence || 'offline'}">${presenceLabel(friend.presence)}${friend.customStatus ? ` · ${esc(friend.customStatus)}` : ''}</small><p>${esc(friend.bio || 'No bio yet.')}</p></section><div class="profile-divider"></div><div class="profile-detail-meta"><strong>Umbra member</strong><span>Direct message</span></div>` : group ? `<div class="profilebar-empty group-profile"><div class="welcome-icon">${pulseGlyph}</div><strong>${esc(group.name)}</strong><p>${group.members.length} members</p>${group.members.map(member => `<button class="group-member" type="button" data-user-context="${esc(member.id)}">${avatar(member, 'tiny')}<span>${esc(displayName(member))}${member.id === me!.id ? ' · you' : member.encryptionReady === false ? ' · update needed' : ''}</span></button>`).join('')}</div>` : `<div class="profilebar-empty"><div class="welcome-icon">${pulseGlyph}</div><strong>Your conversation</strong><p>Choose a friend or group to start chatting.</p></div>`;
  const friendsTitle = friendsPanel === 'requests' ? 'Friend requests' : friendsPanel === 'add' ? 'Add a friend' : 'Friends';
  const friendPanelContent = friendsPanel === 'friends'
    ? `<div class="section-title">GROUP CHATS <button type="button" class="mini-add" id="new-group" title="Create group chat" aria-label="Create group chat">＋</button></div>${groups.map(item => `<button type="button" class="nav-item dm-item group-chat-item ${group?.id === item.id ? 'selected' : ''}" data-group="${esc(item.id)}">${groupChatIcon}<span>${esc(item.name)}</span></button>`).join('') || '<p class="side-empty">No group chats yet.</p>'}<div class="section-title">FRIENDS <span>${friends.friends.length}</span></div>${friends.friends.map(f => `<button class="nav-item dm-item ${friend?.id === f.id ? 'selected' : ''}" data-friend="${esc(f.id)}" data-user-context="${esc(f.id)}">${avatarWithPresence(f, 'tiny')}<span>${esc(displayName(f))}</span>${unreadCounts[f.id] ? `<span class="unread-count" aria-label="${unreadCounts[f.id]} unread messages">${unreadCounts[f.id] > 99 ? '99+' : unreadCounts[f.id]}</span>` : ''}</button>`).join('') || '<p class="side-empty">Your friends will show up here.</p>'}`
    : friendsPanel === 'requests'
      ? `<div class="section-title">INCOMING <span>${friends.incoming.length}</span></div>${friends.incoming.map(f => `<div class="request-row"><span>${esc(f.username)}</span><button class="accept-button" data-accept="${esc(f.id)}">Accept</button></div>`).join('') || '<p class="side-empty">No new requests.</p>'}<div class="section-title">SENT</div>${friends.outgoing.map(f => `<p class="side-empty">Request sent to ${esc(f.username)}</p>`).join('') || '<p class="side-empty">No pending requests.</p>'}`
      : `<p class="side-empty add-friend-help">Add someone by their Umbra username. They’ll appear in Friends after they accept.</p><form id="add-friend" class="add-friend"><input name="username" required minlength="3" maxlength="24" placeholder="Umbra username"/><button title="Send friend request" aria-label="Send friend request">＋</button></form>`;
  const serverRail = servers.map(server => `<button type="button" class="server-rail-button ${activeServer?.id === server.id ? 'active' : ''}" data-server="${esc(server.id)}" title="${esc(server.name)}" aria-label="Open ${esc(server.name)}"><span>${esc(server.name.slice(0, 2).toUpperCase())}</span></button>`).join('');
  const availableServerFriends = activeServer ? friends.friends.filter(item => !activeServer!.members.some(member => member.id === item.id)) : [];
  const textServerChannels = activeServer?.channels.filter(channel => channel.type !== 'voice') || [];
  const voiceServerChannels = activeServer?.channels.filter(channel => channel.type === 'voice') || [];
  const serverPermissionLabels: Array<[ServerPermission, string]> = [['manage_channels', 'Manage channels'], ['invite_members', 'Invite members'], ['manage_roles', 'Manage roles'], ['send_messages', 'Send messages'], ['connect_voice', 'Join voice']];
  const rolePermissionChoices = (selected: ServerPermission[]) => serverPermissionLabels.map(([permission, label]) => `<label class="role-permission"><input type="checkbox" name="permissions" value="${permission}" ${selected.includes(permission) ? 'checked' : ''}><span>${label}</span></label>`).join('');
  const roleServer = activeServer;
  const roleMemberChoices = (roleId = '') => roleServer?.members.filter(member => member.id !== roleServer.ownerId).map(member => `<label class="role-member-choice"><input type="checkbox" name="members" value="${esc(member.id)}" ${(roleServer.memberRoles[member.id] || []).includes(roleId) ? 'checked' : ''}>${avatar(member, 'tiny')}<span>${esc(displayName(member))}</span></label>`).join('') || '<small>No assignable members yet.</small>';
  const roleManagerContent = activeServer ? `<div class="role-manager-heading"><button type="button" id="close-server-roles">← Channels</button><div><strong>Roles</strong><span>Permissions are additive</span></div></div><button type="button" class="create-role-trigger" id="new-server-role">＋ Create role</button><form id="server-everyone-role" class="server-role-form everyone"><div class="everyone-role-title"><span>@</span><strong>everyone</strong></div><fieldset><legend>Default permissions</legend>${rolePermissionChoices(activeServer.defaultPermissions)}</fieldset><button type="submit" class="primary-button">Save defaults</button></form>${activeServer.roles.map(role => `<form class="server-role-form existing" style="border-left-color:${esc(role.color)}" data-server-role-form="${esc(role.id)}"><div class="role-name-row"><input type="color" name="color" value="${esc(role.color)}" aria-label="${esc(role.name)} color"><input name="name" required maxlength="32" value="${esc(role.name)}"></div><fieldset><legend>Permissions</legend>${rolePermissionChoices(role.permissions)}</fieldset><fieldset><legend>Members</legend>${roleMemberChoices(role.id)}</fieldset><div class="role-form-actions"><button type="button" class="secondary-button role-delete" data-delete-server-role="${esc(role.id)}">Delete</button><button type="submit" class="primary-button">Save</button></div></form>`).join('') || '<p class="side-empty">No custom roles yet.</p>'}` : '';
  const serverPanelContent = activeServer ? `<div class="server-sidebar-actions"><div>${activeServer.currentPermissions.includes('invite_members') ? '<button type="button" id="server-invite-toggle">Invite people</button>' : ''}${activeServer.inviteCode ? '<button type="button" id="copy-server-invite">Copy invite</button>' : ''}${activeServer.currentPermissions.includes('manage_roles') ? '<button type="button" id="manage-server-roles">Roles</button>' : ''}</div><span>${activeServer.members.length} members</span></div>
    ${managingServerRoles ? roleManagerContent : `${invitingServerMember ? `<form id="server-invite-form" class="server-compact-form"><label>Invite a friend<select name="userId" required><option value="">Choose a friend</option>${availableServerFriends.map(member => `<option value="${esc(member.id)}">${esc(displayName(member))}</option>`).join('')}</select></label><div><button type="button" class="secondary-button" id="server-invite-cancel">Cancel</button><button type="submit" class="primary-button" ${availableServerFriends.length ? '' : 'disabled'}>Invite</button></div></form>` : ''}
    <div class="section-title">CHANNELS ${activeServer.currentPermissions.includes('manage_channels') ? '<button type="button" class="mini-add" id="new-server-channel" title="Create channel" aria-label="Create channel">＋</button>' : ''}</div>
    <div class="server-channel-group">${textServerChannels.map(channel => `<button type="button" class="nav-item server-channel ${group?.id === channel.id ? 'selected' : ''}" data-server-channel="${esc(channel.id)}"><span>#</span><strong>${esc(channel.name)}</strong></button>`).join('')}</div>
    ${voiceServerChannels.length ? `<div class="section-title voice-section-title">VOICE CHANNELS</div><div class="server-channel-group">${voiceServerChannels.map(channel => { const joined = callServer?.id === activeServer!.id && callServerChannel?.id === channel.id && callActive; const channelParticipants = joined ? [me!, ...callParticipants.map(participant => activeServer!.members.find(member => member.id === participant.userId)).filter((member): member is User => !!member)] : []; return `<button type="button" class="nav-item server-channel voice-channel ${joined ? 'selected connected' : ''}" data-server-voice="${esc(channel.id)}" ${activeServer!.currentPermissions.includes('connect_voice') ? '' : 'disabled'}><span>◖</span><strong>${esc(channel.name)}</strong>${joined ? '<small>Connected</small>' : ''}</button>${channelParticipants.map(member => `<div class="voice-channel-member">${avatarWithPresence(member, 'tiny')}<span>${esc(displayName(member))}</span></div>`).join('')}`; }).join('')}</div>` : ''}`}` : '';
  const createServerContent = `<form id="create-server" class="server-create-form"><div class="server-create-badge">＋</div><h2>Create your server</h2><p>Start with a private, encrypted general channel. You can invite friends now or later.</p><label>Server name<input name="name" required maxlength="60" placeholder="My server"></label><fieldset><legend>Invite friends <span>optional</span></legend>${friends.friends.map(member => `<label class="group-choice"><input type="checkbox" name="members" value="${esc(member.id)}">${avatar(member, 'tiny')}<span>${esc(displayName(member))}</span></label>`).join('') || '<small>Add friends first, or create the server just for yourself.</small>'}</fieldset><div class="group-create-actions"><button type="button" class="secondary-button" id="cancel-server">Cancel</button><button type="submit" class="primary-button">Create server</button></div></form><form id="join-server" class="server-join-form"><strong>Have an invite?</strong><p>Paste an Umbra server invite code.</p><div><input name="code" required maxlength="32" autocomplete="off" placeholder="Invite code"><button type="submit">Join</button></div></form>`;
  const createGroupContent = `<form id="create-group" class="creation-form"><label>Group name<input name="name" required maxlength="60" placeholder="e.g. Game night"></label><p>Choose at least one friend. Members using an older Umbra version can join after updating.</p><fieldset><legend>Members</legend>${friends.friends.map(member => `<label class="group-choice"><input type="checkbox" name="members" value="${esc(member.id)}" ${groupPreselectedMemberIds.includes(member.id) ? 'checked' : ''}>${avatar(member, 'tiny')}<span>${esc(displayName(member))}${member.encryptionReady === false ? ' · update needed' : ''}</span></label>`).join('') || '<small>Add a friend before creating a group chat.</small>'}</fieldset><div class="creation-form-actions"><button type="button" class="secondary-button" id="cancel-group">Cancel</button><button type="submit" class="primary-button">Create group</button></div></form>`;
  const createChannelContent = `<form id="create-server-channel" class="creation-form"><label>Channel type<select name="type"><option value="text">Text channel</option><option value="voice">Voice channel</option></select></label><label>Channel name<input name="name" required maxlength="32" pattern="[A-Za-z0-9_-]+" placeholder="new-channel"></label><p>Names use letters, numbers, hyphens, and underscores.</p><div class="creation-form-actions"><button type="button" class="secondary-button" id="cancel-server-channel">Cancel</button><button type="submit" class="primary-button">Create channel</button></div></form>`;
  const createRoleContent = `<form id="create-server-role" class="creation-form role-creation-form"><div class="role-name-row"><input type="color" name="color" value="#8175f5" aria-label="Role color"><input name="name" required maxlength="32" placeholder="New role name"></div><fieldset><legend>Permissions</legend>${rolePermissionChoices([])}</fieldset><fieldset><legend>Members</legend>${roleMemberChoices()}</fieldset><div class="creation-form-actions"><button type="button" class="secondary-button" id="cancel-server-role">Cancel</button><button type="submit" class="primary-button">Create role</button></div></form>`;
  const creationModalContent = creatingServerRole ? { title: 'Create role', subtitle: `Add a role to ${activeServer?.name || 'this server'}.`, body: createRoleContent } : creatingServerChannel ? { title: 'Create channel', subtitle: `Add a text or voice channel to ${activeServer?.name || 'this server'}.`, body: createChannelContent } : creatingGroup ? { title: 'Create group chat', subtitle: 'Choose a name and the friends you want to include.', body: createGroupContent } : creatingServer ? { title: 'Add a server', subtitle: 'Create a new community or join one with an invite.', body: createServerContent } : undefined;
  const creationModal = creationModalContent ? `<div class="creation-modal-layer" role="presentation"><section class="creation-modal" role="dialog" aria-modal="true" aria-labelledby="creation-modal-title"><header><div><span>NEW</span><h2 id="creation-modal-title">${esc(creationModalContent.title)}</h2><p>${esc(creationModalContent.subtitle)}</p></div><button type="button" id="creation-modal-close" aria-label="Close">×</button></header><div class="creation-modal-scroll">${creationModalContent.body}</div></section></div>` : '';
  const sidebarTitle = activeServer?.name || friendsTitle;
  const sidebarContent = activeServer ? serverPanelContent : friendPanelContent;
  app.innerHTML = `<aside class="rail"><button class="brand-mark brand-tab ${!activeServer && !creatingServer ? 'active' : ''}" id="friends-home" title="Friends" aria-label="Friends"><img class="app-mark" src="/pulse-mark.svg" alt=""></button>${railCall}<div class="rail-divider"></div><div class="server-rail-list">${serverRail}</div><button type="button" class="server-rail-button server-add-button ${creatingServer ? 'active' : ''}" id="new-server" title="Create server" aria-label="Create server">＋</button></aside>
  <aside class="sidebar ${activeServer ? 'server-sidebar' : ''}"><header class="side-header"><div><div class="eyebrow">${activeServer ? 'SERVER' : 'PULSE'}</div>${activeServer ? `<details class="server-name-menu"><summary>${esc(sidebarTitle)}<svg class="server-menu-chevron" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary><div>${activeServer.currentPermissions.includes('invite_members') ? '<button type="button" id="server-menu-invite">Invite to server</button>' : ''}<button type="button" id="server-menu-settings">Server settings</button></div></details>` : `<div class="space-title">${esc(sidebarTitle)}</div>`}</div></header>
    ${!activeServer && friendsPanel === 'friends' ? '<label class="search"><span>⌕</span><input id="friend-search" placeholder="Find a friend"/><kbd>⌕</kbd></label>' : ''}
    ${!activeServer ? `<nav class="friend-tabs" aria-label="Friends navigation"><button class="friend-tab ${friendsPanel === 'friends' ? 'active' : ''}" data-friends-panel="friends">Friends</button><button class="friend-tab ${friendsPanel === 'requests' ? 'active' : ''}" data-friends-panel="requests">Requests${friends.incoming.length ? ` <span aria-label="${friends.incoming.length} pending requests">${friends.incoming.length}</span>` : ''}</button><button class="friend-tab ${friendsPanel === 'add' ? 'active' : ''}" data-friends-panel="add">Add friend</button></nav>` : ''}
    <div class="side-scroll"><section>${sidebarContent}</section></div>${accountFooter}</aside>
  <main class="main"><header class="chat-header"><div class="chat-heading"><span class="head-hash">${friend ? avatar(friend, 'tiny') : group ? groupChatIcon : pulseGlyph}</span><div><h1>${conversation ? esc(friend ? displayName(friend) : group!.name) : friendsTitle}</h1><p>${friend ? esc(friend.bio || 'Direct message') : group ? `${group.members.length} members · end-to-end encrypted` : friendsPanel === 'friends' ? 'Chat and call your friends.' : friendsTitle}</p></div></div><div class="header-actions">${friend && !callActive ? `<button id="call-button" class="call-button" ${cryptoReady ? '' : 'disabled'}>${incomingCall?.caller.id === friend.id ? 'Join call' : 'Call'}</button>` : ''}${group && !callActive ? `<button id="call-button" class="call-button" ${cryptoReady ? '' : 'disabled'}>Call</button>` : ''}</div></header>
    ${callBar}${callParticipantBar}${callScreenStage}${conversation ? `<label class="chat-search ${friend ? 'direct-message-search' : ''}"><span>⌕</span><input id="message-search" type="search" placeholder="Search this chat" value="${esc(messageSearch)}" aria-label="Search messages in this chat"/><kbd>Ctrl K</kbd>${messageSearch ? '<button type="button" id="clear-message-search" aria-label="Clear search">×</button>' : ''}</label>` : ''}<div class="drop-overlay" id="drop-overlay" aria-hidden="true">Drop files here to send</div><div class="message-area" id="messages">${conversation ? (messages.length ? messages.filter(m => !messageSearch || m.text.toLowerCase().includes(messageSearch.toLowerCase())).map(m => `<article class="message ${m.from.id === me!.id ? 'own' : ''}" data-message-id="${esc(m.id)}" data-user-context="${esc(m.from.id)}">${avatar(m.from, 'message-avatar')}<div class="message-body"><div class="message-meta"><strong>${esc(displayName(m.from))}</strong><time>${time(m.createdAt)}</time>${m.editedAt ? '<span class="message-edited">edited</span>' : ''}<div class="message-actions"><button type="button" data-message-copy="${esc(m.id)}" title="Copy message">Copy</button>${m.from.id === me!.id && !m.text.startsWith(attachmentV2Prefix) ? `<button type="button" data-message-edit="${esc(m.id)}" title="Edit message">Edit</button>` : ''}${m.from.id === me!.id ? `<button type="button" data-message-delete="${esc(m.id)}" title="Delete message">Delete</button>` : ''}</div></div>${messageBody(m.text)}</div></article>`).join('') || `<div class="empty-chat"><h2>No messages found</h2><p>Try another search.</p></div>` : `<div class="empty-chat"><div class="welcome-icon">${pulseGlyph}</div><h2>${friend ? `Say hello to ${esc(displayName(friend))}` : `Start ${esc(group!.name)}`}</h2><p>Messages in this conversation are end-to-end encrypted.</p></div>`) : `<div class="welcome"><div class="welcome-icon">${pulseGlyph}</div><h2>${friendsPanel === 'friends' ? `Welcome to Umbra, ${esc(displayName(me))}` : friendsPanel === 'requests' ? 'Friend requests' : 'Add a friend'}</h2><p>${friendsPanel === 'friends' ? 'Choose a friend or create a group chat.' : friendsPanel === 'requests' ? 'Incoming requests appear in the sidebar. Accept one to start chatting.' : 'Enter an Umbra username in the sidebar to send a friend request.'}</p></div>`}</div>
    ${conversation ? `<form id="composer" class="composer ${editingMessageId ? 'editing-message' : ''}">${friend ? '<button type="button" class="attach" id="attach-button" title="Attach files or videos (750 MB max)" aria-label="Attach a file">＋</button><input id="attachment-input" type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain,video/mp4,video/webm,.mp4,.webm" hidden/>' : ''}<input id="message-input" maxlength="4096" autocomplete="off" placeholder="${editingMessageId ? 'Edit your message' : `Message ${esc(friend ? friend.username : group!.name)}`}"/><button class="send" type="submit" title="${editingMessageId ? 'Save edit' : 'Send encrypted message'}" ${cryptoReady ? '' : 'disabled'}>↑</button>${editingMessageId ? '<button type="button" id="cancel-message-edit" class="cancel-edit" title="Cancel edit">×</button>' : ''}<div class="composer-hint" id="attachment-status">${editingMessageId ? 'Editing message · Esc to cancel' : ''}</div></form>` : ''}
  </main><aside class="profilebar">${friendProfile}</aside><div class="toast ${notice ? 'show' : ''}">${esc(notice)}</div>`;
  if (creationModal) app.insertAdjacentHTML('beforeend', creationModal);
  setupServerPanels();
  const chatHeader = app.querySelector('.chat-header');
  if (chatHeader) {
    const navigationToggle = document.createElement('button');
    navigationToggle.type = 'button';
    navigationToggle.className = 'mobile-navigation-toggle';
    navigationToggle.textContent = 'Chats';
    navigationToggle.setAttribute('aria-label', 'Toggle chats and channels');
    navigationToggle.setAttribute('aria-expanded', String(app.classList.contains('mobile-navigation-open')));
    navigationToggle.onclick = () => {
      const open = app.classList.toggle('mobile-navigation-open');
      navigationToggle.setAttribute('aria-expanded', String(open));
    };
    chatHeader.prepend(navigationToggle);
    app.querySelector('.sidebar')?.addEventListener('click', event => {
      if ((event.target as Element).closest('[data-friend], [data-group], [data-server-channel], [data-server-voice]')) {
        app.classList.remove('mobile-navigation-open');
        navigationToggle.setAttribute('aria-expanded', 'false');
      }
    });
  }
  app.querySelector('#message-input')?.setAttribute('aria-label', editingMessageId ? 'Edit message' : 'Message');
  app.querySelector('#message-input')?.setAttribute('aria-describedby', 'attachment-status');
  app.querySelector('.composer .send')?.setAttribute('aria-label', editingMessageId ? 'Save edit' : 'Send message');
  app.querySelector('#attachment-status')?.setAttribute('role', 'status');
  app.querySelector('#add-friend input')?.setAttribute('aria-label', 'Umbra username');
  app.querySelector('#join-server input')?.setAttribute('aria-label', 'Server invite code');
  app.querySelectorAll('.role-name-row input[name="name"]').forEach(input => input.setAttribute('aria-label', 'Role name'));
  if (group && !app.querySelector('#attach-button')) app.querySelector('#composer')?.insertAdjacentHTML('afterbegin', '<button type="button" class="attach" id="attach-button" title="Attach files (750 MB max)" aria-label="Attach files">＋</button>');
  if (attachmentStatus) setAttachmentStatus(attachmentStatus);
  if (notice) {
    window.clearTimeout(noticeTimer);
    const message = notice;
    noticeTimer = window.setTimeout(() => { if (notice === message) { notice = ''; app.querySelector('.toast')?.classList.remove('show'); } }, 3500);
  }

  const localScreenVideo = app.querySelector<HTMLVideoElement>('[data-local-screen]');
  if (activeServer && !activeServer.currentPermissions.includes('send_messages')) {
    const input = app.querySelector<HTMLInputElement>('#message-input'); const send = app.querySelector<HTMLButtonElement>('.composer .send');
    if (input) { input.disabled = true; input.placeholder = 'You do not have permission to send messages'; }
    if (send) send.disabled = true;
  }
  if (localScreenVideo) { localScreenVideo.srcObject = voice.getLocalScreenStream() || null; void localScreenVideo.play().catch(() => undefined); }
  app.querySelectorAll<HTMLVideoElement>('[data-screen-peer]').forEach(video => { video.srcObject = voice.getRemoteScreenStream(video.dataset.screenPeer || '') || null; void video.play().catch(() => undefined); });
  app.querySelectorAll<HTMLButtonElement>('[data-friend]').forEach(button => button.onclick = () => { const selected = friends.friends.find(f => f.id === button.dataset.friend); if (selected) openFriend(selected); });
  app.querySelectorAll<HTMLButtonElement>('[data-group]').forEach(button => button.onclick = () => { const selected = groups.find(item => item.id === button.dataset.group); if (selected) openGroup(selected); });
  app.querySelectorAll<HTMLButtonElement>('[data-server]').forEach(button => button.onclick = () => { const selected = servers.find(item => item.id === button.dataset.server); if (selected) openServer(selected); });
  app.querySelectorAll<HTMLButtonElement>('[data-server-channel]').forEach(button => button.onclick = () => { if (activeServer) openServer(activeServer, button.dataset.serverChannel); });
  app.querySelectorAll<HTMLButtonElement>('[data-server-voice]').forEach(button => button.onclick = () => { const channel = activeServer?.channels.find(item => item.id === button.dataset.serverVoice && item.type === 'voice'); if (activeServer && channel) void joinServerVoice(activeServer, channel); });
  const closeCreationModal = () => { serverSettingsOpen = false; invitingServerMember = false; creatingServer = false; creatingServerChannel = false; creatingServerRole = false; creatingGroup = false; groupPreselectedMemberIds = []; render(); };
  const modalLayer = app.querySelector<HTMLElement>('.creation-modal-layer');
  modalLayer?.addEventListener('click', event => { if (event.target === modalLayer) closeCreationModal(); });
  modalLayer?.addEventListener('keydown', event => {
    if (event.key === 'Escape') { closeCreationModal(); return; }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(modalLayer.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')).filter(element => !element.hidden);
    if (!focusable.length) return;
    const first = focusable[0]; const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
  app.querySelector<HTMLButtonElement>('#creation-modal-close')?.addEventListener('click', closeCreationModal);
  modalLayer?.querySelector<HTMLInputElement>('input:not([type="checkbox"]):not([type="color"])')?.focus();
  app.querySelector<HTMLButtonElement>('#new-server')?.addEventListener('click', () => { creatingServer = true; creatingServerChannel = false; creatingServerRole = false; creatingGroup = false; render(); });
  app.querySelector<HTMLButtonElement>('#cancel-server')?.addEventListener('click', () => { creatingServer = false; render(); });
  app.querySelector<HTMLFormElement>('#create-server')?.addEventListener('submit', async event => {
    event.preventDefault(); const form = new FormData(event.currentTarget as HTMLFormElement); const memberIds = form.getAll('members').map(String);
    try { const result = await api<{ server: PulseServer }>('/servers', { method: 'POST', body: JSON.stringify({ name: form.get('name'), memberIds }) }); servers = [...servers, result.server]; creatingServer = false; openServer(result.server); }
    catch (error) { showError(error); }
  });
  app.querySelector<HTMLFormElement>('#join-server')?.addEventListener('submit', async event => {
    event.preventDefault(); const form = new FormData(event.currentTarget as HTMLFormElement);
    try { const result = await api<{ server: PulseServer }>('/servers/join', { method: 'POST', body: JSON.stringify({ code: form.get('code') }) }); if (!servers.some(server => server.id === result.server.id)) servers = [...servers, result.server]; creatingServer = false; openServer(result.server); }
    catch (error) { showError(error); }
  });
  app.querySelector<HTMLButtonElement>('#new-server-channel')?.addEventListener('click', () => { creatingServerChannel = true; creatingServerRole = false; creatingServer = false; creatingGroup = false; invitingServerMember = false; render(); });
  app.querySelector<HTMLButtonElement>('#cancel-server-channel')?.addEventListener('click', () => { creatingServerChannel = false; render(); });
  app.querySelector<HTMLFormElement>('#create-server-channel')?.addEventListener('submit', async event => {
    event.preventDefault(); if (!activeServer) return; const form = new FormData(event.currentTarget as HTMLFormElement);
    try { const result = await api<{ server: PulseServer; channel: ServerChannel }>(`/servers/${encodeURIComponent(activeServer.id)}/channels`, { method: 'POST', body: JSON.stringify({ name: form.get('name'), type: form.get('type'), categoryId: form.get('categoryId'), private: form.has('private'), allowedUserIds: form.getAll('users'), allowedRoleIds: form.getAll('roles') }) }); servers = servers.map(server => server.id === result.server.id ? result.server : server); creatingServerChannel = false; if (result.channel.type === 'voice') { activeServer = result.server; render(); } else openServer(result.server, result.channel.id); }
    catch (error) { showError(error); }
  });
  app.querySelector<HTMLButtonElement>('#server-invite-toggle')?.addEventListener('click', () => { invitingServerMember = !invitingServerMember; creatingServerChannel = false; render(); });
  app.querySelector<HTMLButtonElement>('#copy-server-invite')?.addEventListener('click', async () => { if (!activeServer) return; try { await navigator.clipboard.writeText(activeServer.inviteCode); notice = 'Server invite code copied.'; render(); } catch { showError(new Error('Could not copy the invite code.')); } });
  app.querySelector<HTMLButtonElement>('#manage-server-roles')?.addEventListener('click', () => { managingServerRoles = true; invitingServerMember = false; creatingServerChannel = false; render(); });
  app.querySelector<HTMLButtonElement>('#new-server-role')?.addEventListener('click', () => { creatingServerRole = true; creatingServerChannel = false; creatingServer = false; creatingGroup = false; render(); });
  app.querySelector<HTMLButtonElement>('#cancel-server-role')?.addEventListener('click', () => { creatingServerRole = false; render(); });
  app.querySelector<HTMLButtonElement>('#close-server-roles')?.addEventListener('click', () => { managingServerRoles = false; render(); });
  const applyServerUpdate = (server: PulseServer) => { servers = servers.map(item => item.id === server.id ? server : item); activeServer = server; if (activeGroup) activeGroup = { ...activeGroup, members: server.members }; render(); };
  app.querySelector<HTMLFormElement>('#server-everyone-role')?.addEventListener('submit', async event => {
    event.preventDefault(); if (!activeServer) return; const form = new FormData(event.currentTarget as HTMLFormElement);
    try { const result = await api<{ server: PulseServer }>(`/servers/${encodeURIComponent(activeServer.id)}/permissions`, { method: 'PATCH', body: JSON.stringify({ permissions: form.getAll('permissions') }) }); notice = 'Default permissions updated.'; applyServerUpdate(result.server); }
    catch (error) { showError(error); }
  });
  app.querySelector<HTMLFormElement>('#create-server-role')?.addEventListener('submit', async event => {
    event.preventDefault(); if (!activeServer) return; const form = new FormData(event.currentTarget as HTMLFormElement);
    try { const result = await api<{ server: PulseServer }>(`/servers/${encodeURIComponent(activeServer.id)}/roles`, { method: 'POST', body: JSON.stringify({ name: form.get('name'), color: form.get('color'), permissions: form.getAll('permissions'), memberIds: form.getAll('members') }) }); creatingServerRole = false; notice = 'Role created.'; applyServerUpdate(result.server); }
    catch (error) { showError(error); }
  });
  app.querySelectorAll<HTMLFormElement>('[data-server-role-form]').forEach(form => form.addEventListener('submit', async event => {
    event.preventDefault(); if (!activeServer) return; const roleId = form.dataset.serverRoleForm; if (!roleId) return; const data = new FormData(form);
    try { const result = await api<{ server: PulseServer }>(`/servers/${encodeURIComponent(activeServer.id)}/roles/${encodeURIComponent(roleId)}`, { method: 'PATCH', body: JSON.stringify({ name: data.get('name'), color: data.get('color'), permissions: data.getAll('permissions'), memberIds: data.getAll('members') }) }); notice = 'Role updated.'; applyServerUpdate(result.server); }
    catch (error) { showError(error); }
  }));
  app.querySelectorAll<HTMLButtonElement>('[data-delete-server-role]').forEach(button => button.addEventListener('click', async () => {
    if (!activeServer) return; const roleId = button.dataset.deleteServerRole; const role = activeServer.roles.find(item => item.id === roleId); if (!roleId || !role || !window.confirm(`Delete the ${role.name} role?`)) return;
    try { const result = await api<{ server: PulseServer }>(`/servers/${encodeURIComponent(activeServer.id)}/roles/${encodeURIComponent(roleId)}`, { method: 'DELETE' }); notice = 'Role deleted.'; applyServerUpdate(result.server); }
    catch (error) { showError(error); }
  }));
  app.querySelector<HTMLButtonElement>('#server-invite-cancel')?.addEventListener('click', () => { invitingServerMember = false; render(); });
  app.querySelector<HTMLFormElement>('#server-invite-form')?.addEventListener('submit', async event => {
    event.preventDefault(); if (!activeServer) return; const form = new FormData(event.currentTarget as HTMLFormElement);
    try { const result = await api<{ server: PulseServer }>(`/servers/${encodeURIComponent(activeServer.id)}/members`, { method: 'POST', body: JSON.stringify({ userId: form.get('userId') }) }); servers = servers.map(server => server.id === result.server.id ? result.server : server); invitingServerMember = false; openServer(result.server, activeGroup?.id); }
    catch (error) { showError(error); }
  });
  app.querySelector<HTMLButtonElement>('#new-group')?.addEventListener('click', () => { creatingGroup = true; creatingServer = false; creatingServerChannel = false; creatingServerRole = false; groupPreselectedMemberIds = []; render(); });
  app.querySelector<HTMLButtonElement>('#cancel-group')?.addEventListener('click', () => { creatingGroup = false; groupPreselectedMemberIds = []; render(); });
  app.querySelector<HTMLFormElement>('#create-group')?.addEventListener('submit', async event => {
    event.preventDefault(); const form = new FormData(event.currentTarget as HTMLFormElement); const memberIds = form.getAll('members').map(String);
    try { const result = await api<{ group: GroupChat }>('/groups', { method: 'POST', body: JSON.stringify({ name: form.get('name'), memberIds }) }); groups = [...groups, result.group]; creatingGroup = false; groupPreselectedMemberIds = []; openGroup(result.group); }
    catch (error) { showError(error); }
  });
  app.querySelector<HTMLButtonElement>('[data-call-return]')?.addEventListener('click', () => { settingsOpen = false; friendsPanel = 'friends'; if (callFriend) openFriend(callFriend); else if (callServer) openServer(callServer); else if (callGroup) openGroup(callGroup); });
  app.querySelector<HTMLButtonElement>('[data-join-call]')?.addEventListener('click', () => { void joinIncomingCall(); });
  app.querySelectorAll<HTMLButtonElement>('[data-accept]').forEach(button => button.onclick = async () => { try { await api(`/friends/${button.dataset.accept}/accept`, { method: 'POST', body: '{}' }); await refreshFriends(); render(); } catch (e) { showError(e); } });
  app.querySelector<HTMLFormElement>('#add-friend')?.addEventListener('submit', async e => { e.preventDefault(); const form = new FormData(e.currentTarget as HTMLFormElement); try { await api('/friends', { method: 'POST', body: JSON.stringify({ username: form.get('username') }) }); await refreshFriends(); notice = 'Friend request sent.'; friendsPanel = 'requests'; render(); } catch (error) { showError(error); } });
  app.querySelectorAll<HTMLButtonElement>('[data-friends-panel]').forEach(button => button.onclick = () => { friendsPanel = button.dataset.friendsPanel as typeof friendsPanel; if (friendsPanel !== 'friends') { activeFriend = undefined; activeGroup = undefined; messages = []; } render(); });
  app.querySelector<HTMLButtonElement>('#friends-home')?.addEventListener('click', () => { settingsOpen = false; friendsPanel = 'friends'; activeServer = undefined; creatingServer = false; activeFriend = undefined; activeGroup = undefined; messages = []; render(); });
  const openSettings = () => { settingsOpen = true; settingsTab = 'profile'; render(); };
  app.querySelector<HTMLButtonElement>('#settings-open')?.addEventListener('click', openSettings);
  app.querySelector<HTMLButtonElement>('#settings-open-sidebar')?.addEventListener('click', openSettings);
  app.querySelector<HTMLButtonElement>('#account-status-toggle')?.addEventListener('click', () => { presenceMenuOpen = !presenceMenuOpen; presenceSaveError = ''; render(); });
  const sidebarMic = app.querySelector<HTMLButtonElement>('#sidebar-mic');
  const sidebarDeafen = app.querySelector<HTMLButtonElement>('#sidebar-deafen');
  if (sidebarMic) sidebarMic.disabled = false;
  if (sidebarDeafen) sidebarDeafen.disabled = false;
  sidebarMic?.addEventListener('click', () => { voiceMuted = voice.toggleMute(); render(); });
  sidebarDeafen?.addEventListener('click', () => { voiceDeafened = voice.toggleDeafen(); render(); });
  app.querySelector<HTMLFormElement>('#presence-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const data = new FormData(form);
    const selected = String(data.get('presence')) as Exclude<Presence, 'offline'>;
    const customStatus = String(data.get('customStatus') || '').trim();
    submit.disabled = true;
    try {
      const result = await api<{ user: User }>('/presence', { method: 'POST', body: JSON.stringify({ presence: selected, customStatus, active: true }) });
      presencePreference = selected; me = { ...me!, ...result.user }; lastUserActivity = Date.now(); lastPresencePing = Date.now(); presenceMenuOpen = false; presenceSaveError = ''; notice = 'Status updated.'; render();
    } catch (error) { presenceSaveError = error instanceof Error ? error.message : 'Could not update your status.'; render(); }
  });
  const friendSearch = app.querySelector<HTMLInputElement>('#friend-search');
  friendSearch?.addEventListener('input', () => { const query = friendSearch.value.trim().toLowerCase(); app.querySelectorAll<HTMLButtonElement>('[data-friend]').forEach(button => { button.hidden = !button.textContent?.toLowerCase().includes(query); }); });
  const messageSearchInput = app.querySelector<HTMLInputElement>('#message-search');
  messageSearchInput?.addEventListener('input', () => { messageSearch = messageSearchInput.value; const cursor = messageSearchInput.selectionStart; render(); const next = app.querySelector<HTMLInputElement>('#message-search'); next?.focus(); next?.setSelectionRange(cursor, cursor); });
  app.querySelector<HTMLButtonElement>('#clear-message-search')?.addEventListener('click', () => { messageSearch = ''; render(); app.querySelector<HTMLInputElement>('#message-search')?.focus(); });
  app.querySelector<HTMLButtonElement>('#cancel-message-edit')?.addEventListener('click', () => { editingMessageId = ''; render(); });
  app.querySelectorAll<HTMLButtonElement>('[data-message-copy]').forEach(button => button.onclick = async () => { const item = messages.find(message => message.id === button.dataset.messageCopy); if (!item) return; try { await navigator.clipboard.writeText(item.text); notice = 'Message copied.'; render(); } catch { showError(new Error('Could not copy this message.')); } });
  app.querySelectorAll<HTMLButtonElement>('[data-message-edit]').forEach(button => button.onclick = () => { const item = messages.find(message => message.id === button.dataset.messageEdit); if (!item || item.from.id !== me?.id) return; editingMessageId = item.id; render(); const input = app.querySelector<HTMLInputElement>('#message-input'); if (input) { input.value = item.text; input.focus(); input.setSelectionRange(input.value.length, input.value.length); } });
  app.querySelectorAll<HTMLButtonElement>('[data-message-delete]').forEach(button => button.onclick = async () => { const item = messages.find(message => message.id === button.dataset.messageDelete); if (!item || item.from.id !== me?.id || !window.confirm('Delete this message for everyone?')) return; try { const path = activeGroup ? `/groups/${encodeURIComponent(activeGroup.id)}/messages/${encodeURIComponent(item.id)}` : `/messages/${encodeURIComponent(item.id)}`; await api(path, { method: 'DELETE' }); messages = messages.filter(message => message.id !== item.id); decryptedCache.delete(item.id); notice = 'Message deleted.'; render(); } catch (error) { showError(error); } });
  const composer = app.querySelector<HTMLFormElement>('#composer');
  if (composer && conversation && cryptoReady && canCompose(conversation)) {
    const picker = document.createElement('button');
    picker.type = 'button';
    picker.className = 'attach umbra-picker-button';
    picker.title = 'Send from Umbra Clips';
    picker.setAttribute('aria-label', picker.title);
    picker.innerHTML = '<svg viewBox="0 0 64 64" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M32 7a25 25 0 1 0 0 50 25 25 0 0 0 0-50Zm6 6a19 19 0 1 1 0 38 19 19 0 0 1 0-38Z"/><path d="M37 23.5c0-1.2.6-1.6 1.6-.95l12.2 8c1.2.75 1.2 2.15 0 2.9l-12.2 8c-1 .65-1.6.25-1.6-.95z"/></svg>';
    const ownId = me.id;
    picker.onclick = () => showUmbraPicker(conversation.id, ownId, api, () => fetchFriendKey(ownId));
    composer.prepend(picker);
  }
  if (composer && conversation) {
    const sending = sendingConversations.has(conversation.id);
    const items = attachmentDrafts.list(conversation.id);
    if (items.length) composer.insertAdjacentHTML('afterbegin', `<div class="pending-attachments" aria-label="Attachments ready to send">${items.map(item => {
      const type = attachmentMime(item.file);
      const preview = type.startsWith('image/') ? `<img src="${esc(item.url)}" alt="Preview of ${esc(item.file.name)}">` : type.startsWith('video/') ? `<video src="${esc(item.url)}#t=0.1" preload="metadata" muted playsinline aria-label="Preview of ${esc(item.file.name)}"></video>` : `<svg class="pending-file-icon" viewBox="0 0 48 56" fill="none" aria-hidden="true"><path d="M8 2h20l12 12v40H8V2Z" fill="currentColor"/><path d="M28 2v14h12" stroke="var(--surface)" stroke-width="3"/></svg>`;
      return `<article class="pending-attachment ${item.error ? 'failed' : ''}"><div class="pending-preview">${preview}${type.startsWith('video/') ? '<span class="pending-media-label">Video</span>' : ''}</div><button type="button" class="pending-remove" data-remove-attachment="${item.id}" aria-label="Remove ${esc(item.file.name)}" title="Remove attachment" ${sending ? 'disabled' : ''}>${removeAttachmentIcon}</button><strong title="${esc(item.file.name)}">${esc(item.file.name)}</strong><small>${formatFileSize(item.file.size)}</small><p data-pending-progress="${item.id}" role="status">${esc(item.error || (sending ? `Uploading · ${item.percent}%` : 'Ready to send'))}</p></article>`;
    }).join('')}</div>`);
    composer.querySelectorAll<HTMLButtonElement>('[data-remove-attachment]').forEach(button => button.onclick = () => { if (!sendingConversations.has(conversation.id)) { attachmentDrafts.remove(conversation.id, button.dataset.removeAttachment!); render(); } });
    const input = composer.querySelector<HTMLInputElement>('#message-input');
    if (input) input.disabled = sending || !canCompose(conversation);
    const send = composer.querySelector<HTMLButtonElement>('.send');
    if (send) { send.disabled = sending || !cryptoReady || !canCompose(conversation); send.setAttribute('aria-label', sending ? 'Uploading attachments' : 'Send message and attachments'); }
  }
  if (composer && conversation) composer.onsubmit = async e => { e.preventDefault(); const input = app.querySelector<HTMLInputElement>('#message-input')!; const text = input.value.trim(); const queued = [...attachmentDrafts.list(conversation.id)]; if ((!text && !queued.length) || sendingConversations.has(conversation.id) || !cryptoReady || !canCompose(conversation)) return; sendingConversations.add(conversation.id); input.disabled = true; try { for (const item of queued) { item.error = undefined; try { await sendAttachment(item.file, conversation, (uploaded, total) => { item.percent = Math.floor(uploaded / total * 100); const status = app.querySelector<HTMLElement>(`[data-pending-progress="${item.id}"]`); if (status) { status.textContent = `Uploading · ${item.percent}%`; status.style.setProperty('--upload-progress', `${item.percent}%`); } }); attachmentDrafts.remove(conversation.id, item.id); } catch (error) { item.error = error instanceof Error ? error.message : 'Upload failed. Press Send to retry.'; throw error; } }
    if (editingMessageId) { const path = group ? `/groups/${encodeURIComponent(group.id)}/messages/${encodeURIComponent(editingMessageId)}` : `/messages/${encodeURIComponent(editingMessageId)}`; if (friend) { const envelope = await encryptMessage(me!.id, friend.id, text, fetchFriendKey); const selfEnvelope = await encryptMessage(me!.id, me!.id, text, fetchFriendKey); await api(path, { method: 'PATCH', body: JSON.stringify({ ...envelope, selfEnvelope }) }); } else if (text && group) { const envelopes: Record<string, { iv: string; ciphertext: string }> = {}; for (const member of group.members.filter(member => member.encryptionReady !== false)) { try { envelopes[member.id] = await encryptMessage(me!.id, member.id, text, fetchFriendKey); } catch (error) { if (member.id === me!.id) throw error; } } await api(path, { method: 'PATCH', body: JSON.stringify({ envelopes }) }); } decryptedCache.delete(editingMessageId); editingMessageId = ''; }
    else if (text && friend) { const envelope = await encryptMessage(me!.id, friend.id, text, fetchFriendKey); const selfEnvelope = await encryptMessage(me!.id, me!.id, text, fetchFriendKey); await api('/messages', { method: 'POST', body: JSON.stringify({ to: friend.username, ...envelope, selfEnvelope }) }); }
    else if (text && group) { const envelopes: Record<string, { iv: string; ciphertext: string }> = {}; for (const member of group.members.filter(member => member.encryptionReady !== false)) { try { envelopes[member.id] = await encryptMessage(me!.id, member.id, text, fetchFriendKey); } catch (error) { if (member.id === me!.id) throw error; } } await api(`/groups/${encodeURIComponent(group.id)}/messages`, { method: 'POST', body: JSON.stringify({ envelopes }) }); }
    input.value = ''; if ((activeFriend || activeGroup)?.id === conversation.id) { const current = app.querySelector<HTMLInputElement>('#message-input'); if (current) current.value = ''; } setAttachmentStatus(''); await refreshMessages(conversation);
  } catch (error) { setAttachmentStatus(error instanceof Error ? error.message : 'Send failed.'); } finally { sendingConversations.delete(conversation.id); if ((activeFriend || activeGroup)?.id === conversation.id) { render(); app.querySelector<HTMLInputElement>('#message-input')?.focus(); } } };
  app.querySelector<HTMLButtonElement>('#attach-button')?.addEventListener('click', () => {
    if (!conversation) return;
    const target = conversation;
    // Keep the native picker outside the frequently replaced chat DOM.
    const picker = document.createElement('input'); picker.type = 'file'; picker.multiple = true; picker.hidden = true; document.body.append(picker);
    picker.addEventListener('cancel', () => picker.remove(), { once: true });
    picker.addEventListener('change', () => {
      const files = Array.from(picker.files || []); picker.remove();
      try { stageAttachments(files, target); } catch (error) { showError(error); }
    }, { once: true });
    picker.click();
  });
  app.querySelector<HTMLInputElement>('#attachment-input')?.removeAttribute('accept');
  composer?.addEventListener('paste', async event => {
    const files = Array.from(event.clipboardData?.items || [])
      .filter(item => item.kind === 'file')
      .map(item => item.getAsFile()).filter((file): file is File => !!file);
    if (!files.length) return;
    event.preventDefault();
    if (!conversation) return;
    const target = conversation;
    try { stageAttachments(files, target); } catch (error) { showError(error); }
  });
  app.querySelectorAll<HTMLButtonElement>('[data-attachment-load]').forEach(button => button.addEventListener('click', async () => {
    const id = button.dataset.attachmentLoad; const target = conversation; if (!id || !target || attachmentUrlCache.has(id)) return;
    if (button.textContent?.startsWith('Download file')) { void downloadAttachment(id, target); return; }
    button.disabled = true;
    try { await prepareVideoPreview(id, target); }
    catch (error) { showError(error); }
    finally { button.disabled = false; }
  }));
  app.querySelectorAll<HTMLElement>('[data-attachment-download]').forEach(button => button.addEventListener('click', event => {
    event.preventDefault();
    const id = button.dataset.attachmentDownload;
    if (id && conversation) void downloadAttachment(id, conversation);
  }));
  app.querySelectorAll<HTMLElement>('[data-browser-save]').forEach(link => link.addEventListener('click', () => {
    const id = link.dataset.browserSave;
    if (id) updateDownload(id, { state: 'requested', percent: 100 });
  }));
  app.querySelectorAll<HTMLButtonElement>('[data-video-play]').forEach(button => button.addEventListener('click', async () => {
    const video = button.closest('.video-player-shell')?.querySelector<HTMLVideoElement>('video');
    if (!video) return;
    await playInlineVideo(video);
  }));
  app.querySelectorAll<HTMLButtonElement>('[data-video-toggle]').forEach(button => button.addEventListener('click', () => {
    const shell = button.closest('.video-player-shell'); const video = shell?.querySelector<HTMLVideoElement>('video');
    if (!video) return;
    if (video.paused) void playInlineVideo(video); else video.pause();
  }));
  app.querySelectorAll<HTMLInputElement>('[data-video-seek]').forEach(input => input.addEventListener('input', () => {
    const video = input.closest('.video-player-shell')?.querySelector<HTMLVideoElement>('video');
    if (video && Number.isFinite(video.duration)) video.currentTime = Number(input.value) / 1000 * video.duration;
  }));
  app.querySelectorAll<HTMLInputElement>('[data-video-volume]').forEach(input => input.addEventListener('input', () => {
    const video = input.closest('.video-player-shell')?.querySelector<HTMLVideoElement>('video');
    const button = input.closest('.video-player-shell')?.querySelector<HTMLButtonElement>('[data-video-volume-toggle]');
    if (video) { video.volume = Number(input.value); video.muted = video.volume === 0; if (button) { button.innerHTML = videoVolumeIcon(video.muted); button.setAttribute('aria-label', video.muted ? 'Unmute video' : 'Mute video'); button.title = video.muted ? 'Unmute' : 'Mute'; } }
  }));
  app.querySelectorAll<HTMLButtonElement>('[data-video-volume-toggle]').forEach(button => button.addEventListener('click', () => {
    const shell = button.closest('.video-player-shell'); const video = shell?.querySelector<HTMLVideoElement>('video'); const volume = shell?.querySelector<HTMLInputElement>('[data-video-volume]');
    if (video) { video.muted = !video.muted; button.innerHTML = videoVolumeIcon(video.muted); button.setAttribute('aria-label', video.muted ? 'Unmute video' : 'Mute video'); button.title = video.muted ? 'Unmute' : 'Mute'; if (volume && !video.muted && Number(volume.value) === 0) { volume.value = '0.7'; video.volume = 0.7; } }
  }));
  app.querySelectorAll<HTMLButtonElement>('[data-video-fullscreen]').forEach(button => button.addEventListener('click', () => {
    const shell = button.closest('.video-player-shell');
    if (!shell) return;
    if (document.fullscreenElement === shell) void document.exitFullscreen().catch(() => undefined);
    else void shell.requestFullscreen().catch(() => { const video = shell.querySelector<HTMLVideoElement>('video'); if (video) void playInlineVideo(video); });
  }));
  const prepareVisibleVideo = (card: HTMLElement) => {
    if (!card.isConnected) return;
    const id = card.dataset.videoPreview;
    if (!id || !conversation || pendingAttachmentLoads.has(id) || previewTransfers.get(id)?.error) return;
    void prepareVideoPreview(id, conversation).catch(() => { /* Error state is rendered by the loader. */ });
  };
  if ('IntersectionObserver' in window) previewObserver = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      previewObserver?.unobserve(entry.target);
      prepareVisibleVideo(entry.target as HTMLElement);
    }
  }, { root: app.querySelector('#messages'), rootMargin: '320px' });
  app.querySelectorAll<HTMLElement>('[data-video-preview]').forEach(card => {
    if (previewObserver) previewObserver.observe(card);
    else prepareVisibleVideo(card);
  });
  app.querySelectorAll<HTMLVideoElement>('.message-attachment-video').forEach(video => {
    const compatibility = video.parentElement?.querySelector<HTMLButtonElement>('[data-video-compatibility]');
    if (compatibility && video.parentElement) installCompatibilityPicture(video.parentElement, video, compatibility);
    const play = video.parentElement?.querySelector<HTMLButtonElement>('[data-video-play]');
    const toggle = video.parentElement?.querySelector<HTMLButtonElement>('[data-video-toggle]');
    const seek = video.parentElement?.querySelector<HTMLInputElement>('[data-video-seek]');
    const time = video.parentElement?.querySelector<HTMLElement>('[data-video-time]');
    const previous = videoPlayback.get(video.dataset.videoFile || '');
    const updateControls = () => {
      if (toggle) { toggle.innerHTML = video.paused ? videoPlayIcon : videoPauseIcon; toggle.setAttribute('aria-label', video.paused ? 'Play video' : 'Pause video'); toggle.title = video.paused ? 'Play' : 'Pause'; }
      if (time) time.textContent = `${formatVideoTime(video.currentTime)} / ${formatVideoTime(video.duration)}`;
      if (seek && Number.isFinite(video.duration) && video.duration > 0) seek.value = String(Math.round(video.currentTime / video.duration * 1000));
    };
    video.addEventListener('playing', () => { if (play) play.hidden = true; updateControls(); });
    video.addEventListener('pause', () => { if (play && video.currentTime < video.duration) play.hidden = false; updateControls(); });
    video.addEventListener('ended', () => { if (play) { play.hidden = false; play.textContent = '↻'; play.setAttribute('aria-label', 'Replay video'); } updateControls(); });
    video.addEventListener('timeupdate', updateControls);
    video.addEventListener('loadedmetadata', updateControls);
    video.addEventListener('click', event => { if ((event.target as HTMLElement).closest('.pulse-video-controls')) return; if (video.paused) void playInlineVideo(video); else video.pause(); });
    video.addEventListener('keydown', event => {
      if (event.key === ' ' || event.key === 'k') { event.preventDefault(); if (video.paused) void playInlineVideo(video); else video.pause(); }
      else if (event.key === 'ArrowLeft' && Number.isFinite(video.duration)) video.currentTime = Math.max(0, video.currentTime - 5);
      else if (event.key === 'ArrowRight' && Number.isFinite(video.duration)) video.currentTime = Math.min(video.duration, video.currentTime + 5);
      else if (event.key === 'ArrowUp') video.volume = Math.min(1, video.volume + 0.1);
      else if (event.key === 'ArrowDown') video.volume = Math.max(0, video.volume - 0.1);
    });
    if (previous) video.addEventListener('loadedmetadata', () => { video.currentTime = Math.min(previous.currentTime, Number.isFinite(video.duration) ? video.duration : previous.currentTime); if (!previous.paused) void video.play().catch(() => undefined); }, { once: true });
    video.addEventListener('error', () => {
      reportInlineVideoError(video);
    }, { once: true });
    video.load();
  });
  const main = app.querySelector<HTMLElement>('.main');
  if (main && conversation) {
    let dragDepth = 0;
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types || []).includes('Files');
    main.addEventListener('dragenter', event => { if (!hasFiles(event)) return; event.preventDefault(); dragDepth++; main.classList.add('drag-active'); });
    main.addEventListener('dragover', event => { if (hasFiles(event)) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; } });
    main.addEventListener('dragleave', event => { if (!hasFiles(event)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) main.classList.remove('drag-active'); });
    main.addEventListener('drop', async event => {
      if (!hasFiles(event)) return; event.preventDefault(); dragDepth = 0; main.classList.remove('drag-active');
      const files = Array.from(event.dataTransfer?.files || []); const target = conversation;
      try { stageAttachments(files, target); } catch (error) { showError(error); }
    });
  }
  if (activeServer) app.querySelector<HTMLButtonElement>('#call-button')?.remove();
  if (screenSharing || voiceVideoPeers.length) app.querySelector<HTMLButtonElement>('#watch-screen-button')?.remove();
  app.querySelector<HTMLButtonElement>('#call-button')?.addEventListener('click', () => { if (friend) { if (incomingCall?.caller.id === friend.id) void joinIncomingCall(); else void toggleCall(); } else if (group) void toggleGroupCall(group); });
  app.querySelector<HTMLButtonElement>('#call-mute')?.addEventListener('click', () => { voiceMuted = voice.toggleMute(); render(); });
  app.querySelector<HTMLButtonElement>('#call-deafen')?.addEventListener('click', () => { voiceDeafened = voice.toggleDeafen(); render(); });
  app.querySelectorAll<HTMLInputElement>('[data-participant-volume], [data-participant-stream-volume]').forEach(input => {
    const userId = input.dataset.participantVolume || input.dataset.participantStreamVolume;
    const stream = !!input.dataset.participantStreamVolume;
    if (!userId) return;
    const storageKey = `pulse.${stream ? 'stream' : 'voice'}Volume.${userId}`;
    const savedValue = localStorage.getItem(storageKey); const saved = Number(savedValue);
    if (savedValue !== null && Number.isFinite(saved) && saved >= 0 && saved <= 300) { input.value = String(saved); voice.setParticipantVolume(userId, saved, stream); input.parentElement?.querySelector<HTMLOutputElement>('output')?.replaceChildren(`${saved}%`); }
    input.addEventListener('input', () => { const value = Number(input.value); voice.setParticipantVolume(userId, value, stream); localStorage.setItem(storageKey, String(value)); input.parentElement?.querySelector<HTMLOutputElement>('output')?.replaceChildren(`${value}%`); });
  });
  app.querySelector<HTMLButtonElement>('#watch-screen-button')?.addEventListener('click', () => { screenViewOpen = !screenViewOpen; render(); });
  app.querySelector<HTMLButtonElement>('#call-leave')?.addEventListener('click', leaveCall);
  app.querySelector<HTMLButtonElement>('#screen-quality-toggle')?.addEventListener('click', () => { screenQualityOpen = !screenQualityOpen; render(); });
  app.querySelector<HTMLButtonElement>('#screen-share-button')?.addEventListener('click', async () => {
    try { if (screenSharing) await voice.stopScreenShare(); else await voice.startScreenShare(screenShareSettings); }
    catch (error) { showError(error); }
  });
  app.querySelector<HTMLSelectElement>('#screen-resolution')?.addEventListener('change', event => {
    screenResolution = (event.currentTarget as HTMLSelectElement).value; localStorage.setItem('pulse.screenResolution', screenResolution);
    const size = screenResolution === '720' ? { width: 1280, height: 720 } : screenResolution === '1440' ? { width: 2560, height: 1440 } : { width: 1920, height: 1080 };
    void voice.updateScreenShareSettings({ ...size, fps: Number(screenFps) }).catch(showError);
  });
  app.querySelector<HTMLSelectElement>('#screen-fps')?.addEventListener('change', event => {
    screenFps = (event.currentTarget as HTMLSelectElement).value; localStorage.setItem('pulse.screenFps', screenFps);
    void voice.updateScreenShareSettings({ ...screenSize, fps: Number(screenFps) }).catch(showError);
  });
  app.querySelector<HTMLInputElement>('#voice-endpoint')?.addEventListener('change', e => localStorage.setItem('pulse.signalUrl', (e.currentTarget as HTMLInputElement).value.trim()));
  // Keep decoded media and controls alive across presence/message refreshes.
  for (const [id, retained] of retainedPlayers) {
    const replacement = app.querySelector<HTMLElement>(`[data-video-shell="${id}"]`);
    const oldVideo = retained.querySelector<HTMLVideoElement>('video');
    const newVideo = replacement?.querySelector<HTMLVideoElement>('video');
    if (!replacement || !oldVideo || oldVideo.src !== newVideo?.src) continue;
    const nextDownload = replacement.querySelector('[data-attachment-download], [data-browser-save]');
    const oldDownload = retained.querySelector('[data-attachment-download], [data-browser-save]');
    if (nextDownload && oldDownload) oldDownload.replaceWith(nextDownload);
    replacement.replaceWith(retained);
    if (videoPlayback.get(id)?.paused === false) void oldVideo.play().catch(error => reportInlineVideoError(oldVideo, error));
  }
  const nextDraft = app.querySelector<HTMLInputElement>('#message-input');
  if (nextDraft && draft) { nextDraft.value = draft; if (wasComposing) nextDraft.focus(); }
  const area = app.querySelector('#messages'); if (area && friend) area.scrollTop = area.scrollHeight;
}

function showError(error: unknown) { notice = error instanceof Error ? error.message : 'Something went wrong.'; render(); window.setTimeout(() => { notice = ''; app.querySelector('.toast')?.classList.remove('show'); }, 3500); }

function isPulseAdmin() { return me?.username.trim().toLowerCase() === 'zzz'; }

async function refreshAdminSuggestions() {
  if (!isPulseAdmin()) return;
  adminSuggestionsLoading = true; adminSuggestionsError = '';
  if (settingsOpen && settingsTab === 'admin') renderSettings();
  try {
    const result = await api<{ suggestions: AdminSuggestion[] }>('/admin/suggestions');
    adminSuggestions = result.suggestions;
  } catch (error) {
    adminSuggestionsError = error instanceof Error ? error.message : 'Could not load suggestions.';
  } finally {
    adminSuggestionsLoading = false;
    if (settingsOpen && settingsTab === 'admin') renderSettings();
  }
}

async function updateAdminSuggestion(id: string, status: SuggestionStatus) {
  const previous = adminSuggestions.find(item => item.id === id)?.status || '';
  const select = app.querySelector<HTMLSelectElement>(`[data-admin-suggestion-status="${id}"]`);
  if (select) select.disabled = true;
  try {
    await api(`/admin/suggestions/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
    const suggestion = adminSuggestions.find(item => item.id === id);
    if (suggestion) suggestion.status = status;
    notice = 'Suggestion status updated.';
    renderSettings();
    window.setTimeout(() => { notice = ''; app.querySelector('.toast')?.classList.remove('show'); }, 2500);
  } catch (error) {
    if (select) { select.value = previous; select.disabled = false; }
    showError(error);
  }
}

window.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !settingsOpen && (activeFriend || activeGroup)) { event.preventDefault(); app.querySelector<HTMLInputElement>('#message-search')?.focus(); }
  if (event.key === 'Escape' && editingMessageId) { editingMessageId = ''; render(); }
});

function closeUserPopup() { app.querySelector('.user-popup-layer')?.remove(); }
function userForId(userId: string): User | undefined { return [me, ...friends.friends, ...friends.incoming, ...friends.outgoing, ...(activeGroup?.members || [])].find(candidate => candidate?.id === userId); }
async function openProfileCard(userId: string) {
  const known = userForId(userId); if (!known) return;
  try {
    const profile = await api<{ profile: Pick<User, 'displayName' | 'bio' | 'avatar' | 'banner'> }>(`/profile/${encodeURIComponent(userId)}`);
    const person = { ...known, ...profile.profile };
    closeUserPopup();
    app.insertAdjacentHTML('beforeend', `<div class="user-popup-layer profile-card-layer" data-popup-dismiss><section class="profile-card" role="dialog" aria-modal="true" aria-label="${esc(displayName(person))}'s profile"><button type="button" class="profile-card-close" data-popup-close aria-label="Close">×</button><div class="profile-card-banner" ${person.banner ? `style="background-image:url('${esc(person.banner)}')"` : ''}></div><div class="profile-card-avatar">${avatar(person, 'profile-large')}</div><div class="profile-card-content"><h2>${esc(displayName(person))}</h2><span>@${esc(person.username)}</span><p>${esc(person.bio || 'No bio yet.')}</p><div class="profile-card-actions"><button type="button" class="secondary-button" data-profile-message="${esc(person.id)}">Message</button>${person.id !== me?.id ? `<button type="button" class="secondary-button" data-profile-block="${esc(person.id)}">${blockedUsers.includes(person.id) ? 'Unblock' : 'Block'}</button>` : ''}</div></div></section></div>`);
    app.querySelector('[data-popup-dismiss]')?.addEventListener('click', event => { if (event.target === event.currentTarget) closeUserPopup(); });
    app.querySelector('[data-popup-close]')?.addEventListener('click', closeUserPopup);
    app.querySelector<HTMLButtonElement>('[data-profile-message]')?.addEventListener('click', () => { const target = friends.friends.find(item => item.id === person.id); if (target) { closeUserPopup(); openFriend(target); } });
    app.querySelector<HTMLButtonElement>('[data-profile-block]')?.addEventListener('click', () => void toggleBlock(person.id));
  } catch (error) { showError(error); }
}
async function toggleBlock(userId: string) {
  const blocked = blockedUsers.includes(userId);
  try {
    const result = await api<{ blockedUsers: string[] }>(`/users/${encodeURIComponent(userId)}/block`, { method: blocked ? 'DELETE' : 'POST', body: '{}' });
    blockedUsers = result.blockedUsers; closeUserPopup(); await refreshFriends();
    if (activeFriend?.id === userId && !blocked) { activeFriend = undefined; messages = []; }
    notice = blocked ? 'Account unblocked.' : 'Account blocked.'; render();
  } catch (error) { showError(error); }
}
async function addFriendToGroup(groupId: string, userId: string) {
  try {
    const result = await api<{ group: GroupChat }>(`/groups/${encodeURIComponent(groupId)}/members`, { method: 'POST', body: JSON.stringify({ userId }) });
    groups = groups.map(group => group.id === result.group.id ? result.group : group);
    groups = await Promise.all(groups.map(async group => ({ ...group, members: await Promise.all(group.members.map(async member => member.id === me?.id ? me : hydrateProfile(member))) })));
    if (activeGroup?.id === groupId) activeGroup = groups.find(group => group.id === groupId);
    closeUserPopup(); render(); notice = 'Friend added to the group.'; render();
  } catch (error) { showError(error); }
}
async function createGroupWithFriend(friend: User) {
  if (!me) return;
  groupPreselectedMemberIds = [friend.id]; creatingGroup = true; creatingServer = false; creatingServerChannel = false; creatingServerRole = false; closeUserPopup(); render();
}
app.addEventListener('contextmenu', event => {
  const element = (event.target as HTMLElement).closest<HTMLElement>('[data-user-context], [data-friend], [data-group]');
  if (element?.dataset.group && !element.dataset.userContext) {
    const item = groups.find(group => group.id === element.dataset.group); if (!item) return;
    event.preventDefault(); closeUserPopup();
    const menu = document.createElement('div'); menu.className = 'pulse-context-menu'; menu.style.left = `${Math.min(event.clientX, window.innerWidth - 220)}px`; menu.style.top = `${Math.min(event.clientY, window.innerHeight - 120)}px`;
    menu.innerHTML = '<button type="button" data-group-action="open">Open group</button><button type="button" data-group-action="rename">Rename group</button><button type="button" class="danger" data-group-action="leave">Leave group</button>'; app.append(menu);
    menu.querySelector('[data-group-action="open"]')?.addEventListener('click', () => { menu.remove(); openGroup(item); });
    menu.querySelector('[data-group-action="rename"]')?.addEventListener('click', async () => { const name = window.prompt('New group name', item.name)?.trim(); menu.remove(); if (!name) return; try { await api(`/groups/${encodeURIComponent(item.id)}`, { method: 'POST', body: JSON.stringify({ name }) }); item.name = name; if (activeGroup?.id === item.id) activeGroup.name = name; render(); } catch (error) { showError(error); } });
    menu.querySelector('[data-group-action="leave"]')?.addEventListener('click', async () => { menu.remove(); if (!window.confirm(`Leave ${item.name}?`)) return; try { await api(`/groups/${encodeURIComponent(item.id)}`, { method: 'DELETE' }); groups = groups.filter(group => group.id !== item.id); if (activeGroup?.id === item.id) { activeGroup = undefined; messages = []; } render(); } catch (error) { showError(error); } });
    const closeGroupMenu = (outside: Event) => { if (!menu.contains(outside.target as Node)) { menu.remove(); document.removeEventListener('pointerdown', closeGroupMenu); } };
    window.setTimeout(() => document.addEventListener('pointerdown', closeGroupMenu), 0); return;
  }
  const target = element;
  const userId = target?.dataset.userContext || target?.dataset.friend;
  const person = userId ? userForId(userId) : undefined;
  if (!person || person.id === me?.id) return;
  event.preventDefault(); closeUserPopup();
  const friend = friends.friends.find(item => item.id === person.id);
  const canAdd = !!friend && groups.some(item => !item.members.some(member => member.id === person.id));
  const menu = document.createElement('div'); menu.className = 'pulse-context-menu'; menu.setAttribute('role', 'menu');
  menu.style.left = `${Math.min(event.clientX, window.innerWidth - 220)}px`; menu.style.top = `${Math.min(event.clientY, window.innerHeight - 245)}px`;
  menu.innerHTML = `<button type="button" role="menuitem" data-context-action="profile">View profile</button>${friend ? '<button type="button" role="menuitem" data-context-action="message">Message</button><button type="button" role="menuitem" data-context-action="create-group">Create group chat</button>' : ''}${canAdd ? `<button type="button" role="menuitem" data-context-action="groups">Add to group…</button><div class="context-submenu" hidden>${groups.filter(item => !item.members.some(member => member.id === person.id)).map(item => `<button type="button" role="menuitem" data-add-group="${esc(item.id)}">${esc(item.name)}</button>`).join('')}</div>` : ''}<button type="button" role="menuitem" class="danger" data-context-action="block">${blockedUsers.includes(person.id) ? 'Unblock' : 'Block'} @${esc(person.username)}</button>`;
  app.append(menu);
  const closeMenu = (outside: Event) => { if (!menu.contains(outside.target as Node)) { menu.remove(); document.removeEventListener('pointerdown', closeMenu); } };
  window.setTimeout(() => document.addEventListener('pointerdown', closeMenu), 0);
  menu.querySelector('[data-context-action="profile"]')?.addEventListener('click', () => { menu.remove(); void openProfileCard(person.id); });
  menu.querySelector('[data-context-action="message"]')?.addEventListener('click', () => { menu.remove(); if (friend) openFriend(friend); });
  menu.querySelector('[data-context-action="create-group"]')?.addEventListener('click', () => { menu.remove(); if (friend) void createGroupWithFriend(friend); });
  menu.querySelector('[data-context-action="groups"]')?.addEventListener('click', () => { const submenu = menu.querySelector<HTMLElement>('.context-submenu'); if (submenu) submenu.hidden = !submenu.hidden; });
  menu.querySelectorAll<HTMLButtonElement>('[data-add-group]').forEach(button => button.addEventListener('click', () => { menu.remove(); void addFriendToGroup(button.dataset.addGroup!, person.id); }));
  menu.querySelector('[data-context-action="block"]')?.addEventListener('click', () => { menu.remove(); void toggleBlock(person.id); });
});
app.addEventListener('click', event => {
  const target = event.target as HTMLElement;
  const menu = app.querySelector('.pulse-context-menu'); if (menu && !menu.contains(target)) menu.remove();
});

async function signOut() {
  attachmentDrafts.clear();
  await cancelOutgoingCallInvite();
  try { await api('/logout', { method: 'POST', body: '{}' }); } catch {}
  token = ''; me = undefined; activeFriend = undefined; activeGroup = undefined; activeServer = undefined; groups = []; servers = []; incomingCall = undefined; settingsOpen = false;
  localStorage.removeItem('pulse.authToken'); voice.leave(); renderAuth();
}

function audioDeviceOptions(kind: 'audioinput' | 'audiooutput', selectedId: string) {
  const devices = audioDevices.filter(device => device.kind === kind);
  const unavailable = selectedId && !devices.some(device => device.deviceId === selectedId)
    ? `<option value="${esc(selectedId)}" selected>Previously selected device (unavailable)</option>`
    : '';
  return `<option value="" ${selectedId ? '' : 'selected'}>Windows default</option>${unavailable}${devices.map((device, index) => `<option value="${esc(device.deviceId)}" ${device.deviceId === selectedId ? 'selected' : ''}>${esc(device.label || `${kind === 'audioinput' ? 'Microphone' : 'Speaker'} ${index + 1}`)}</option>`).join('')}`;
}

async function refreshAudioDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) { audioDeviceMessage = 'Audio device selection is unavailable in this app environment.'; renderSettings(); return; }
  audioDevicesLoading = true;
  audioDeviceMessage = 'Looking for audio devices…';
  renderSettings();
  try {
    audioDevices = (await navigator.mediaDevices.enumerateDevices()).filter(device => (device.kind === 'audioinput' || device.kind === 'audiooutput') && device.deviceId !== 'default');
    audioDeviceMessage = audioDevices.some(device => device.label) ? 'Device list is up to date. Changes apply to your next call or immediately during a call.' : 'Windows has not shared device names yet. Start a call and allow microphone access, then reopen this tab.';
  } catch (error) {
    audioDeviceMessage = error instanceof Error ? `Could not list audio devices: ${error.message}` : 'Could not list audio devices.';
  } finally {
    audioDevicesLoading = false;
    if (settingsOpen && settingsTab === 'calls') renderSettings();
  }
}

function renderSettings() {
  if (!me) return;
  app.classList.add('settings-view');
  const callActive = voiceState === 'connected' || voiceState === 'waiting' || voiceState === 'connecting' || voiceState === 'reconnecting';
  const railCall = callRailMarkup();
  const profileSettings = `<form id="profile-form" class="settings-form"><section class="settings-section"><div class="settings-section-heading"><div><h2>Profile appearance</h2><p>Choose how friends see you.</p></div></div>
    <div class="banner-tools"><label class="banner-preview" id="banner-preview" style="${me.banner ? `background-image:url('${esc(me.banner)}')` : ''}"><span>Click to choose a banner</span><input type="file" id="banner-file" accept="image/png,image/jpeg,image/webp" aria-label="Choose banner image"></label><button type="button" class="text-button" id="clear-banner" ${me.banner ? '' : 'hidden'}>Remove banner</button></div>
    <div class="avatar-editor"><label class="profile-avatar-picker" title="Choose profile picture">${avatar(me, 'profile-large')}<span>Change</span><input type="file" id="avatar-file" accept="image/png,image/jpeg,image/webp,image/gif" aria-label="Choose profile picture"></label><button type="button" class="text-button" id="clear-avatar" ${me.avatar ? '' : 'hidden'}>Remove</button></div>
    <label class="field-label">Display name<input name="displayName" required minlength="1" maxlength="40" value="${esc(displayName(me))}" placeholder="What should friends call you?"></label>
    <label class="field-label">Bio<textarea name="bio" maxlength="160" placeholder="A little about you">${esc(me.bio || '')}</textarea><small class="field-hint">Up to 160 characters. Your friends can see this.</small></label>
    <label class="field-label">Username<div class="readonly-field">@${esc(me.username)}<small>Your username is used to sign in and add friends.</small></div></label>
    <div class="settings-form-error" id="profile-error" role="alert"></div><div class="settings-form-actions"><span>GIF, PNG, JPEG, or WebP avatar · avatar up to 512 KB · banner up to 768 KB</span><button class="primary-button" type="submit">Save changes</button></div>
  </section></form>`;
  const totpUri = totpSetup ? `otpauth://totp/${encodeURIComponent(`${totpSetup.issuer}:${totpSetup.account}`)}?secret=${totpSetup.secret}&issuer=${encodeURIComponent(totpSetup.issuer)}&algorithm=SHA1&digits=6&period=30` : '';
  const authenticatorSettings = `<div class="twofactor-row"><div><strong>Authenticator app</strong><p>${me.authenticatorEnabled ? 'Use an app code or recovery code each time you sign in.' : 'Add codes from an authenticator app such as Aegis, 1Password, or Google Authenticator.'}</p></div>${me.authenticatorEnabled ? '' : `<button type="button" class="secondary-button" id="totp-start" ${totpSetup ? 'disabled' : ''}>Set up app</button>`}</div>
    ${totpSetup ? `<div class="totp-setup"><p>Scan this QR code with your authenticator app, or enter the setup key below. The key stays on this device.</p><div class="totp-qr-wrap"><img id="totp-qr" class="totp-qr" alt="Authenticator setup QR code"/><span id="totp-qr-status">Preparing secure QR code…</span></div><code class="totp-secret">${esc(totpSetup.secret)}</code><small>Account: ${esc(totpSetup.account)} · SHA1 · 6 digits · refresh every 30 seconds</small><a class="totp-open-link" href="${esc(totpUri)}">Open authenticator app</a><label class="field-label">Enter the current app code<input id="totp-setup-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" minlength="6" maxlength="6" placeholder="6-digit code"></label><div class="totp-actions"><button type="button" class="primary-button security-verify" id="totp-confirm">Verify and enable</button><button type="button" class="secondary-button" id="totp-cancel">Cancel</button></div></div>` : ''}
    ${me.authenticatorEnabled ? `<div class="totp-disable"><label class="field-label">Authenticator or unused recovery code<input id="totp-disable-code" autocomplete="one-time-code" maxlength="19" placeholder="Code required to disable"></label><button type="button" class="secondary-button" id="totp-disable">Disable authenticator</button></div>` : ''}
    ${totpRecoveryCodes.length ? `<div class="totp-recovery"><strong>Save your recovery codes now</strong><p>Each code works once if you lose your authenticator. Umbra will not show them again.</p><pre>${totpRecoveryCodes.map(esc).join('\n')}</pre><div class="totp-actions"><button type="button" class="secondary-button" id="totp-copy-codes">Copy codes</button><button type="button" class="secondary-button" id="totp-dismiss-codes">I saved them</button></div></div>` : ''}
    <div class="settings-form-error" role="alert">${esc(totpError)}</div>`;
  const securitySettings = `<section class="settings-section"><div class="settings-section-heading"><div><h2>Sign-in security</h2><p>Email sign-in and an optional second step for new sign-ins.</p></div></div>
    <label class="field-label">Email address<input id="security-email" type="email" maxlength="254" value="${esc(me.email || '')}" placeholder="you@example.com" autocomplete="email"></label><div class="security-status ${me.emailVerified ? 'verified' : ''}">${me.emailVerified ? 'Verified · email can be used to sign in' : me.email ? 'Not verified yet' : 'Add and verify an email to enable email sign-in'}</div><button type="button" class="secondary-button" id="verify-email-button">${me.emailVerified ? 'Change or re-verify email' : 'Send verification code'}</button>
    <div class="twofactor-row"><div><strong>Email two-factor</strong><p>${me.twoFactorEnabled ? 'An email code is required when no authenticator is configured.' : 'Require an email code after your password.'}</p></div><button type="button" class="secondary-button" id="twofactor-button" ${me.emailVerified ? '' : 'disabled'}>${me.twoFactorEnabled ? 'Turn off' : 'Turn on'}</button></div>
    ${authenticatorSettings}
    ${securityChallenge ? `<label class="field-label">Code sent to ${esc(securityChallenge.email)}<input id="security-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="6-digit code"></label><button type="button" class="primary-button security-verify" id="security-verify">Verify code</button>` : ''}<div class="blocked-settings"><strong>Blocked accounts</strong>${blockedProfiles.map(person => `<div class="blocked-account"><span>@${esc(person.username)}</span><button type="button" class="secondary-button" data-unblock="${esc(person.id)}">Unblock</button></div>`).join('') || '<small>No blocked accounts.</small>'}</div><div class="settings-form-error" role="alert">${esc(securityError)}</div>
  </section>`;
  const callSettings = `<section class="settings-section"><div class="settings-section-heading"><div><h2>Call audio</h2><p>Choose the microphone and speaker Umbra uses for calls.</p></div></div>
    <label class="field-label">Microphone<select id="audio-input" ${audioDevicesLoading ? 'disabled' : ''}>${audioDeviceOptions('audioinput', audioInputDeviceId)}</select><small class="field-hint">Windows default follows your current Windows input device.</small></label>
    <label class="field-label">Speaker<select id="audio-output" ${audioDevicesLoading ? 'disabled' : ''}>${audioDeviceOptions('audiooutput', audioOutputDeviceId)}</select><small class="field-hint">Windows default follows your current Windows output device.</small></label>
    <p class="audio-device-status" role="status" aria-live="polite">${esc(audioDeviceMessage)}</p>
  </section>`;
  const updateSettings = `<section class="settings-section"><div class="settings-section-heading"><div><h2>Updates</h2><p>Umbra asks before installing an update. Beta builds may include unfinished changes.</p></div></div><div class="app-version-row"><span>Installed version</span><strong>v${esc(appVersion)}</strong></div><label class="beta-setting"><span><strong>Check for beta updates</strong><small>Also include prereleases alongside stable updates.</small></span><input id="beta-access" type="checkbox" ${localStorage.getItem('pulse.betaAccess') === 'true' ? 'checked' : ''}><span class="toggle-track" aria-hidden="true"></span></label><div class="update-check-row"><p id="update-check-status" role="status" aria-live="polite">${esc(updateCheckMessage)}</p><button type="button" class="secondary-button" id="check-updates" ${updateChecking ? 'disabled' : ''}>${updateChecking ? 'Checking…' : 'Check for updates'}</button></div></section>`;
  const suggestionsSettings = `<section class="settings-section"><div class="settings-section-heading"><div><h2>Suggestions</h2><p>Tell us what would make Umbra better. Please don’t include passwords or private account details.</p></div></div><form id="suggestion-form" class="suggestion-form"><label class="field-label">Your suggestion<textarea name="suggestion" required minlength="5" maxlength="2000" placeholder="What should we improve or add?"></textarea><small class="field-hint">5–2,000 characters</small></label><p class="suggestion-status" id="suggestion-status" role="status" aria-live="polite"></p><button type="submit" class="primary-button">Send suggestion</button></form></section>`;
  const adminSettings = `<section class="settings-section"><div class="settings-section-heading"><div><h2>Suggestion inbox</h2><p>Review feedback from Umbra users and set its current status.</p></div><button type="button" class="secondary-button" id="admin-suggestions-refresh" ${adminSuggestionsLoading ? 'disabled' : ''}>${adminSuggestionsLoading ? 'Loading…' : 'Refresh'}</button></div>${adminSuggestionsError ? `<p class="settings-form-error" role="alert">${esc(adminSuggestionsError)}</p>` : ''}${adminSuggestionsLoading && !adminSuggestions.length ? '<p class="admin-suggestions-empty">Loading suggestions…</p>' : adminSuggestions.length ? `<div class="admin-suggestions-list">${adminSuggestions.map(item => `<article class="admin-suggestion-card"><div class="admin-suggestion-meta"><strong>@${esc(item.user.username)}</strong><time>${esc(new Date(item.createdAt).toLocaleString())}</time></div><p>${esc(item.text)}</p><label class="admin-suggestion-status">Status<select data-admin-suggestion-status="${esc(item.id)}"><option value="" ${item.status === '' ? 'selected' : ''}>Unreviewed</option><option value="started" ${item.status === 'started' ? 'selected' : ''}>Started</option><option value="not-doing" ${item.status === 'not-doing' ? 'selected' : ''}>Not doing</option><option value="will-do" ${item.status === 'will-do' ? 'selected' : ''}>Will do</option><option value="done" ${item.status === 'done' ? 'selected' : ''}>Done</option></select></label></article>`).join('')}</div>` : '<p class="admin-suggestions-empty">No suggestions yet.</p>'}</section>`;
  if (!isPulseAdmin() && settingsTab === 'admin') settingsTab = 'profile';
  const settingsTitle = settingsTab === 'security' ? 'Security' : settingsTab === 'calls' ? 'Calls' : settingsTab === 'updates' ? 'Updates' : settingsTab === 'suggestions' ? 'Suggestions' : settingsTab === 'admin' ? 'Admin' : 'Profile';
  app.innerHTML = `<aside class="rail"><button class="brand-mark brand-tab" id="friends-home" title="Friends" aria-label="Friends"><img class="app-mark" src="/pulse-mark.svg" alt=""></button>${railCall}<div class="rail-divider"></div><div class="rail-bottom"><button class="account-tab active" id="settings-open" title="Settings" aria-label="Settings">${avatar(me, 'me')}</button></div></aside>
  <aside class="sidebar settings-sidebar"><header class="side-header"><div><div class="eyebrow">UMBRA</div><div class="space-title">Settings</div></div></header><nav class="settings-nav" aria-label="Settings sections"><button class="settings-nav-item ${settingsTab === 'profile' ? 'active' : ''}" data-settings-tab="profile">Profile</button><button class="settings-nav-item ${settingsTab === 'security' ? 'active' : ''}" data-settings-tab="security">Security</button><button class="settings-nav-item ${settingsTab === 'calls' ? 'active' : ''}" data-settings-tab="calls">Calls</button><button class="settings-nav-item ${settingsTab === 'updates' ? 'active' : ''}" data-settings-tab="updates">Updates</button><button class="settings-nav-item ${settingsTab === 'suggestions' ? 'active' : ''}" data-settings-tab="suggestions">Suggestions</button>${isPulseAdmin() ? `<button class="settings-nav-item ${settingsTab === 'admin' ? 'active' : ''}" data-settings-tab="admin">Admin</button>` : ''}</nav><div class="settings-sidebar-bottom"><button class="settings-nav-item signout-item" id="logout-settings" type="button">↪ <span>Sign out</span></button></div></aside>
  <main class="main settings-main"><header class="chat-header"><div class="chat-heading"><div><h1>${settingsTitle}</h1><p>${settingsTab === 'profile' ? 'Edit your public profile.' : settingsTab === 'security' ? 'Manage your sign-in and account protection.' : settingsTab === 'calls' ? 'Choose your call microphone and speaker.' : settingsTab === 'suggestions' ? 'Share ideas and feedback with the Umbra team.' : settingsTab === 'admin' ? 'Manage user suggestions.' : 'Choose which builds Umbra checks for.'}</p></div></div><div class="header-actions"><button type="button" class="settings-close" id="settings-close" title="Close settings" aria-label="Close settings">×</button></div></header><div class="settings-scroll"><div class="settings-content">${settingsTab === 'profile' ? profileSettings : settingsTab === 'security' ? securitySettings : settingsTab === 'calls' ? callSettings : settingsTab === 'suggestions' ? suggestionsSettings : settingsTab === 'admin' ? adminSettings : updateSettings}</div></div></main><div class="toast ${notice ? 'show' : ''}">${esc(notice)}</div>`;
  if (totpUri) {
    const qr = app.querySelector<HTMLImageElement>('#totp-qr');
    const status = app.querySelector<HTMLElement>('#totp-qr-status');
    void QRCode.toDataURL(totpUri, { errorCorrectionLevel: 'M', margin: 2, width: 224, color: { dark: '#11131a', light: '#ffffff' } })
      .then(dataUrl => { if (qr?.isConnected) { qr.src = dataUrl; qr.hidden = false; if (status) status.hidden = true; } })
      .catch(() => { if (status) status.textContent = 'QR code could not be generated. Use the setup key below.'; });
  }
  let avatarData: string | undefined; let bannerData: string | undefined; let clearAvatar = false;
  let clearBanner = false;
  app.querySelector<HTMLButtonElement>('#friends-home')!.onclick = () => { settingsOpen = false; friendsPanel = 'friends'; activeServer = undefined; creatingServer = false; activeFriend = undefined; activeGroup = undefined; messages = []; render(); };
  app.querySelector<HTMLButtonElement>('[data-call-return]')?.addEventListener('click', () => { settingsOpen = false; friendsPanel = 'friends'; if (callFriend) openFriend(callFriend); else if (callServer) openServer(callServer); else if (callGroup) openGroup(callGroup); });
  app.querySelector<HTMLButtonElement>('[data-join-call]')?.addEventListener('click', () => { void joinIncomingCall(); });
  app.querySelector<HTMLButtonElement>('#logout-settings')!.onclick = () => void signOut();
  app.querySelector<HTMLButtonElement>('#settings-close')!.onclick = () => { settingsOpen = false; render(); };
  if (settingsTab === 'security') {
    mountUmbraSettings(app.querySelector('.settings-content')!, api, connection => { umbraConnection = connection; render(); });
    app.querySelector('.settings-content')?.insertAdjacentHTML('beforeend', `<section class="settings-section"><h2>Change password</h2><p>Changing your password signs out all sessions. Your messages and encryption keys stay unchanged.</p><form id="change-password-form" class="settings-form"><label>Current password<input name="currentPassword" type="password" autocomplete="current-password" maxlength="128" required></label><label>New password<input name="password" type="password" autocomplete="new-password" minlength="10" maxlength="128" required></label><label>Confirm new password<input name="confirmPassword" type="password" autocomplete="new-password" minlength="10" maxlength="128" required></label>${me.authenticatorEnabled ? '<label>Authenticator or recovery code<input name="secondFactor" autocomplete="one-time-code" maxlength="24" required></label>' : ''}<p class="settings-form-error" role="alert"></p><button type="submit" class="primary-button">Change password</button></form></section>`);
    const passwordForm = app.querySelector<HTMLFormElement>('#change-password-form')!;
    passwordForm.onsubmit = async event => {
      event.preventDefault();
      const values = new FormData(passwordForm);
      const error = passwordForm.querySelector<HTMLElement>('[role=alert]')!;
      error.textContent = '';
      if (values.get('password') !== values.get('confirmPassword')) { error.textContent = 'Passwords do not match.'; return; }
      const submit = passwordForm.querySelector<HTMLButtonElement>('button[type=submit]')!;
      if (submit.disabled) return;
      submit.disabled = true; submit.textContent = 'Changing password…';
      try {
        await api('/auth/password-change', { method: 'POST', body: JSON.stringify({ currentPassword: values.get('currentPassword'), password: values.get('password'), secondFactor: values.get('secondFactor') || '' }) });
        authMode = 'login'; authPhase = 'credentials'; authError = ''; pendingAuth = undefined;
        await signOut();
        const subtitle = app.querySelector('.auth-subtitle');
        if (subtitle) subtitle.textContent = 'Password changed. Sign in with your new password.';
      } catch (failure) { error.textContent = failure instanceof Error ? failure.message : 'Could not change password.'; }
      finally { submit.disabled = false; submit.textContent = 'Change password'; }
    };
  }
  app.querySelectorAll<HTMLButtonElement>('[data-settings-tab]').forEach(button => button.onclick = () => { settingsTab = button.dataset.settingsTab as typeof settingsTab; renderSettings(); if (settingsTab === 'calls') void refreshAudioDevices(); if (settingsTab === 'admin') void refreshAdminSuggestions(); });
  app.querySelector<HTMLButtonElement>('#admin-suggestions-refresh')?.addEventListener('click', () => void refreshAdminSuggestions());
  app.querySelectorAll<HTMLSelectElement>('[data-admin-suggestion-status]').forEach(select => select.addEventListener('change', () => {
    const id = select.dataset.adminSuggestionStatus;
    const value = select.value as SuggestionStatus;
    if (id && ['', 'started', 'not-doing', 'will-do', 'done'].includes(value)) void updateAdminSuggestion(id, value);
  }));
  app.querySelector<HTMLSelectElement>('#audio-input')?.addEventListener('change', async event => {
    const select = event.currentTarget as HTMLSelectElement;
    select.disabled = true;
    try {
      await voice.setAudioInputDevice(select.value);
      audioInputDeviceId = select.value;
      localStorage.setItem('pulse.audioInput', audioInputDeviceId);
      audioDeviceMessage = audioInputDeviceId ? 'Microphone changed. It will stay selected for future calls.' : 'Using the Windows default microphone.';
    } catch (error) {
      audioDeviceMessage = error instanceof Error ? `Could not change microphone: ${error.message}` : 'Could not change microphone.';
    }
    renderSettings();
  });
  app.querySelector<HTMLSelectElement>('#audio-output')?.addEventListener('change', async event => {
    const select = event.currentTarget as HTMLSelectElement;
    select.disabled = true;
    try {
      await voice.setAudioOutputDevice(select.value);
      audioOutputDeviceId = select.value;
      localStorage.setItem('pulse.audioOutput', audioOutputDeviceId);
      audioDeviceMessage = audioOutputDeviceId ? 'Speaker changed. It will stay selected for future calls.' : 'Using the Windows default speaker.';
    } catch (error) {
      audioDeviceMessage = error instanceof Error ? `Could not change speaker: ${error.message}` : 'Could not change speaker.';
    }
    renderSettings();
  });
  app.querySelector<HTMLInputElement>('#beta-access')?.addEventListener('change', event => { localStorage.setItem('pulse.betaAccess', String((event.currentTarget as HTMLInputElement).checked)); void checkDesktopUpdates(); });
  app.querySelector<HTMLButtonElement>('#check-updates')?.addEventListener('click', () => { void checkDesktopUpdates(); });
  app.querySelector<HTMLFormElement>('#suggestion-form')?.addEventListener('submit', async event => {
    event.preventDefault(); const form = event.currentTarget as HTMLFormElement; const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!; const text = new FormData(form).get('suggestion'); submit.disabled = true;
    try { await api('/suggestions', { method: 'POST', body: JSON.stringify({ text }) }); form.reset(); app.querySelector<HTMLElement>('#suggestion-status')!.textContent = 'Thanks! Your suggestion was sent.'; }
    catch (error) { app.querySelector<HTMLElement>('#suggestion-status')!.textContent = error instanceof Error ? error.message : 'Could not send suggestion. Try again later.'; }
    finally { submit.disabled = false; }
  });
  app.querySelector<HTMLButtonElement>('#verify-email-button')?.addEventListener('click', async () => {
    try { const email = (app.querySelector<HTMLInputElement>('#security-email')!.value || '').trim().toLowerCase(); const result = await api<{ challengeId: string }>('/auth/email-code', { method: 'POST', body: JSON.stringify({ email, purpose: 'verify-email' }) }); securityChallenge = { challengeId: result.challengeId, purpose: 'verify-email', email }; securityError = ''; renderSettings(); }
    catch (error) { securityError = error instanceof Error ? error.message : 'Could not send verification code.'; renderSettings(); }
  });
  app.querySelector<HTMLButtonElement>('#twofactor-button')?.addEventListener('click', async () => {
    if (!me?.email) { securityError = 'Add and verify your email first.'; renderSettings(); return; }
    try { const purpose = me.twoFactorEnabled ? 'disable-2fa' : 'enable-2fa'; const result = await api<{ challengeId: string }>('/auth/email-code', { method: 'POST', body: JSON.stringify({ email: me.email, purpose }) }); securityChallenge = { challengeId: result.challengeId, purpose, email: me.email }; securityError = ''; renderSettings(); }
    catch (error) { securityError = error instanceof Error ? error.message : 'Could not send two-factor code.'; renderSettings(); }
  });
  app.querySelector<HTMLButtonElement>('#totp-start')?.addEventListener('click', async () => {
    try { totpError = ''; totpRecoveryCodes = []; totpSetup = await api<{ challengeId: string; secret: string; account: string; issuer: string }>('/auth/totp/setup', { method: 'POST', body: '{}' }); renderSettings(); }
    catch (error) { totpError = error instanceof Error ? error.message : 'Could not start authenticator setup.'; renderSettings(); }
  });
  app.querySelector<HTMLButtonElement>('#totp-confirm')?.addEventListener('click', async () => {
    if (!totpSetup) return;
    try { const result = await api<{ user: User; recoveryCodes: string[] }>('/auth/totp/confirm', { method: 'POST', body: JSON.stringify({ challengeId: totpSetup.challengeId, code: app.querySelector<HTMLInputElement>('#totp-setup-code')?.value || '' }) }); me = { ...me!, ...result.user }; totpSetup = undefined; totpRecoveryCodes = result.recoveryCodes; totpError = ''; notice = 'Authenticator two-factor is enabled.'; renderSettings(); }
    catch (error) { totpError = error instanceof Error ? error.message : 'Could not verify that authenticator code.'; renderSettings(); }
  });
  app.querySelector<HTMLButtonElement>('#totp-cancel')?.addEventListener('click', () => { totpSetup = undefined; totpError = ''; renderSettings(); });
  app.querySelector<HTMLButtonElement>('#totp-disable')?.addEventListener('click', async () => {
    try { const result = await api<{ user: User }>('/auth/totp/disable', { method: 'POST', body: JSON.stringify({ code: app.querySelector<HTMLInputElement>('#totp-disable-code')?.value || '' }) }); me = { ...me!, ...result.user }; totpRecoveryCodes = []; totpError = ''; notice = 'Authenticator two-factor is disabled.'; renderSettings(); }
    catch (error) { totpError = error instanceof Error ? error.message : 'Could not disable authenticator two-factor.'; renderSettings(); }
  });
  app.querySelector<HTMLButtonElement>('#totp-copy-codes')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(totpRecoveryCodes.join('\n')); notice = 'Recovery codes copied.'; renderSettings(); } catch { totpError = 'Clipboard access was unavailable. Copy the codes manually.'; renderSettings(); } });
  app.querySelector<HTMLButtonElement>('#totp-dismiss-codes')?.addEventListener('click', () => { totpRecoveryCodes = []; renderSettings(); });
  app.querySelector<HTMLButtonElement>('#security-verify')?.addEventListener('click', async () => {
    if (!securityChallenge) return;
    try { const result = await api<{ user?: User }>('/auth/verify-code', { method: 'POST', body: JSON.stringify({ challengeId: securityChallenge.challengeId, code: app.querySelector<HTMLInputElement>('#security-code')!.value }) }); if (result.user) me = { ...me!, ...result.user }; securityChallenge = undefined; securityError = ''; notice = 'Sign-in security updated.'; renderSettings(); }
    catch (error) { securityError = error instanceof Error ? error.message : 'Could not verify code.'; renderSettings(); }
  });
  app.querySelectorAll<HTMLButtonElement>('[data-unblock]').forEach(button => button.addEventListener('click', () => void toggleBlock(button.dataset.unblock!)));
  app.querySelector<HTMLInputElement>('#avatar-file')?.addEventListener('change', async event => {
    try { avatarData = await readImage((event.currentTarget as HTMLInputElement).files?.[0], 512 * 1024, 'Profile picture', true); clearAvatar = false; const preview = app.querySelector('.profile-large') as HTMLElement; if (avatarData) { preview.style.backgroundImage = `url('${avatarData}')`; preview.style.backgroundSize = 'cover'; preview.textContent = ''; app.querySelector<HTMLButtonElement>('#clear-avatar')!.hidden = false; } }
    catch (error) { app.querySelector('#profile-error')!.textContent = error instanceof Error ? error.message : 'Could not read picture.'; }
  });
  app.querySelector<HTMLInputElement>('#banner-file')?.addEventListener('change', async event => {
    try { bannerData = await readImage((event.currentTarget as HTMLInputElement).files?.[0], 768 * 1024, 'Banner'); if (bannerData) (app.querySelector('#banner-preview') as HTMLElement).style.backgroundImage = `url('${bannerData}')`; }
    catch (error) { app.querySelector('#profile-error')!.textContent = error instanceof Error ? error.message : 'Could not read banner.'; }
  });
  app.querySelector<HTMLButtonElement>('#clear-avatar')?.addEventListener('click', () => { clearAvatar = true; avatarData = ''; const preview = app.querySelector('.profile-large') as HTMLElement; preview.style.backgroundImage = ''; preview.textContent = displayName(me!)[0].toUpperCase(); });
  app.querySelector<HTMLButtonElement>('#clear-banner')?.addEventListener('click', () => { clearBanner = true; bannerData = ''; (app.querySelector('#banner-preview') as HTMLElement).style.backgroundImage = ''; app.querySelector<HTMLButtonElement>('#clear-banner')!.hidden = true; });
  app.querySelector<HTMLFormElement>('#profile-form')?.addEventListener('submit', async event => {
    event.preventDefault(); const form = new FormData(event.currentTarget as HTMLFormElement); const submit = app.querySelector<HTMLButtonElement>('#profile-form button[type=submit]')!; submit.disabled = true;
    try { const result = await api<{ user: User; profile: Pick<User, 'avatar' | 'banner' | 'bio'> }>('/profile', { method: 'POST', body: JSON.stringify({ displayName: form.get('displayName'), bio: form.get('bio'), ...(avatarData !== undefined ? { avatar: avatarData } : clearAvatar ? { avatar: '' } : {}), ...(bannerData !== undefined ? { banner: bannerData } : clearBanner ? { banner: '' } : {}) }) }); me = { ...result.user, ...result.profile }; notice = 'Profile saved.'; await refreshFriends(); renderSettings(); }
    catch (error) { app.querySelector('#profile-error')!.textContent = error instanceof Error ? error.message : 'Could not save your profile.'; submit.disabled = false; }
  });
}

async function start() {
  if (receiveBrowserKey(app)) return;
  if (!configuredApi && runningInTauri) {
    hostedOrigin = await preferredHostedOrigin();
    apiBase = hostedOrigin;
  } else if (window.location.origin === UMBRA_ORIGIN) hostedOrigin = UMBRA_ORIGIN;
  else if (window.location.origin === PREVIOUS_UMBRA_ORIGIN) void preferredHostedOrigin().then(origin => { hostedOrigin = origin; });
  if (hostedOrigin === UMBRA_ORIGIN || apiBase === UMBRA_ORIGIN) void hostedVoiceUrl().then(url => { hostedSignal = url; });
  window.setTimeout(() => { void checkDesktopUpdates(); }, 8000);
  navigator.mediaDevices?.addEventListener('devicechange', () => { if (settingsOpen && settingsTab === 'calls') void refreshAudioDevices(); });
  const markUserActive = () => { lastUserActivity = Date.now(); };
  document.addEventListener('pointerdown', markUserActive, { passive: true });
  document.addEventListener('keydown', markUserActive, { passive: true });
  document.addEventListener('pointermove', markUserActive, { passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) lastUserActivity = Date.now(); void syncPresence(); });
  if (token) {
    try { me = await hydrateProfile((await api<{ user: User }>('/me')).user); presencePreference = me.presencePreference || 'online'; lastUserActivity = Date.now(); await syncPresence(); try { await initializeAccountCrypto(me); } catch (error) { notice = `Encryption setup failed: ${error instanceof Error ? error.message : 'sign in again to retry'}`; } await refreshFriends(); await refreshUnread(); render(); }
    catch { token = ''; localStorage.removeItem('pulse.authToken'); renderAuth(); }
  } else renderAuth();
  window.setInterval(async () => {
    if (!me) return;
    if (Date.now() - lastPresencePing >= 15_000) void syncPresence();
    try { const previousCallInvite = incomingCall?.id || ''; const previousIncoming = friends.incoming.map(f => `${f.id}:${f.displayName}`).join(); const previousFriends = friends.friends.map(f => `${f.id}:${f.profileVersion}:${f.displayName}:${f.presence}:${f.customStatus}`).join(); const previousUnread = JSON.stringify(unreadCounts); const previousGroups = groups.map(group => `${group.id}:${group.name}:${group.members.length}`).join(); const previousServers = servers.map(server => `${server.id}:${server.name}:${server.members.length}:${server.channels.length}`).join(); await refreshIncomingCall(); await refreshFriends(); await refreshUnread(); if (previousCallInvite !== (incomingCall?.id || '') || previousIncoming !== friends.incoming.map(f => `${f.id}:${f.displayName}`).join() || previousFriends !== friends.friends.map(f => `${f.id}:${f.profileVersion}:${f.displayName}:${f.presence}:${f.customStatus}`).join() || previousUnread !== JSON.stringify(unreadCounts) || previousGroups !== groups.map(group => `${group.id}:${group.name}:${group.members.length}`).join() || previousServers !== servers.map(server => `${server.id}:${server.name}:${server.members.length}:${server.channels.length}`).join()) render(); if (activeFriend || activeGroup) await refreshMessages(); }
    catch (error) { if (error instanceof Error && error.message === 'Sign in to continue.') { token = ''; me = undefined; localStorage.removeItem('pulse.authToken'); renderAuth(); } }
  }, 3000);
}

async function checkDesktopUpdates() {
  if (updateChecking) return;
  if (!('__TAURI_INTERNALS__' in window)) {
    updateCheckMessage = 'Automatic updates are available in the Umbra desktop app.';
    renderUpdateCheckStatus();
    return;
  }
  updateChecking = true;
  const betaAccess = localStorage.getItem('pulse.betaAccess') === 'true';
  const channel = betaAccess ? 'beta' : 'stable';
  updateCheckMessage = `Checking the ${channel} channel…`;
  renderUpdateCheckStatus();
  try {
    const { check } = await import('@tauri-apps/plugin-updater');
    const update = await check({ headers: { 'X-Pulse-Channel': betaAccess ? 'beta' : 'stable' } });
    if (!update) { updateCheckMessage = `Umbra is up to date on the ${channel} channel.`; return; }
    availableUpdate = { version: update.version, body: update.body, install: () => update.downloadAndInstall() };
    updateCheckMessage = `Umbra ${update.version} is available. Choose Install update in the banner.`;
    renderUpdateBanner();
  } catch (error) {
    console.warn('Umbra automatic update check failed:', error);
    updateCheckMessage = `Could not check for updates: ${error instanceof Error ? error.message : 'try again later.'}`;
  } finally {
    updateChecking = false;
    renderUpdateCheckStatus();
  }
}

function renderUpdateCheckStatus() {
  document.querySelectorAll<HTMLElement>('#update-check-status').forEach(element => { element.textContent = updateCheckMessage; });
  document.querySelectorAll<HTMLButtonElement>('#check-updates').forEach(button => { button.disabled = updateChecking; button.textContent = updateChecking ? 'Checking…' : 'Check for updates'; });
}

function renderUpdateBanner() {
  let banner = document.querySelector<HTMLElement>('#pulse-update-banner');
  if (!availableUpdate) { banner?.remove(); return; }
  if (!banner) {
    banner = document.createElement('section');
    banner.id = 'pulse-update-banner';
    banner.className = 'update-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    document.body.append(banner);
  }
  banner.replaceChildren();
  const copy = document.createElement('div');
  copy.className = 'update-banner-copy';
  const title = document.createElement('strong');
  title.textContent = `Umbra ${availableUpdate.version} is ready`;
  const detail = document.createElement('span');
  detail.textContent = updateInstalling ? 'Downloading and installing… Umbra will restart when it’s done.' : updateError || (availableUpdate.body?.trim() || 'Install now when you’re ready.');
  copy.append(title, detail);
  const actions = document.createElement('div');
  actions.className = 'update-banner-actions';
  const later = document.createElement('button');
  later.className = 'update-later';
  later.textContent = 'Later';
  later.disabled = updateInstalling;
  later.addEventListener('click', () => { availableUpdate = undefined; updateError = ''; renderUpdateBanner(); });
  const install = document.createElement('button');
  install.className = 'update-install';
  install.textContent = updateInstalling ? 'Installing…' : updateError ? 'Try again' : 'Install update';
  install.disabled = updateInstalling;
  install.addEventListener('click', async () => {
    if (!availableUpdate || updateInstalling) return;
    updateInstalling = true; updateError = ''; renderUpdateBanner();
    try {
      await availableUpdate.install();
      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    } catch (error) {
      updateError = error instanceof Error ? `Update failed: ${error.message}` : 'Update failed. Try again later.';
    } finally {
      updateInstalling = false;
      renderUpdateBanner();
    }
  });
  actions.append(later, install);
  banner.append(copy, actions);
}

void start();
