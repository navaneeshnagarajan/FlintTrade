import { describe, expect, it } from "vitest";
import { isEditableTarget } from "./editableTarget";

function el(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host.firstElementChild as HTMLElement;
}

describe("isEditableTarget", () => {
  it.each([
    ["input", '<input type="number" />'],
    ["textarea", "<textarea></textarea>"],
    ["select", "<select></select>"],
    ["contenteditable", '<div contenteditable="true"></div>'],
    ["bare contenteditable", "<div contenteditable></div>"],
    ["textbox role", '<div role="textbox"></div>'],
    ["spinbutton role", '<div role="spinbutton"></div>'],
  ])("treats %s as a field", (_name, html) => {
    expect(isEditableTarget(el(html))).toBe(true);
  });

  it.each([
    ["button", "<button></button>"],
    ["div", "<div></div>"],
    ["contenteditable false", '<div contenteditable="false"></div>'],
  ])("does not treat %s as a field", (_name, html) => {
    expect(isEditableTarget(el(html))).toBe(false);
  });

  it("does not treat a missing or non-element target as a field", () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(window)).toBe(false);
  });
});
