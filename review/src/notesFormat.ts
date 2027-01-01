import type { Background, Vec3 } from "./film-types.ts";

export type Stage = "draft" | "submitted" | "taken";

export type Note = {
  provisional?: boolean;
  id: number;
  t: number;
  frame: number;
  text: string;
  status: "open" | "done";
  stage?: Stage;
  takenBy?: string | null;
  takenAt?: number | null;
  takenFrom?: { caller: string; until: number }[]; // as on a draft: earlier takers whose sessions ended
  where: { u: number; v: number; y: number; place: number; world: Vec3 };
  looking: { yawDeg: number; pitchDeg: number; target: string | null };
  active: { walk: string | null; effects: string[]; graphics: string[]; speed: number };
  point: { u: number; v: number; y: number; world: Vec3; dist?: number } | null;
  background: Background | null; // set only by "Note it" on a background
  thumb: string | null;
  made: string;
  reply: string | null;
};

export type NewNote = Omit<Note, "id" | "made" | "status" | "reply" | "thumb" | "stage" | "takenBy" | "takenAt" | "takenFrom">;
export type NotePatch = Partial<Pick<Note, "text" | "status" | "reply">>;

export const formatNoteTime = (t: number): string => {
  const cs = Math.round(Math.max(0, t) * 100);
  const mins = Math.floor(cs / 6000);
  const rem = (cs % 6000) / 100;
  return `${mins}:${rem.toFixed(2).padStart(5, "0")}`;
};

const fmtNum = (n: number): string => String(Number(n.toFixed(4)) + 0);
const fmtVec3 = (v: Vec3): string => `[${v.map(fmtNum).join(", ")}]`;

const formatBackground = (bg: Background): string =>
  "color" in bg
    ? `{ color: ${fmtVec3(bg.color)} }`
    : `{ sky: { top: ${fmtVec3(bg.sky.top)}, low: ${fmtVec3(bg.sky.low)} } }`;

export const formatNotes = (
  notes: Note[],
  film: { durationS: number; frames: number } | null,
  opts?: { all?: boolean },
): string => {
  const showAll = Boolean(opts?.all);
  const openCount = notes.filter((x) => x.status === "open").length;
  const shown = showAll ? notes : notes.filter((x) => x.status === "open");
  const openLabel = `${openCount} open ${openCount === 1 ? "note" : "notes"}`;
  const header =
    film !== null
      ? `${openLabel} · film ${film.durationS.toFixed(2)} s, ${film.frames} frames · review/notes.json`
      : `${openLabel} · review/notes.json`;

  const lines: string[] = [header];
  for (const note of shown) {
    const pastEnd = film !== null && (note.t > film.durationS || note.frame >= film.frames);
    lines.push(
      `#${note.id}  ${formatNoteTime(note.t)}  frame ${note.frame}  ${note.status}${
        pastEnd ? "  (past the end of the film)" : ""
      }`,
    );
    for (const line of note.text.split(/\r?\n/)) {
      lines.push(`    > ${line}`);
    }
    if (note.reply !== null && note.reply !== "") {
      lines.push(`    reply: ${note.reply}`);
    }
    const yaw = Math.round(note.looking.yawDeg) || 0;
    const pitch = Math.round(note.looking.pitchDeg) || 0;
    const lookTarget = note.looking.target ? ` at ${note.looking.target}` : "";
    if (note.provisional) lines.push("    Provisional view · calibration needed when pinned");
    else lines.push(
      `    lens u ${note.where.u.toFixed(2)} v ${note.where.v.toFixed(2)} y ${note.where.y.toFixed(2)} · ` +
        `looking yaw ${yaw} pitch ${pitch}${lookTarget} · ${note.active.speed.toFixed(2)} m/s`,
    );
    const activeParts: string[] = [];
    if (!note.provisional && note.active.walk) activeParts.push(`walk: ${note.active.walk}`);
    if (note.active.effects.length > 0) activeParts.push(`effects: ${note.active.effects.join(", ")}`);
    if (note.active.graphics.length > 0) activeParts.push(`graphics: ${note.active.graphics.join(", ")}`);
    if (activeParts.length > 0) {
      lines.push(`    ${activeParts.join(" · ")}`);
    }
    if (!note.provisional && note.point !== null) {
      const distPart =
        typeof note.point.dist === "number" && Number.isFinite(note.point.dist)
          ? ` · ${note.point.dist.toFixed(1)} m from the lens`
          : "";
      lines.push(
        `    point: u ${note.point.u.toFixed(2)} v ${note.point.v.toFixed(2)} y ${note.point.y.toFixed(2)}${distPart}`,
      );
    }
    if (note.background !== null) {
      lines.push(`    background: ${formatBackground(note.background)}`);
    }
  }
  return lines.join("\n");
};
