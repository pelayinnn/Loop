// Startorte für „Zufall“: über die ganze Welt verteilt, alle mit befahrbaren Straßen.
// [Name, Länge, Breite]
export const RANDOM_PLACES = [
  ['Bergen, Norwegen', 5.3221, 60.3913], ['Lofoten, Norwegen', 13.6129, 68.2341],
  ['Rovaniemi, Finnland', 25.7294, 66.5039], ['Gotland, Schweden', 18.2948, 57.6348],
  ['Ærø, Dänemark', 10.4219, 54.8784], ['Reykjavík, Island', -21.8174, 64.1265],
  ['Connemara, Irland', -9.7406, 53.4410], ['Isle of Skye, Schottland', -6.1987, 57.4126],
  ['Peak District, England', -1.7768, 53.3478], ['Brügge, Belgien', 3.2247, 51.2093],
  ['Giethoorn, Niederlande', 6.0786, 52.7395], ['Schwarzwald, Deutschland', 8.0700, 47.9990],
  ['Mosel, Deutschland', 7.0716, 49.9233], ['Rügen, Deutschland', 13.4360, 54.4166],
  ['Salzkammergut, Österreich', 13.6439, 47.5622], ['Grindelwald, Schweiz', 8.0414, 46.6242],
  ['Dolomiten, Italien', 11.8486, 46.5369], ['Toskana, Italien', 11.3305, 43.3188],
  ['Sizilien, Italien', 14.9934, 37.7510], ['Provence, Frankreich', 5.2680, 43.9493],
  ['Pyrenäen, Frankreich', 0.1456, 42.8714], ['Bretagne, Frankreich', -3.9947, 48.2020],
  ['Mallorca, Spanien', 2.8137, 39.7739], ['Andalusien, Spanien', -5.3551, 36.7417],
  ['Girona, Spanien', 2.8214, 41.9794], ['Teneriffa, Spanien', -16.6386, 28.2916],
  ['Douro, Portugal', -7.7928, 41.1621], ['Madeira, Portugal', -16.9241, 32.6669],
  ['Kreta, Griechenland', 24.8093, 35.2401], ['Peloponnes, Griechenland', 22.3758, 37.5079],
  ['Dalmatien, Kroatien', 16.4402, 43.5081], ['Julische Alpen, Slowenien', 13.8381, 46.3683],
  ['Tatra, Slowakei', 20.2097, 49.1394], ['Kappadokien, Türkei', 34.8303, 38.6431],
  ['Transsilvanien, Rumänien', 24.9668, 45.5986], ['Masuren, Polen', 21.7700, 53.8000],
  ['Marrakesch, Marokko', -7.9811, 31.6295], ['Atlas, Marokko', -7.2650, 31.2240],
  ['Kapstadt, Südafrika', 18.4241, -33.9249], ['Stellenbosch, Südafrika', 18.8602, -33.9321],
  ['Kigali, Ruanda', 30.0619, -1.9441], ['Nairobi, Kenia', 36.8219, -1.2921],
  ['Kairo, Ägypten', 31.2357, 30.0444], ['Windhoek, Namibia', 17.0832, -22.5609],
  ['Kyoto, Japan', 135.7681, 35.0116], ['Hokkaido, Japan', 142.3650, 43.3436],
  ['Shimanami Kaido, Japan', 133.0050, 34.2950], ['Taroko, Taiwan', 121.6214, 24.1590],
  ['Jeju, Südkorea', 126.5312, 33.4996], ['Guilin, China', 110.2900, 25.2736],
  ['Chiang Mai, Thailand', 98.9853, 18.7883], ['Bali, Indonesien', 115.1889, -8.4095],
  ['Hội An, Vietnam', 108.3380, 15.8801], ['Kathmandu, Nepal', 85.3240, 27.7172],
  ['Ladakh, Indien', 77.5771, 34.1526], ['Kerala, Indien', 76.2711, 9.9312],
  ['Sri Lanka', 80.6337, 7.2906], ['Almaty, Kasachstan', 76.8512, 43.2220],
  ['Tiflis, Georgien', 44.7930, 41.7151], ['Dubai, VAE', 55.2708, 25.2048],
  ['Great Ocean Road, Australien', 143.6728, -38.6857], ['Adelaide Hills, Australien', 138.7520, -34.9850],
  ['Tasmanien, Australien', 147.3272, -42.8821], ['Queenstown, Neuseeland', 168.6626, -45.0312],
  ['Coromandel, Neuseeland', 175.4981, -36.7613], ['Hawaii, USA', -155.9969, 19.6400],
  ['Boulder, USA', -105.2705, 40.0150], ['Napa Valley, USA', -122.2869, 38.2975],
  ['Moab, USA', -109.5498, 38.5733], ['Vermont, USA', -72.5754, 44.2601],
  ['Blue Ridge, USA', -82.5515, 35.5951], ['Texas Hill Country, USA', -98.8720, 30.2752],
  ['Vancouver Island, Kanada', -123.3656, 48.4284], ['Québec, Kanada', -71.2080, 46.8139],
  ['Banff, Kanada', -115.5708, 51.1784], ['Oaxaca, Mexiko', -96.7266, 17.0732],
  ['Antigua, Guatemala', -90.7344, 14.5586], ['Costa Rica', -84.0907, 9.9281],
  ['Medellín, Kolumbien', -75.5812, 6.2442], ['Cusco, Peru', -71.9675, -13.5320],
  ['Mendoza, Argentinien', -68.8458, -32.8895], ['Bariloche, Argentinien', -71.3103, -41.1335],
  ['Atacama, Chile', -68.1993, -22.9087], ['Valparaíso, Chile', -71.6127, -33.0472],
  ['Serra Gaúcha, Brasilien', -51.5186, -29.1667], ['Montevideo, Uruguay', -56.1645, -34.9011],
];

/** Zufälliger Startort, leicht verschoben, damit es jedes Mal anders ist. */
export function randomPlace(rnd = Math.random) {
  const [name, lng, lat] = RANDOM_PLACES[Math.floor(rnd() * RANDOM_PLACES.length)];
  const r = 0.012 * Math.sqrt(rnd()); const a = rnd() * 2 * Math.PI; // bis ca. 1,3 km
  return { name, p: [lng + (r * Math.cos(a)) / Math.cos((lat * Math.PI) / 180), lat + r * Math.sin(a)] };
}
