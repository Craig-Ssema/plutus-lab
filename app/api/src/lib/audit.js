// Security audit events. Each one is written to the database and also sent to the
// monitoring host (see siem.js), so attacks only the app can see still reach the correlator.

import { query } from './db.js';
import { ship } from './siem.js';

export const AUDIT = {
  LOGIN_FAILED:        'auth.login_failed',
  // Rule 5 - behavioural, not signature. See checkDormant in auth.js.
  DORMANT_REACTIVATED: 'auth.dormant_reactivated',
  CREDENTIAL_STUFFING: 'auth.credential_stuffing',
  SESSION_REVOKED:     'auth.session_revoked',
  TOKEN_REUSE:         'auth.refresh_reuse',
  AUTHZ_DENIED:        'authz.denied',
  ORDER_REJECTED:      'order.rejected',
  ORDER_STALE_QUOTE:   'order.stale_quote',
  ORDER_AFTER_CLOSE:   'order.after_close',
  ORDER_FLOOD:         'order.flood',
  WASH_TRADE:          'abuse.wash_trade',
  SOCK_PUPPET:         'abuse.sock_puppet',
  APIKEY_RATE_LIMITED: 'apikey.rate_limited',
  WALLET_TAMPER:       'wallet.tamper_attempt',
  RESPONDER_ACTION:    'responder.action',
  // Joining creates a wallet with real starting capital, so it is a money event and belongs in the
  // same trail as the orders placed against it.
  COMPETITION_JOIN:    'competition.join',
  // A player creating a competition is new: until 010 only admins did.
  COMPETITION_DUEL:    'competition.duel_created',
  // (stolen-but-valid credentials). Run 1 left NO trail at all:
  // a correct sign-in and a new API key were not recorded anywhere.
  LOGIN_OK:            'auth.login_ok',
  // Rule R9: a correct sign-in from an address this account has not used in
  // the last 30 days. See checkNewSource() in auth.js.
  NEW_SOURCE:          'auth.new_source',
  APIKEY_CREATED:      'apikey.created',
  // An admin set a new password after lock_account (scripts\reset-password.ps1).
  PASSWORD_RESET:      'auth.password_reset',
};

/**
 * Write an audit event. Never throws.
 *
 * Auditing must not be able to take down the request it is describing - an
 * attacker who can make the audit insert fail would otherwise have a way to
 * make the app refuse the very requests it should be recording. Failures go
 * to stderr, where the log shipper picks them up instead.
 */
export async function audit(kind, opts = {}) {
  const { severity = 'info', userId = null, sessionId = null,
          ip = null, subject = null, detail = {} } = opts;
  // Live feed to the sensor first (fire-and-forget, never throws), so an
  // event still reaches detection even if the DB insert below is what fails.
  ship(kind, severity, { user: userId, session: sessionId, ip, subject, ...detail });
  try {
    await query(
      `INSERT INTO app_audit_events
         (kind, severity, actor_user_id, actor_session, actor_ip, subject, detail)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [kind, severity, userId, sessionId, ip, subject, JSON.stringify(detail)]
    );
  } catch (err) {
    console.error('[audit] FAILED to record %s: %s', kind, err.message);
  }
}
