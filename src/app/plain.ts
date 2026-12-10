/**
 * Plain-English names for the story view, so someone who has never been near
 * an aircraft can follow the reasoning. The technical name stays available as
 * the second line; this is the one people read first.
 */

/** System code (without the aircraft-type prefix) -> what a passenger would call it. */
const SYSTEMS: Record<string, string> = {
  APU: "backup power unit",
  "APU-GEN": "backup power unit's generator",
  "APU-BLEED": "backup power unit's air supply",
  "IDG-1": "engine 1 generator",
  "IDG-2": "engine 2 generator",
  "GEN-1": "engine 1 generator",
  "GEN-2": "engine 2 generator",
  "AC-POWER": "the aircraft's main electrical power",
  "ENG1-BLEED": "engine 1 air supply",
  "ENG2-BLEED": "engine 2 air supply",
  "ISOL-VALVE": "air supply cross-over valve",
  XBLEED: "air supply cross-over valve",
  "XFEED-L-TO-R": "left-to-right air cross-feed",
  "XFEED-R-TO-L": "right-to-left air cross-feed",
  "XFEED-1-TO-2": "side 1 to side 2 air cross-feed",
  "XFEED-2-TO-1": "side 2 to side 1 air cross-feed",
  "DUCT-L": "left air duct",
  "DUCT-R": "right air duct",
  "DUCT-1": "side 1 air duct",
  "DUCT-2": "side 2 air duct",
  "PACK-L": "left cabin air-conditioning unit",
  "PACK-R": "right cabin air-conditioning unit",
  "PACK-1": "cabin air-conditioning unit 1",
  "PACK-2": "cabin air-conditioning unit 2",
  PRESSURIZATION: "cabin pressurization",
  "HYD-A": "hydraulic system A",
  "HYD-B": "hydraulic system B",
  "HYD-A-EDP": "hydraulic system A engine pump",
  "HYD-B-EDP": "hydraulic system B engine pump",
  "HYD-A-EMDP": "hydraulic system A electric pump",
  "HYD-B-EMDP": "hydraulic system B electric pump",
  "HYD-G": "green hydraulic system",
  "HYD-Y": "yellow hydraulic system",
  "HYD-G-EDP": "green hydraulic engine pump",
  "HYD-Y-EDP": "yellow hydraulic engine pump",
  "HYD-Y-ELEC": "yellow hydraulic electric pump",
  "HYD-B-ELEC": "blue hydraulic electric pump",
  PTU: "hydraulic power transfer unit",
  "PTU-G-FROM-Y": "green hydraulics backed up from yellow",
  "AP-A": "autopilot A",
  "AP-B": "autopilot B",
  "AP-1": "autopilot 1",
  "AP-2": "autopilot 2",
  "AP-ANY": "at least one autopilot",
  "TR-1": "engine 1 thrust reverser",
  "TR-2": "engine 2 thrust reverser",
  "REV-1": "engine 1 thrust reverser",
  "REV-2": "engine 2 thrust reverser",
  ANTISKID: "anti-skid brakes",
  "WING-AI": "wing de-icing",
  "WING-AI-L": "left wing de-icing valve",
  "WING-AI-R": "right wing de-icing valve",
  "ENG1-AI": "engine 1 de-icing",
  "ENG2-AI": "engine 2 de-icing",
  "FUEL-CTR-L": "left center-tank fuel pump",
  "FUEL-CTR-R": "right center-tank fuel pump",
  "FUEL-L1": "left wing fuel pump 1",
  "FUEL-L2": "left wing fuel pump 2",
  "FUEL-R1": "right wing fuel pump 1",
  "FUEL-R2": "right wing fuel pump 2",
  "ADIRU-L": "left air-data computer",
  "ADIRU-R": "right air-data computer",
  "ADIRU-1": "air-data computer 1",
  "ADIRU-2": "air-data computer 2",
  "ADIRU-3": "air-data computer 3",
  "XPDR-1": "transponder 1",
  "XPDR-2": "transponder 2",
  "XPDR-ANY": "at least one transponder",
  WXR: "weather radar",
  TCAS: "collision-avoidance system",
};

export function plainSystem(systemId: string, fallback: string): string {
  const code = systemId.replace(/^[A-Z0-9]+\//, "");
  return SYSTEMS[code] ?? fallback.replace(/ \(function\)$/, "").replace(/^./, (c) => c.toLowerCase());
}

/** What a flight needs, in words. */
export const CAPABILITY_PLAIN: Record<string, string> = {
  ETOPS: "long flights far from any airport (ETOPS)",
  ETOPS_BEYOND_120: "flights more than 2 hours from an airport",
  RVSM: "cruising in busy high-altitude airspace (RVSM)",
  CAT_IIIA: "automatic landing in fog (CAT IIIA)",
  KNOWN_ICING: "flying through icing conditions",
};

export function plainCapability(id: string): string {
  return CAPABILITY_PLAIN[id] ?? id;
}

/** Airport codes in the demo fleet -> city names. */
export const AIRPORTS: Record<string, string> = {
  KSFO: "San Francisco",
  PHNL: "Honolulu",
  KLAX: "Los Angeles",
  KSEA: "Seattle",
  KDEN: "Denver",
  KORD: "Chicago",
  LFPG: "Paris",
  EGLL: "London",
  LEMD: "Madrid",
  EDDF: "Frankfurt",
  LIRF: "Rome",
  KLAS: "Las Vegas",
  KPHX: "Phoenix",
  KPDX: "Portland",
  PHOG: "Maui",
  EHAM: "Amsterdam",
  LSZH: "Zurich",
};
