import type { FilmDoc, Vec3 } from "../film-types.ts";
import { formatNotes, formatNoteTime, type Note } from "../notesFormat.ts";
import { thumbUrl } from "./api.ts";
import type { PickResult } from "./view.ts";

export type NotePoint = {
  u: number;
  v: number;
  y: number;
  world: Vec3;
};

export type NotesViewOptions = {
  onRequestOpen: () => void;
  onSeek: (frame: number) => void;
  onPick: (frame: number, px: number, py: number) => Promise<PickResult | null>;
  onSave: (frame: number, text: string, point: NotePoint | null) => Promise<void>;
  onReopen: (id: number) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onArmPickChange: (armed: boolean) => void;
  onSpotMarkerChange: (pixel: [number, number] | null) => void;
};

export type NotesView = {
  setFilm: (film: FilmDoc | null) => void;
  setReady: (ready: boolean) => void;
  setPlayhead: (frame: number) => void;
  setNotes: (notes: Note[]) => void;
  openEditor: (frame: number) => void;
  closeEditor: () => void;
  isEditorOpen: () => boolean;
  isPickArmed: () => boolean;
  disarmPick: () => void;
  handleCanvasClick: (px: number, py: number) => void;
  focusNote: (id: number) => void;
};

const filmHasEffects = (film: FilmDoc | null): boolean => {
  if (!film) return false;
  if ((film.track.fx?.items.length ?? 0) > 0) return true;
  return film.timeline.rows.some((r) => r.id === "effects" && r.kind === "segments" && r.segments.length > 0);
};

const oneLine = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err);
  const line = raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s.length > 0 && !/^at\s/.test(s));
  return line ?? "unknown error";
};

export const createNotesView = (host: HTMLElement, o: NotesViewOptions): NotesView => {
  host.textContent = "";

  const root = document.createElement("div");
  root.className = "notes-root";

  const header = document.createElement("div");
  header.className = "notes-header";

  const titleGroup = document.createElement("div");
  titleGroup.className = "notes-header-left";
  const titleEl = document.createElement("span");
  titleEl.className = "notes-title";
  titleEl.textContent = "Notes";
  const countEl = document.createElement("span");
  countEl.className = "meta";
  countEl.textContent = "0 open";
  titleGroup.append(titleEl, countEl);

  const actionsGroup = document.createElement("div");
  actionsGroup.className = "notes-header-right";

  const copyStatusEl = document.createElement("span");
  copyStatusEl.className = "notes-copy-status";
  copyStatusEl.hidden = true;

  const btnCopy = document.createElement("button");
  btnCopy.type = "button";
  btnCopy.className = "btn";
  btnCopy.textContent = "Copy notes for assistant";

  const btnPin = document.createElement("button");
  btnPin.type = "button";
  btnPin.className = "btn btn-primary";
  btnPin.title = "Pin a note at the current frame (N)";
  btnPin.textContent = "Pin note";
  btnPin.disabled = true;

  actionsGroup.append(copyStatusEl, btnCopy, btnPin);
  header.append(titleGroup, actionsGroup);

  const body = document.createElement("div");
  body.className = "notes-body";

  // Fallback manual copy box when navigator.clipboard is refused
  const copyFallback = document.createElement("div");
  copyFallback.className = "notes-copy-fallback";
  copyFallback.hidden = true;

  const copyFallbackBar = document.createElement("div");
  copyFallbackBar.className = "notes-copy-fallback-bar";
  const copyFallbackLabel = document.createElement("span");
  copyFallbackLabel.className = "meta";
  copyFallbackLabel.textContent = "Clipboard access was refused. Copy the text below:";
  const btnCopyFallbackClose = document.createElement("button");
  btnCopyFallbackClose.type = "button";
  btnCopyFallbackClose.className = "btn";
  btnCopyFallbackClose.textContent = "Close";
  copyFallbackBar.append(copyFallbackLabel, btnCopyFallbackClose);

  const copyFallbackText = document.createElement("textarea");
  copyFallbackText.className = "notes-copy-textarea";
  copyFallbackText.readOnly = true;
  copyFallbackText.rows = 5;
  copyFallback.append(copyFallbackBar, copyFallbackText);

  // Note editor
  const editor = document.createElement("div");
  editor.className = "notes-editor";
  editor.hidden = true;

  const editorMeta = document.createElement("div");
  editorMeta.className = "notes-editor-meta";

  const editorTextarea = document.createElement("textarea");
  editorTextarea.className = "notes-editor-input";
  editorTextarea.rows = 3;
  editorTextarea.maxLength = 4000;
  editorTextarea.placeholder = "Describe what to change at this moment...";

  const spotRow = document.createElement("div");
  spotRow.className = "notes-spot-row";

  const btnPickSpot = document.createElement("button");
  btnPickSpot.type = "button";
  btnPickSpot.className = "btn";
  btnPickSpot.textContent = "Click the picture to mark a spot";

  const btnClearSpot = document.createElement("button");
  btnClearSpot.type = "button";
  btnClearSpot.className = "btn";
  btnClearSpot.textContent = "Clear spot";
  btnClearSpot.hidden = true;

  const spotStatusEl = document.createElement("span");
  spotStatusEl.className = "notes-spot-status";

  spotRow.append(btnPickSpot, btnClearSpot, spotStatusEl);

  const fxNoticeEl = document.createElement("div");
  fxNoticeEl.className = "notes-fx-notice";
  fxNoticeEl.textContent = "a spot on moving effect splats may be off";
  fxNoticeEl.hidden = true;

  const editorErrorEl = document.createElement("div");
  editorErrorEl.className = "notes-error";
  editorErrorEl.hidden = true;

  const editorButtons = document.createElement("div");
  editorButtons.className = "notes-editor-actions";

  const btnSave = document.createElement("button");
  btnSave.type = "button";
  btnSave.className = "btn btn-primary";
  btnSave.textContent = "Save";

  const btnCancel = document.createElement("button");
  btnCancel.type = "button";
  btnCancel.className = "btn";
  btnCancel.textContent = "Cancel";

  editorButtons.append(btnSave, btnCancel);
  editor.append(editorMeta, editorTextarea, spotRow, fxNoticeEl, editorErrorEl, editorButtons);

  // List error banner (for Reopen / Delete errors)
  const listErrorEl = document.createElement("div");
  listErrorEl.className = "notes-error";
  listErrorEl.hidden = true;

  // Notes list
  const listEl = document.createElement("div");
  listEl.className = "notes-list";

  body.append(copyFallback, editor, listErrorEl, listEl);
  root.append(header, body);
  host.appendChild(root);

  let film: FilmDoc | null = null;
  let ready = false;
  let currentFrame = 0;
  let notes: Note[] = [];

  let editorOpen = false;
  let editorFrame = 0;
  let pickArmed = false;
  let picking = false;
  let saving = false;
  let pickSeq = 0;
  let pickedPoint: NotePoint | null = null;
  let copyTimer: number | null = null;
  let highlightTimer: number | null = null;

  const rowById = new Map<number, HTMLElement>();

  const timeOfFrame = (frame: number): number => {
    const fps = film && film.timeline.fps > 0 ? film.timeline.fps : 30;
    return frame / fps;
  };

  const setEditorError = (msg: string | null): void => {
    if (msg) {
      editorErrorEl.textContent = msg;
      editorErrorEl.hidden = false;
    } else {
      editorErrorEl.textContent = "";
      editorErrorEl.hidden = true;
    }
  };

  const setListError = (msg: string | null): void => {
    if (msg) {
      listErrorEl.textContent = msg;
      listErrorEl.hidden = false;
    } else {
      listErrorEl.textContent = "";
      listErrorEl.hidden = true;
    }
  };

  const setArmPick = (armed: boolean): void => {
    if (pickArmed === armed) return;
    pickArmed = armed;
    btnPickSpot.setAttribute("aria-pressed", String(armed));
    btnPickSpot.classList.toggle("btn-armed", armed);
    if (armed) {
      spotStatusEl.textContent = "click a spot on the picture";
    } else if (!picking && !pickedPoint) {
      spotStatusEl.textContent = "";
    }
    o.onArmPickChange(armed);
  };

  const clearPickedSpot = (): void => {
    pickSeq += 1;
    picking = false;
    pickedPoint = null;
    btnClearSpot.hidden = true;
    if (!pickArmed) {
      spotStatusEl.textContent = "";
    }
    o.onSpotMarkerChange(null);
    updateEditorControls();
  };

  const updateEditorMeta = (): void => {
    editorMeta.textContent = `New note at ${formatNoteTime(timeOfFrame(editorFrame))} (frame ${editorFrame})`;
    fxNoticeEl.hidden = !filmHasEffects(film);
  };

  const updateEditorControls = (): void => {
    const busy = saving || picking;
    btnPin.disabled = !ready;
    btnSave.disabled = !ready || busy;
    btnSave.textContent = saving ? "Saving..." : "Save";
    btnCancel.disabled = saving;
    btnPickSpot.disabled = !ready || busy;
    btnClearSpot.disabled = busy;
    btnClearSpot.hidden = pickedPoint === null || picking;
    editorTextarea.disabled = saving;
  };

  const updateCounts = (): void => {
    const openCount = notes.filter((n) => n.status === "open").length;
    const doneCount = notes.length - openCount;
    countEl.textContent = doneCount > 0 ? `${openCount} open, ${doneCount} done` : `${openCount} open`;
  };

  const renderList = (): void => {
    updateCounts();
    listEl.textContent = "";
    rowById.clear();

    if (notes.length === 0) {
      const empty = document.createElement("div");
      empty.className = "notes-empty";
      empty.textContent = "No notes yet. Press N or click Pin note to add one.";
      listEl.appendChild(empty);
      return;
    }

    for (const note of notes) {
      const item = document.createElement("article");
      item.className = "note-item";
      item.dataset.noteId = String(note.id);
      item.dataset.status = note.status;
      item.tabIndex = 0;
      item.title = `Jump to frame ${note.frame}`;

      item.addEventListener("click", () => {
        o.onSeek(note.frame);
      });
      item.addEventListener("keydown", (e) => {
        if (e.target !== item) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          o.onSeek(note.frame);
        }
      });

      if (note.thumb) {
        const img = document.createElement("img");
        img.className = "note-thumb";
        img.src = thumbUrl(note.id);
        img.alt = `Frame ${note.frame}`;
        img.loading = "lazy";
        item.appendChild(img);
      }

      const content = document.createElement("div");
      content.className = "note-content";

      const top = document.createElement("div");
      top.className = "note-top";

      const meta = document.createElement("div");
      meta.className = "note-meta";

      const idEl = document.createElement("span");
      idEl.className = "note-id";
      idEl.textContent = `#${note.id}`;

      const timeEl = document.createElement("span");
      timeEl.className = "meta";
      timeEl.textContent = `${formatNoteTime(note.t)} (frame ${note.frame})`;

      const statusChip = document.createElement("span");
      statusChip.className = "note-status";
      statusChip.dataset.status = note.status;
      statusChip.textContent = note.status;

      meta.append(idEl, timeEl, statusChip);

      const pastEnd =
        film !== null && (note.t > film.timeline.durationS || note.frame >= film.timeline.frames);
      if (pastEnd) {
        const pastChip = document.createElement("span");
        pastChip.className = "note-past-end";
        pastChip.textContent = "past the end";
        meta.appendChild(pastChip);
      }

      const rowBtns = document.createElement("div");
      rowBtns.className = "note-actions";

      if (note.status === "done") {
        const btnReopen = document.createElement("button");
        btnReopen.type = "button";
        btnReopen.className = "btn btn-small";
        btnReopen.textContent = "Reopen";
        btnReopen.addEventListener("click", (e) => {
          e.stopPropagation();
          btnReopen.disabled = true;
          setListError(null);
          void o.onReopen(note.id).catch((err) => {
            btnReopen.disabled = false;
            setListError(oneLine(err));
          });
        });
        rowBtns.appendChild(btnReopen);
      }

      const btnDelete = document.createElement("button");
      btnDelete.type = "button";
      btnDelete.className = "btn btn-small";
      btnDelete.textContent = "Delete";
      btnDelete.addEventListener("click", (e) => {
        e.stopPropagation();
        btnDelete.disabled = true;
        setListError(null);
        void o.onDelete(note.id).catch((err) => {
          btnDelete.disabled = false;
          setListError(oneLine(err));
        });
      });
      rowBtns.appendChild(btnDelete);

      top.append(meta, rowBtns);
      content.appendChild(top);

      const textEl = document.createElement("div");
      textEl.className = "note-text";
      textEl.textContent = note.text;
      content.appendChild(textEl);

      if (note.point !== null) {
        const ptEl = document.createElement("div");
        ptEl.className = "note-point";
        ptEl.textContent = `point: u ${note.point.u.toFixed(2)} v ${note.point.v.toFixed(2)} y ${note.point.y.toFixed(2)}`;
        content.appendChild(ptEl);
      }

      if (note.reply !== null && note.reply !== "") {
        const replyEl = document.createElement("div");
        replyEl.className = "note-reply";
        const replyLabel = document.createElement("span");
        replyLabel.className = "note-reply-label";
        replyLabel.textContent = "reply: ";
        const replyBody = document.createElement("span");
        replyBody.textContent = note.reply;
        replyEl.append(replyLabel, replyBody);
        content.appendChild(replyEl);
      }

      item.appendChild(content);
      listEl.appendChild(item);
      rowById.set(note.id, item);
    }
  };

  const openEditor = (frame: number): void => {
    editorOpen = true;
    editorFrame = frame;
    editor.hidden = false;
    setArmPick(false);
    clearPickedSpot();
    setEditorError(null);
    editorTextarea.value = "";
    updateEditorMeta();
    updateEditorControls();
    editorTextarea.focus();
  };

  const closeEditor = (): void => {
    if (!editorOpen) return;
    editorOpen = false;
    editor.hidden = true;
    setArmPick(false);
    clearPickedSpot();
    setEditorError(null);
    editorTextarea.value = "";
    updateEditorControls();
  };

  const submitSave = async (): Promise<void> => {
    if (!editorOpen || saving || picking) return;
    const text = editorTextarea.value.trim();
    if (!text) {
      setEditorError("Write a note before saving");
      editorTextarea.focus();
      return;
    }
    setArmPick(false);
    setEditorError(null);
    saving = true;
    updateEditorControls();
    try {
      await o.onSave(editorFrame, text, pickedPoint);
      saving = false;
      closeEditor();
    } catch (err) {
      saving = false;
      setEditorError(oneLine(err));
      updateEditorControls();
    }
  };

  const handleCanvasClick = (px: number, py: number): void => {
    if (!editorOpen || !pickArmed || picking || saving) return;
    setArmPick(false);
    const seq = ++pickSeq;
    picking = true;
    pickedPoint = null;
    setEditorError(null);
    spotStatusEl.textContent = "finding the spot...";
    o.onSpotMarkerChange([px, py]);
    updateEditorControls();

    void o
      .onPick(editorFrame, px, py)
      .then((res) => {
        if (seq !== pickSeq || !editorOpen) return;
        picking = false;
        if (res) {
          pickedPoint = { u: res.u, v: res.v, y: res.y, world: res.world };
          spotStatusEl.textContent = `spot: u ${res.u.toFixed(2)} v ${res.v.toFixed(2)} y ${res.y.toFixed(2)} (${res.ms} ms)`;
          o.onSpotMarkerChange([px, py]);
        } else {
          pickedPoint = null;
          spotStatusEl.textContent = "no splat hit at that pixel";
          o.onSpotMarkerChange(null);
        }
        updateEditorControls();
      })
      .catch((err) => {
        if (seq !== pickSeq || !editorOpen) return;
        picking = false;
        pickedPoint = null;
        spotStatusEl.textContent = "";
        o.onSpotMarkerChange(null);
        setEditorError(oneLine(err));
        updateEditorControls();
      });
  };

  const showCopyFeedback = (): void => {
    copyFallback.hidden = true;
    copyStatusEl.textContent = "copied";
    copyStatusEl.hidden = false;
    if (copyTimer !== null) {
      window.clearTimeout(copyTimer);
    }
    copyTimer = window.setTimeout(() => {
      copyTimer = null;
      copyStatusEl.hidden = true;
    }, 2500);
  };

  const showCopyFallback = (text: string): void => {
    copyStatusEl.hidden = true;
    copyFallbackText.value = text;
    copyFallback.hidden = false;
    copyFallbackText.focus();
    copyFallbackText.select();
  };

  btnPin.addEventListener("click", () => {
    if (!ready) return;
    o.onRequestOpen();
  });

  btnCopy.addEventListener("click", () => {
    const filmInfo = film ? { durationS: film.timeline.durationS, frames: film.timeline.frames } : null;
    const text = formatNotes(notes, filmInfo);
    const clip = navigator.clipboard;
    if (!clip || typeof clip.writeText !== "function") {
      showCopyFallback(text);
      return;
    }
    void clip.writeText(text).then(
      () => {
        showCopyFeedback();
      },
      () => {
        showCopyFallback(text);
      },
    );
  });

  btnCopyFallbackClose.addEventListener("click", () => {
    copyFallback.hidden = true;
  });

  btnPickSpot.addEventListener("click", () => {
    if (!editorOpen || picking || saving) return;
    setArmPick(!pickArmed);
  });

  btnClearSpot.addEventListener("click", () => {
    if (!editorOpen || picking || saving) return;
    clearPickedSpot();
  });

  btnSave.addEventListener("click", () => {
    void submitSave();
  });

  btnCancel.addEventListener("click", () => {
    closeEditor();
  });

  editorTextarea.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void submitSave();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeEditor();
    }
  });

  renderList();

  return {
    setFilm: (nextFilm: FilmDoc | null): void => {
      film = nextFilm;
      if (editorOpen) {
        updateEditorMeta();
      }
      renderList();
    },
    setReady: (isReady: boolean): void => {
      ready = isReady;
      updateEditorControls();
    },
    setPlayhead: (frame: number): void => {
      currentFrame = frame;
      if (editorOpen && frame !== editorFrame) {
        editorFrame = frame;
        if (pickedPoint !== null || picking) {
          clearPickedSpot();
        }
        updateEditorMeta();
      }
    },
    setNotes: (nextNotes: Note[]): void => {
      notes = nextNotes.slice();
      renderList();
    },
    openEditor: (frame: number): void => {
      openEditor(Number.isFinite(frame) ? frame : currentFrame);
    },
    closeEditor,
    isEditorOpen: (): boolean => editorOpen,
    isPickArmed: (): boolean => pickArmed,
    disarmPick: (): void => setArmPick(false),
    handleCanvasClick,
    focusNote: (id: number): void => {
      const el = rowById.get(id);
      if (!el) return;
      el.scrollIntoView({ block: "nearest" });
      el.classList.add("note-item-focus");
      if (highlightTimer !== null) {
        window.clearTimeout(highlightTimer);
      }
      highlightTimer = window.setTimeout(() => {
        highlightTimer = null;
        el.classList.remove("note-item-focus");
      }, 1500);
    },
  };
};
