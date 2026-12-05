/**
 * Generate every evidence file listed in data/assets.json.
 *
 *   npm run assets
 *
 * Audio uses Windows text-to-speech (System.Speech), images are drawn with
 * @napi-rs/canvas, video is assembled from drawn frames with ffmpeg, and
 * documents are written with pdf-lib, docx, or as markdown. Every file is
 * marked as synthetic demo material. The generated files are committed, so
 * running this is only needed after editing the manifest.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { AssetsFile, type AssetInput } from "../src/assets-model.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ASSET_DIR = join(ROOT, "assets");
const MARK = "SYNTHETIC DEMO - DeferGraph - not a real record";
const FIXED_DATE = new Date("2026-11-28T00:00:00Z");

const manifest = AssetsFile.parse(JSON.parse(await import("node:fs").then((fs) => fs.readFileSync(join(ROOT, "data", "assets.json"), "utf8"))));
const only = process.argv[2];

// ---------- drawing ----------

const AMBER = "#F2A623";

function wrap(ctx: SKRSContext2D, text: string, width: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width > width && line) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function footer(ctx: SKRSContext2D, w: number, h: number, caption?: string) {
  ctx.fillStyle = "rgba(255,255,255,0.75)";
  ctx.font = "16px sans-serif";
  ctx.textAlign = "left";
  if (caption) ctx.fillText(caption, 24, h - 44);
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.font = "13px sans-serif";
  ctx.fillText(MARK, 24, h - 20);
  ctx.textAlign = "right";
  ctx.fillText(`${w}x${h}`, w - 24, h - 20);
}

/** A lit annunciator light on a dark panel. */
function drawAnnunciator(ctx: SKRSContext2D, w: number, h: number, lines: string[], lit: boolean, caption?: string) {
  ctx.fillStyle = "#2b2f33";
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 18; i++) {
    ctx.fillStyle = "#3a3f44";
    ctx.beginPath();
    ctx.arc(60 + (i % 9) * 85, i < 9 ? 50 : h - 110, 9, 0, Math.PI * 2);
    ctx.fill();
  }
  const bw = 300;
  const bh = 170;
  const x = (w - bw) / 2;
  const y = (h - bh) / 2 - 20;
  ctx.fillStyle = "#15181a";
  ctx.fillRect(x - 14, y - 14, bw + 28, bh + 28);
  ctx.fillStyle = lit ? AMBER : "#4a3a1c";
  ctx.fillRect(x, y, bw, bh);
  ctx.fillStyle = lit ? "#1d1302" : "#2a2112";
  ctx.font = "bold 54px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((l, i) => ctx.fillText(l, w / 2, y + bh / 2 + (i - (lines.length - 1) / 2) * 62));
  ctx.textBaseline = "alphabetic";
  footer(ctx, w, h, caption);
}

/** A cockpit display page with caution text. */
function drawEcam(ctx: SKRSContext2D, w: number, h: number, lines: string[], lit: boolean, caption?: string) {
  ctx.fillStyle = "#050607";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#1f2a33";
  ctx.lineWidth = 2;
  ctx.strokeRect(30, 30, w - 60, h - 120);
  ctx.strokeStyle = "#2f3d48";
  ctx.beginPath();
  ctx.moveTo(30, h / 2 - 10);
  ctx.lineTo(w - 30, h / 2 - 10);
  ctx.stroke();
  ctx.font = "26px monospace";
  ctx.textAlign = "left";
  ctx.fillStyle = "#3fd16c";
  ctx.fillText("N1  32.4   32.1     EGT  412  408", 60, 90);
  ctx.fillText("FF   340    338     FOB  6200 KG", 60, 130);
  if (lit) {
    lines.forEach((l, i) => {
      ctx.fillStyle = i === 0 ? AMBER : "#38c4e8";
      ctx.font = i === 0 ? "bold 30px monospace" : "26px monospace";
      ctx.fillText(l, 60, h / 2 + 40 + i * 44);
    });
  }
  footer(ctx, w, h, caption);
}

/** An INOP placard as fitted next to a switch. */
function drawPlacard(ctx: SKRSContext2D, w: number, h: number, lines: string[]) {
  ctx.fillStyle = "#6d7378";
  ctx.fillRect(0, 0, w, h);
  const pw = 440;
  const ph = 300;
  const x = (w - pw) / 2;
  const y = (h - ph) / 2 - 20;
  ctx.fillStyle = "#fbfbf7";
  ctx.fillRect(x, y, pw, ph);
  ctx.strokeStyle = "#c62828";
  ctx.lineWidth = 10;
  ctx.strokeRect(x + 10, y + 10, pw - 20, ph - 20);
  ctx.textAlign = "center";
  ctx.fillStyle = "#c62828";
  ctx.font = "bold 84px sans-serif";
  ctx.fillText(lines[0] ?? "INOP", w / 2, y + 110);
  ctx.fillStyle = "#1b1b1b";
  ctx.font = "bold 34px sans-serif";
  ctx.fillText(lines[1] ?? "", w / 2, y + 170);
  ctx.font = "26px sans-serif";
  (lines.slice(2) ?? []).forEach((l, i) => ctx.fillText(l, w / 2, y + 215 + i * 34));
  footer(ctx, w, h);
}

function drawImage(a: AssetInput, lit = true): Buffer {
  const g = a.generate as { template: string; lines: string[]; caption?: string };
  const w = 960;
  const h = 640;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  if (g.template === "annunciator") drawAnnunciator(ctx, w, h, g.lines, lit, g.caption);
  else if (g.template === "ecam") drawEcam(ctx, w, h, g.lines, lit, g.caption);
  else if (g.template === "placard") drawPlacard(ctx, w, h, g.lines);
  else throw new Error(`${a.id}: unknown image template ${g.template}`);
  return canvas.toBuffer("image/png");
}

// ---------- audio ----------

function speak(a: AssetInput, out: string) {
  const g = a.generate as { voice: string; rate?: number };
  const tmp = mkdtempSync(join(tmpdir(), "dg-tts-"));
  try {
    const textFile = join(tmp, "say.txt");
    writeFileSync(textFile, a.text, "utf8");
    const script = [
      "Add-Type -AssemblyName System.Speech",
      "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      `$v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Name -like '*${g.voice.replace(/'/g, "")}*' } | Select-Object -First 1`,
      "if ($v) { $s.SelectVoice($v.VoiceInfo.Name) }",
      `$s.Rate = ${Number(g.rate ?? 0)}`,
      `$s.SetOutputToWaveFile('${out.replace(/'/g, "''")}')`,
      `$s.Speak([System.IO.File]::ReadAllText('${textFile.replace(/'/g, "''")}'))`,
      "$s.Dispose()",
    ].join("; ");
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: "pipe" });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- video ----------

function ffmpegPath(): string {
  return process.env.FFMPEG ?? "ffmpeg";
}

function makeVideo(a: AssetInput, out: string) {
  const g = a.generate as { seconds?: number };
  const seconds = g.seconds ?? 6;
  const tmp = mkdtempSync(join(tmpdir(), "dg-vid-"));
  try {
    // 2 frames per second: dark for the first second, then the caution flashing.
    const frames = seconds * 2;
    for (let i = 0; i < frames; i++) {
      const lit = i >= 2 && i % 2 === 0;
      writeFileSync(join(tmp, `f${String(i).padStart(3, "0")}.png`), drawImage(a, lit));
    }
    execFileSync(
      ffmpegPath(),
      ["-y", "-loglevel", "error", "-framerate", "2", "-i", join(tmp, "f%03d.png"), "-vf", "fps=24,format=yuv420p", "-c:v", "libx264", "-movflags", "+faststart", out],
      { stdio: "pipe" },
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- documents ----------

async function makePdf(a: AssetInput, out: string) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(a.title);
  pdf.setAuthor("DeferGraph demo generator");
  pdf.setSubject(MARK);
  pdf.setCreationDate(FIXED_DATE);
  pdf.setModificationDate(FIXED_DATE);
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  page.drawText("DG AIRLINES (FICTIONAL)  -  MAINTENANCE", { x: 50, y: 740, size: 10, font: bold, color: rgb(0.35, 0.35, 0.35) });
  page.drawText(a.title, { x: 50, y: 712, size: 16, font: bold });
  let y = 680;
  const words = a.text.split(" ");
  let line = "";
  const flush = () => {
    page.drawText(line, { x: 50, y, size: 11, font });
    y -= 16;
    line = "";
  };
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, 11) > 512) flush();
    line = line ? `${line} ${w}` : w;
  }
  if (line) flush();
  page.drawText(MARK, { x: 50, y: 40, size: 9, font, color: rgb(0.55, 0.1, 0.1) });
  writeFileSync(out, await pdf.save());
}

async function makeDocx(a: AssetInput, out: string) {
  const doc = new Document({
    creator: "DeferGraph demo generator",
    title: a.title,
    description: MARK,
    sections: [
      {
        children: [
          new Paragraph({ text: "DG Airlines (fictional) - Maintenance", heading: HeadingLevel.HEADING_3 }),
          new Paragraph({ text: a.title, heading: HeadingLevel.HEADING_1 }),
          ...a.text.split(/(?<=\.)\s+(?=[A-Z])/).map((s) => new Paragraph({ children: [new TextRun(s)] })),
          new Paragraph({ children: [new TextRun({ text: MARK, italics: true, color: "8B1A1A" })] }),
        ],
      },
    ],
  });
  writeFileSync(out, await Packer.toBuffer(doc));
}

function makeMarkdown(a: AssetInput, out: string) {
  const body = a.text.split(/(?<=\.)\s+(?=[A-Z])/).map((s) => `- ${s}`).join("\n");
  writeFileSync(out, `# ${a.title}\n\n_${MARK}_\n\nCreated: ${a.createdAt}\n\n${body}\n`, "utf8");
}

// ---------- main ----------

for (const a of manifest.assets) {
  if (only && a.id !== only) continue;
  const out = join(ASSET_DIR, a.file);
  mkdirSync(dirname(out), { recursive: true });
  if (a.kind === "audio") speak(a, out);
  else if (a.kind === "image") writeFileSync(out, drawImage(a));
  else if (a.kind === "video") makeVideo(a, out);
  else if (a.kind === "document") {
    const fmt = (a.generate as { format: string }).format;
    if (fmt === "pdf") await makePdf(a, out);
    else if (fmt === "docx") await makeDocx(a, out);
    else if (fmt === "md") makeMarkdown(a, out);
    else throw new Error(`${a.id}: unknown document format ${fmt}`);
  }
  console.log(`${a.id}  ${a.kind.padEnd(8)} ${a.file}`);
}
