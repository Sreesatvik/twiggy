export function deliveryLabel({ addressText, city }: { addressText: string; city: string }) {
  const last = addressText.split(',').at(-1)?.trim().toLowerCase();
  return last === city.trim().toLowerCase() ? addressText : addressText + ', ' + city;
}

export const shortTime = (date: string) =>
  new Date(date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
