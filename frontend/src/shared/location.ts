import { cities, cityCoordinates } from './options';
import { useEffect, useState } from 'react';
export type Point = { latitude: number; longitude: number };
export function distance(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const x =
    Math.sin(((a.latitude - b.latitude) * rad) / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(((a.longitude - b.longitude) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, x)));
}

export type Fix = Point & { city: string };
let pending: Promise<Fix> | undefined;
export function locateDevice(): Promise<Fix> {
  if (pending) return pending;
  pending = new Promise<Fix>((resolve, reject) => {
    const unavailable = () =>
      reject(
        new Error('Location unavailable. You can choose a city manually.'),
      );
    if (!navigator.geolocation) return unavailable();
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const city = [...cities].sort(
          (a, b) =>
            distance(coords, cityCoordinates[a]) -
            distance(coords, cityCoordinates[b]),
        )[0];
        if (distance(coords, cityCoordinates[city]) > 60) {
          reject(
            new Error('Outside the supported cities. Choose a city manually.'),
          );
          return;
        }
        resolve({
          city,
          latitude: coords.latitude,
          longitude: coords.longitude,
        });
      },
      unavailable,
      { maximumAge: 60000, timeout: 8000 },
    );
  }).finally(() => {
    pending = undefined;
  });
  return pending;
}

export function useDeviceLocation(enabled: boolean) {
  const [fix, setFix] = useState<Fix>();
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!enabled) {
      setFix(undefined);
      setMessage('');
      return;
    }
    let active = true;
    setMessage('Finding nearby restaurants…');
    locateDevice()
      .then((value) => {
        if (active) {
          setFix(value);
          setMessage('');
        }
      })
      .catch((error) => {
        if (active) setMessage(error.message);
      });
    return () => {
      active = false;
    };
  }, [enabled]);
  return { fix, message };
}
