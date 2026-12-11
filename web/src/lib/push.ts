import { api } from './api'

/* THE PHONE'S TOKEN, HANDED TO THE SERVER ONCE PER PERSON.

   Only inside the installed app: the bridge is absent in every browser and in
   the installable web app, so this is a no-op everywhere else and there is no
   branch to keep in step. The app owns the token; the site's only job is to
   tell the server which account is signed in on this phone, so the pump knows
   whose alerts to send here.

   Sent once per (user, token) and remembered, because the session is read on
   every launch and a PUT on every launch is noise. A new token or a new
   person both change the key and go up again. */
const KEY = 'erp.push.registered'

export function registerPushToken(userID?: string, tries = 0) {
  if (!userID) return
  let token: string | null = null
  try {
    token = window.ErpShell?.pushToken?.() ?? null
  } catch {
    return
  }
  /* Firebase can hand the app its token a few seconds after the page has
     signed in; ask again for a minute rather than wait for the next launch. */
  if (!token) {
    if (tries < 12 && window.ErpShell?.pushToken) setTimeout(() => registerPushToken(userID, tries + 1), 5000)
    return
  }
  /* Once a day, not once ever: a token the server dropped (a dead send, a
     restore) came back only with a new token, so that phone heard nothing
     again (Yajur, 2026-12-10). */
  const mark = `${userID}:${token}:${new Date().toISOString().slice(0, 10)}`
  try {
    if (localStorage.getItem(KEY) === mark) return
  } catch {
    /* fall through and register anyway */
  }
  api
    .put('/api/v1/me/push-token', { token, platform: window.ErpShell?.platform === 'ios' ? 'ios' : 'android' })
    .then(() => {
      try {
        localStorage.setItem(KEY, mark)
      } catch {
        /* remembered next time */
      }
    })
    .catch(() => {
      /* the next launch tries again */
    })
}
