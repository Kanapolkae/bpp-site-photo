// Microsoft sign-in (MSAL). Uses redirect sign-in because it works inside an installed iPhone app.
import { APP_CONFIG } from './config.js';

export const SCOPES = ['User.Read', 'Files.ReadWrite.All'];
let pca = null;
let account = null;

export async function initAuth() {
  const msal = window.msal;
  const redirectUri = location.origin + location.pathname.replace(/index\.html$/, '');
  pca = new msal.PublicClientApplication({
    auth: { clientId: APP_CONFIG.clientId, authority: APP_CONFIG.authority, redirectUri, navigateToLoginRequestUrl: false },
    cache: { cacheLocation: 'localStorage' },
  });
  await pca.initialize();
  const res = await pca.handleRedirectPromise();
  if (res && res.account) account = res.account;
  if (!account) account = pca.getAllAccounts()[0] || null;
  if (account) pca.setActiveAccount(account);
  return account;
}

export const getAccount = () => account;

export function signIn() {
  return pca.loginRedirect({ scopes: SCOPES, prompt: 'select_account' });
}

export function signOut() {
  return pca.logoutRedirect({ account, postLogoutRedirectUri: location.origin + location.pathname });
}

export async function getToken() {
  if (!account) throw new Error('Not signed in');
  try {
    const r = await pca.acquireTokenSilent({ scopes: SCOPES, account });
    return r.accessToken;
  } catch (e) {
    if (e instanceof window.msal.InteractionRequiredAuthError) {
      await pca.acquireTokenRedirect({ scopes: SCOPES, account });
      return new Promise(() => {}); // page is leaving
    }
    throw e;
  }
}
