export type EditorDraft = {
  version: 1;
  projectId: string;
  name: string;
  savedAt: number;
};

function key(userId: string) {
  return `encore.editorDraft.v1.${encodeURIComponent(userId)}`;
}

export function readEditorDraft(userId: string): EditorDraft | null {
  try {
    const draft = JSON.parse(localStorage.getItem(key(userId)) || "null");
    return draft?.version === 1 && typeof draft.projectId === "string" && draft.projectId
      && typeof draft.name === "string" && Number.isFinite(draft.savedAt) ? draft : null;
  } catch {
    return null;
  }
}

export function saveEditorDraft(userId: string, projectId: string, name: string) {
  const draft: EditorDraft = { version: 1, projectId, name, savedAt: Date.now() };
  localStorage.setItem(key(userId), JSON.stringify(draft));
  return draft;
}

export function clearEditorDraft(userId: string, projectId?: string | null) {
  if (!projectId || readEditorDraft(userId)?.projectId === projectId) {
    localStorage.removeItem(key(userId));
  }
}
