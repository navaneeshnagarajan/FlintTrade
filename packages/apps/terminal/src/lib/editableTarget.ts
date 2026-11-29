const EDITABLE_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

/** True when a key press lands in a field the operator types into. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const editable = target.getAttribute("contenteditable");
  if (editable !== null && editable !== "false") return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  const role = target.getAttribute("role");
  return role != null && EDITABLE_ROLES.has(role);
}
