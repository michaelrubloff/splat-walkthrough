import type { TransferableArrayData } from "@sparkjsdev/radix/core";

export type KeptTable = { url: string; name: string; stamp: string; table: TransferableArrayData };

// Walk only the containers. Channels can have millions of elements and share buffers.
function buffers(tables: KeptTable[]) {
  const found = new Set<ArrayBuffer>();
  const seen = new Set<object>();
  function visit(value: unknown) {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (value instanceof ArrayBuffer) found.add(value);
    else if (ArrayBuffer.isView(value)) visit(value.buffer);
    else Object.values(value).forEach(visit);
  }
  visit(tables);
  return [...found];
}

export function keeperMessages(frame: Pick<HTMLIFrameElement, "contentWindow">, origin: string) {
  let tables: KeptTable[] = [];
  return ({ source, origin: from, data }: Pick<MessageEvent, "source" | "origin" | "data">) => {
    const child = frame.contentWindow;
    if (!child || source !== child || from !== origin) return;
    switch (data?.type) {
      case "scan-keep":
        if (!Array.isArray(data.tables)) return;
        tables = data.tables;
        child.postMessage({ type: "scan-kept" }, origin);
        break;
      case "scan-take": {
        const outgoing = tables;
        tables = [];
        child.postMessage({ type: "scan-tables", tables: outgoing }, origin, buffers(outgoing));
        break;
      }
      case "scan-drop":
        tables = [];
        break;
    }
  };
}

function startKeeper(frame: HTMLIFrameElement) {
  window.addEventListener("message", keeperMessages(frame, location.origin));
  for (const key of ["__review", "__REVIEW__"] as const) {
    Object.defineProperty(window, key, {
      get: () => {
        const child = frame.contentWindow;
        return child && frame.contentDocument ? Reflect.get(child, key) : undefined;
      },
    });
  }
  const syncTitle = () => {
    const child = frame.contentDocument;
    if (child) document.title = child.title;
  };
  const observer = new MutationObserver(syncTitle);
  frame.addEventListener("load", () => {
    observer.disconnect();
    syncTitle();
    const title = frame.contentDocument?.querySelector("title");
    if (title) observer.observe(title, { childList: true, subtree: true, characterData: true });
    frame.focus();
  });
  window.addEventListener("focus", () => frame.focus());
  frame.src = "/app" + location.search + location.hash;
}

if (typeof window !== "undefined") startKeeper(document.querySelector("iframe")!);
