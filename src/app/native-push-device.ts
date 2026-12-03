/** The Worker advertises account registration in settings/push once this endpoint is deployed. */
export async function persistAndroidPushDevice(base: string, idToken: string, deviceId: string, token?: string, previousToken?: string) {
  const action = token ? (previousToken ? 'refresh' : 'register') : 'remove';
  const response = await fetch(base + '/v1/account/push-device', {
    method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { authorization: 'Bearer ' + idToken, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({ deviceId, action, token, previousToken }),
  });
  // A permission change or logout on the same installation can win a token-refresh race.
  if (response.status === 409 && action === 'refresh') return;
  if (!response.ok) throw new Error('עדכון ההתראות לא נשמר. אפשר לנסות שוב.');
}
