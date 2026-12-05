// Photos for the board: each airport's city, and each aircraft type.
// All from Unsplash under the Unsplash License (https://unsplash.com/license), bundled in ./photos so the
// demo works offline. `id` is the Unsplash photo, `page` its own page, linked from the credit.
// Each city has a large file (1400 px wide, for the big panels) and a small one (240 px, for
// thumbnails); each aircraft type has only a small one.
// Decoration only: none of them shows a DeferGraph aircraft or anything the checks rely on.

/** ICAO code → city photo. */
export const CITY = {
  KSFO: { id: "photo-1501594907352-04cda38ebc29", alt: "Golden Gate Bridge, San Francisco", page: "golden-gate-bridge-during-daytime-gZXx8lKAb7Y" },
  PHNL: { id: "photo-1507876466758-bc54f384809c", alt: "Waikiki and Diamond Head, Honolulu", page: "aerial-photography-of-building-near-sea-VxFQCqaI7pk" },
  EGLL: { id: "photo-1513635269975-59663e0ac1ad", alt: "Tower Bridge and the Thames, London", page: "aerial-photography-of-london-skyline-during-daytime-Oja2ty_9ZLM" },
  LEMD: { id: "photo-1539037116277-4db20889f2d4", alt: "The Metropolis building on Gran Vía, Madrid", page: "metropolis-building-and-gran-via-madrid-WBGjg0DsO_g" },
  EDDF: { id: "photo-1626447637943-4c9d412fa8cf", alt: "Frankfurt skyline", page: "city-skyline-under-white-clouds-during-daytime-1xMO86Kejmg" },
  LIRF: { id: "photo-1663143050642-69240b347b2b", alt: "The Colosseum at golden hour, Rome", page: "colosseum-in-rome-at-golden-hour-7Y015gklIDg" },
  KLAX: { id: "photo-1767681774612-a3062667f6ac", alt: "Palm trees and the Los Angeles skyline at sunset", page: "palm-trees-with-los-angeles-skyline-at-sunset-_TDdZOgzEoU" },
  KDEN: { id: "photo-1709689702529-6fa1f343e108", alt: "Sunset over Denver", page: "the-sun-is-setting-over-a-large-city-OVE2SA0TVJE" },
  KORD: { id: "photo-1477959858617-67f85cf4f1df", alt: "Chicago skyline", page: "white-and-brown-city-buildings-during-daytime-Nyvq2juw4_o" },
};

/** Aircraft type → photo of an airliner in flight (small only). */
export const PLANE = {
  B737NG: { id: "photo-1569629743817-70d8db6c323b", alt: "An airliner in flight", page: "white-airplane-on-mid-air-8KLLgqHMAv4" },
  A320CEO: { id: "photo-1588481045844-a3db197fe8c8", alt: "An airliner against a sunset sky", page: "airplane-flying-in-the-sky-during-sunset-nY22J0-vA04" },
};

for (const [key, p] of [...Object.entries(CITY), ...Object.entries(PLANE)]) p.file = key.toLowerCase();

/** The bundled file for a photo: "lg" for big panels, "sm" for thumbnails. */
export const photoUrl = (p, size) => `/photos/${p.file}-${size}.webp`;
export const photoPage = (p) => `https://unsplash.com/photos/${p.page}`;
