import { useEffect, useState } from 'react';

export function expired(expiresAt: string) {
  return !(Date.parse(expiresAt) > Date.now());
}
export function useExpired(expiresAt?: string) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!expiresAt || expired(expiresAt)) return;
    const timer = window.setTimeout(() => tick(n => n + 1), Date.parse(expiresAt) - Date.now() + 20);
    return () => window.clearTimeout(timer);
  }, [expiresAt]);
  return !!expiresAt && expired(expiresAt);
}
