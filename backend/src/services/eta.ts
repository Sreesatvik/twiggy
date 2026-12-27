const cityCenters: Record<string, { latitude: number; longitude: number }> = {
  Bengaluru: { latitude: 12.9716, longitude: 77.5946 },
  Mumbai: { latitude: 19.076, longitude: 72.8777 },
  Delhi: { latitude: 28.6139, longitude: 77.209 },
  Hyderabad: { latitude: 17.385, longitude: 78.4867 },
  Chennai: { latitude: 13.0827, longitude: 80.2707 },
  Pune: { latitude: 18.5204, longitude: 73.8567 },
};

export function cityCenter(city: string): { latitude: number; longitude: number } {
  return cityCenters[city] ?? cityCenters.Bengaluru;
}

function radians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function deliveryEstimate(
  restaurant: { latitude: number; longitude: number },
  profile: { city: string; latitude: number | null; longitude: number | null },
  prepMinutes: number,
  destination?: { latitude: number; longitude: number },
) {
  const fallback = cityCenter(profile.city);
  const userLat = destination?.latitude ?? profile.latitude ?? fallback.latitude;
  const userLng = destination?.longitude ?? profile.longitude ?? fallback.longitude;
  const dLat = radians(userLat - restaurant.latitude);
  const dLng = radians(userLng - restaurant.longitude);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(restaurant.latitude)) * Math.cos(radians(userLat)) * Math.sin(dLng / 2) ** 2;
  const distanceKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const estimatedRoadDistanceKm = distanceKm * 1.3;
  const travelMinutes = Math.ceil((estimatedRoadDistanceKm / 20) * 60);
  return {
    distanceKm: Math.round(distanceKm * 10) / 10,
    estimatedRoadDistanceKm: Math.round(estimatedRoadDistanceKm * 10) / 10,
    travelMinutes,
    prepMinutes,
    totalMinutes: prepMinutes + travelMinutes,
  };
}
