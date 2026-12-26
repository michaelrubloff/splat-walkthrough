import { ArrayData, type TransferableArrayData } from "@sparkjsdev/radix/core";
import { decodePlyRows, fetchPlyRange, type PlyLayout } from "./plyStream.ts";

export type PlyJob = {
  id: number; url: string; start: number; end: number; layout: PlyLayout; rows: number; sh?: boolean;
};
export type PlyReply = { id: number; table: TransferableArrayData } | { id: number; error: string };

export async function handlePlyMessage(job: PlyJob, post: (reply: PlyReply, transfer?: ArrayBuffer[]) => void) {
  const { id, url, start, end, layout, rows, sh } = job;
  try {
    const { body, totalBytes } = await fetchPlyRange(url, start, end);
    if (totalBytes !== layout.totalBytes) {
      await body.cancel();
      throw new Error("plyStream: scan size changed during load");
    }
    const table = (await decodePlyRows(body, layout, rows, { sh })).toTransferable();
    post({ id, table }, ArrayData.transferables(table));
  } catch (error) {
    post({ id, error: error instanceof Error ? error.message : String(error) });
  }
}

if (typeof self !== "undefined" && "importScripts" in self) {
  self.onmessage = (event: MessageEvent<PlyJob>) => {
    void handlePlyMessage(event.data, (reply, transfer) => self.postMessage(reply, { transfer }));
  };
}
