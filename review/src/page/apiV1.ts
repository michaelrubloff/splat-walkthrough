import type { Still } from "../agentLink.mts";
import type { DraftPatch, NewDraft } from "../drafts.mts";
import type { EditOp, FilmFile } from "../filmEdit-types.ts";
import type { HistoryStep } from "../history.mts";
import type { Request, Stage } from "../requests.mts";

export class ApiV1Error extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiV1Error";
    this.status = status;
  }
}

const readV1Error = async (res: Response, fallback: string): Promise<string> => {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data.error === "string" && data.error) return data.error;
  } catch {
    // ignore non-JSON body
  }
  return `${fallback} (HTTP ${res.status})`;
};

const v1Json = async <T>(path: string, init: RequestInit | undefined, fallback: string): Promise<T> => {
  const res = await fetch(path, init);
  if (!res.ok) {
    throw new ApiV1Error(res.status, await readV1Error(res, fallback));
  }
  return (await res.json()) as T;
};

const postJson = <T>(path: string, body: unknown, fallback: string): Promise<T> =>
  v1Json<T>(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    fallback,
  );

export type AgentStatus = { connected: boolean; push: boolean };

export const fetchAgentStatus = (): Promise<AgentStatus> =>
  v1Json<AgentStatus>("api/v1/agent", { cache: "no-store" }, "Could not read the agent connection");

/** Answers a still the server asked for: the JPEG (base64, no data-URL prefix) at `t` seconds, or why there is none. */
export const answerStill = async (id: string, answer: Still | { error: string }): Promise<void> => {
  await postJson<{ ok: true }>(`api/v1/still/${encodeURIComponent(id)}`, answer, "Could not send the still");
};

export const fetchRequests = async (stage?: Stage): Promise<Request[]> => {
  const qs = stage ? `?stage=${encodeURIComponent(stage)}` : "";
  const data = await v1Json<{ requests: Request[] }>(
    `api/v1/requests${qs}`,
    { cache: "no-store" },
    "Could not load requests",
  );
  return data.requests;
};

export const fetchCompletedDirections = async (): Promise<Request[]> => {
  const data = await v1Json<{ requests: Request[] }>(
    "api/v1/requests?status=done", { cache: "no-store" }, "Could not load replies",
  );
  return data.requests.filter(r => !!r.direction);
};

export const createDraft = async (draft: NewDraft): Promise<Request> => {
  const data = await postJson<{ request: Request }>("api/v1/drafts", draft, "Could not create draft");
  return data.request;
};

export const patchDraft = async (id: string, patch: DraftPatch): Promise<Request> => {
  const data = await v1Json<{ request: Request }>(
    `api/v1/drafts/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    },
    "Could not update draft",
  );
  return data.request;
};

export const deleteDraft = (id: string): Promise<{ deleted: boolean }> =>
  v1Json<{ deleted: boolean }>(
    `api/v1/drafts/${encodeURIComponent(id)}`,
    { method: "DELETE" },
    "Could not delete draft",
  );

export const submitRequests = async (ids?: string[]): Promise<Request[]> => {
  const data = await postJson<{ requests: Request[] }>(
    "api/v1/requests/submit",
    ids !== undefined ? { ids } : {},
    "Could not submit drafts",
  );
  return data.requests;
};

export const withdrawRequest = async (id: string): Promise<Request> => {
  const data = await postJson<{ request: Request }>(
    `api/v1/requests/${encodeURIComponent(id)}/withdraw`,
    {},
    "Could not withdraw request",
  );
  return data.request;
};

export const giveBackRequest = async (id: string): Promise<Request> => {
  const data = await postJson<{ request: Request }>(
    `api/v1/requests/${encodeURIComponent(id)}/give-back`,
    {},
    "Could not give request back",
  );
  return data.request;
};

export const fetchHistory = async (limit?: number): Promise<HistoryStep[]> => {
  const qs = limit !== undefined ? `?limit=${limit}` : "";
  const data = await v1Json<{ steps: HistoryStep[] }>(
    `api/v1/history${qs}`,
    { cache: "no-store" },
    "Could not load undo history",
  );
  return data.steps;
};

export const undoStep = (step: number): Promise<{ step: HistoryStep | null; note?: string }> =>
  postJson<{ step: HistoryStep | null; note?: string }>(
    "api/v1/undo",
    { step },
    "Could not undo step",
  );

export const fetchVersions = (): Promise<Record<FilmFile, string>> =>
  v1Json<Record<FilmFile, string>>(
    "api/v1/versions",
    { cache: "no-store" },
    "Could not load film versions",
  );

/** The body of one edit: a single change is `op`, several are `ops` (one history step, all or nothing). */
export const editBody = (
  ops: EditOp[],
  base: Partial<Record<FilmFile, string>>,
): { op: EditOp; base: Partial<Record<FilmFile, string>> } | { ops: EditOp[]; base: Partial<Record<FilmFile, string>> } =>
  ops.length === 1 ? { op: ops[0], base } : { ops, base };

/** One request for all of `ops`; `check` is the portal check's first failing line (null: it found nothing). */
export const applyFilmEdit = (
  ops: EditOp[],
  base: Partial<Record<FilmFile, string>>,
): Promise<{ versions: Record<FilmFile, string>; step: HistoryStep | null; note?: string; check?: string | null }> =>
  postJson("api/v1/edit", editBody(ops, base), "Could not save edit");
