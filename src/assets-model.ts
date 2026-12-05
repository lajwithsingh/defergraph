/**
 * Contract for data/assets.json: the evidence files (audio, images, video,
 * documents) that the graph connects to aircraft, flights, tech-log entries,
 * deferrals and systems.
 */
import { z } from "zod";

export const AssetKind = z.enum(["audio", "image", "video", "document", "page"]);
export type AssetKind = z.infer<typeof AssetKind>;

/** Labels an asset may link to. System ids are local codes resolved by the asset's aircraft type. */
export const AssetTargetLabel = z.enum(["Aircraft", "Flight", "TechLogEntry", "Deferral", "System"]);

export const AssetRel = z.enum(["ATTACHED_TO", "SHOWS", "EVIDENCES", "RECORDED_ON", "MENTIONS"]);

export const AssetLink = z.strictObject({
  rel: AssetRel,
  label: AssetTargetLabel,
  id: z.string().min(1),
  props: z.record(z.string(), z.string()).optional(),
});

const Generate = z.union([
  z.strictObject({ voice: z.string(), rate: z.number().int().min(-10).max(10).optional() }),
  z.strictObject({
    template: z.enum(["annunciator", "placard", "ecam"]),
    lines: z.array(z.string()).min(1),
    color: z.string().optional(),
    caption: z.string().optional(),
    seconds: z.number().int().positive().optional(),
  }),
  z.strictObject({ format: z.enum(["pdf", "docx", "md"]) }),
]);

export const AssetInput = z.strictObject({
  id: z.string().regex(/^AST-\d{4,}$/),
  kind: AssetKind,
  /** Path relative to the assets/ folder. */
  file: z.string().regex(/^[a-z0-9][a-z0-9/._-]*\.(wav|png|jpg|webp|mp4|pdf|docx|md)$/i),
  aircraftId: z.string().nullable(),
  title: z.string().min(1),
  createdAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
  generate: Generate,
  /** Searchable text: transcript, caption or document body. */
  text: z.string().min(1),
  links: z.array(AssetLink).min(1),
});
export type AssetInput = z.infer<typeof AssetInput>;

export const AssetsFile = z.strictObject({
  $comment: z.string().optional(),
  assets: z.array(AssetInput),
});
export type AssetsFile = z.infer<typeof AssetsFile>;

export const MIME: Record<string, string> = {
  wav: "audio/wav",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  mp4: "video/mp4",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  md: "text/markdown",
};
