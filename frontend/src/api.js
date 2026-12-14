const base = (import.meta.env.VITE_API_ORIGIN ?? '').replace(/\/$/, '');

export async function request(path, { token, method = 'GET', body } = {}) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(75_000),
  });

  if (response.status === 204) return null;
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    throw new Error(result?.error ?? `The API returned HTTP ${response.status}. Check the backend terminal.`);
  }
  return result;
}
