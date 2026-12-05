/**
 * Input data contracts for DeferGraph.
 *
 * The JSON files under data/ are parsed with these schemas before anything
 * touches the database. Parsing is strict: unknown keys are rejected so a typo
 * in a data file fails loudly instead of silently dropping a rule.
 */
import { z } from "zod";

const LocalId = z
  .string()
  .regex(/^[A-Z0-9][A-Z0-9-]*$/, "ids are upper-case letters, digits and hyphens");
const AtaChapterId = z.string().regex(/^\d{2}$/, "ATA chapter is two digits");
const AtaItem = z
  .string()
  .regex(/^\d{2}(-\d{2}){1,3}$/, "MEL item number looks like 49-01, 21-52-01 or 21-01-01-01");
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date is YYYY-MM-DD");

export const CapabilityId = z.enum(["ETOPS", "ETOPS_BEYOND_120", "RVSM", "CAT_IIIA", "KNOWN_ICING"]);
export type CapabilityId = z.infer<typeof CapabilityId>;

export const RepairCategoryId = z.enum(["A", "B", "C", "D"]);
export type RepairCategoryId = z.infer<typeof RepairCategoryId>;

/** unverified: not checked; verified: matches an MMEL relief row; mismatch: checked and differs; extracted: generated from the MMEL. */
export const Verification = z.enum(["unverified", "verified", "mismatch", "extracted"]);

// ---------- reference.json ----------

export const ReferenceData = z
  .object({
    $comment: z.string().optional(),
    repairCategories: z.array(
      z.strictObject({ id: RepairCategoryId, intervalDays: z.number().int().min(0), description: z.string() }),
    ),
    capabilities: z.array(z.strictObject({ id: CapabilityId, name: z.string() })),
    ataChapters: z.array(z.strictObject({ id: AtaChapterId, title: z.string() })),
    sources: z.array(
      z.strictObject({
        id: LocalId,
        title: z.string(),
        publisher: z.string(),
        url: z.string().nullable(),
        revision: z.string().nullable(),
        note: z.string(),
      }),
    ),
  })
  .strict();
export type ReferenceData = z.infer<typeof ReferenceData>;

// ---------- data/types/*.json ----------

export const SystemInput = z.strictObject({
  id: LocalId,
  name: z.string().min(1),
  ata: AtaChapterId,
  /** "component" is a physical unit; "function" is a derived capability such as "duct pressure". */
  kind: z.enum(["component", "function"]).default("component"),
  /**
   * Whether losing this system grounds the aircraft unless a MEL item gives
   * relief. Defaults to true for components and false for functions, whose
   * consequences are carried by the systems that depend on them.
   */
  essential: z.boolean().optional(),
  keywords: z.string().default(""),
  /**
   * Dependency groups. The system fails when every member of ANY group is
   * inoperative: OR inside a group, AND across groups.
   */
  dependsOn: z.array(z.array(LocalId).min(1)).default([]),
  /** Operational capabilities that are lost when this system is inoperative. */
  requiredFor: z.array(CapabilityId).default([]),
});
export type SystemInput = z.infer<typeof SystemInput>;

export const ProcedureInput = z.strictObject({
  kind: z.enum(["M", "O"]),
  text: z.string().min(1),
});

export const MelItemInput = z
  .strictObject({
    ata: AtaItem,
    title: z.string().min(1),
    category: RepairCategoryId,
    /** Repair interval in days; required for category A, forbidden otherwise. */
    intervalDays: z.number().int().positive().optional(),
    installed: z.number().int().positive(),
    required: z.number().int().min(0),
    governs: z.array(LocalId).min(1),
    considersInop: z.array(LocalId).default([]),
    requiresOperative: z.array(LocalId).default([]),
    prohibits: z.array(CapabilityId).default([]),
    remarks: z.string().min(1),
    procedures: z.array(ProcedureInput).default([]),
    verification: Verification.default("unverified"),
    sourceLocator: z.string().optional(),
  })
  .refine((m) => m.required <= m.installed, { message: "required cannot exceed installed" })
  .refine((m) => m.governs.length === m.installed, {
    message: "governs must list exactly one system per installed unit",
  })
  .refine((m) => (m.category === "A") === (m.intervalDays !== undefined), {
    message: "intervalDays is required for category A and forbidden for B, C and D",
  });
export type MelItemInput = z.infer<typeof MelItemInput>;

export const AircraftTypeFile = z.strictObject({
  $comment: z.string().optional(),
  aircraftType: z.strictObject({
    id: LocalId,
    manufacturer: z.string(),
    family: z.string(),
    models: z.array(z.string()).min(1),
    sourceId: LocalId,
  }),
  systems: z.array(SystemInput).min(1),
  melItems: z.array(MelItemInput).min(1),
});
export type AircraftTypeFile = z.infer<typeof AircraftTypeFile>;

// ---------- fleet.json ----------

export const DeferralStatus = z.enum(["OPEN", "CLOSED"]);

export const DeferralInput = z.strictObject({
  id: z.string().regex(/^DEF-\d{4,}$/),
  aircraftId: z.string().min(1),
  melAta: AtaItem,
  unit: LocalId,
  discoveredOn: IsoDate,
  squawk: z.string().default(""),
  status: DeferralStatus,
});
export type DeferralInput = z.infer<typeof DeferralInput>;

export const FlightInput = z.strictObject({
  id: z.string().regex(/^[A-Z0-9]+-\d{8}$/, "flight id looks like DG101-20261130"),
  number: z.string().min(1),
  aircraftId: z.string().min(1),
  from: z.string().regex(/^[A-Z]{4}$/, "ICAO airport code"),
  to: z.string().regex(/^[A-Z]{4}$/, "ICAO airport code"),
  date: IsoDate,
  status: z.enum(["PLANNED", "COMPLETED"]),
  plannedCapabilities: z.array(CapabilityId).default([]),
});
export type FlightInput = z.infer<typeof FlightInput>;

export const TechLogInput = z.strictObject({
  id: z.string().regex(/^TL-\d{4,}$/),
  aircraftId: z.string().min(1),
  flightId: z.string().optional(),
  reportedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
  reportedBy: z.string().min(1),
  /** Local system codes the entry is about. */
  systems: z.array(LocalId).default([]),
  /** The deferral this write-up led to, if any. */
  resultedIn: z.string().optional(),
  text: z.string().min(1),
});
export type TechLogInput = z.infer<typeof TechLogInput>;

export const FleetFile = z.strictObject({
  $comment: z.string().optional(),
  aircraft: z.array(
    z.strictObject({
      id: z.string().min(1),
      typeId: LocalId,
      model: z.string(),
      certifiedFor: z.array(CapabilityId).default([]),
    }),
  ),
  flights: z.array(FlightInput).default([]),
  techLog: z.array(TechLogInput).default([]),
  deferrals: z.array(DeferralInput).default([]),
});
export type FleetFile = z.infer<typeof FleetFile>;
