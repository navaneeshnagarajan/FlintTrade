import type { Model, TabNode } from "flexlayout-react";
import type { ExitTicket } from "@/lib/stopLossState";

/** Announced by the workspace layout when an order ticket panel leaves the layout. */
export const TICKET_CLOSED_EVENT = "flinttrade:ticket-closed";

export interface TicketClosedDetail {
  /** The id of the control that opened the ticket. */
  openerId: string;
}

/** The part of a `flinttrade:addWidget` request that names the control that opened the ticket. */
export interface TicketOpenRequest {
  openerId?: string;
}

export function ticketOpenerFrom(detail: unknown): string | undefined {
  if (!detail || typeof detail !== "object" || !("openerId" in detail)) return undefined;
  return typeof detail.openerId === "string" && detail.openerId !== "" ? detail.openerId : undefined;
}

/** Open the order ticket, naming the control that opened it so its close can return focus there. */
export function openTicket(ticket: ExitTicket, openerId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("flinttrade:addWidget", {
    detail: { widgetId: "orderpad", props: { ...ticket }, openerId },
  }));
}

export function announceTicketClosed(openerId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<TicketClosedDetail>(TICKET_CLOSED_EVENT, { detail: { openerId } }));
}

function orderPadTabs(model: Model): string[] {
  const ids: string[] = [];
  model.visitNodes((node) => {
    if (node.getType() === "tab" && (node as TabNode).getComponent() === "orderpad") ids.push(node.getId());
  });
  return ids;
}

/**
 * Watches one workspace model and announces `flinttrade:ticket-closed` when the
 * order pad that a control opened is removed from it.
 */
export class TicketCloseWatcher {
  private model: Model | null = null;
  private ticketTabs = new Set<string>();
  private openerId: string | undefined;

  /** Start watching `model` in place of the previous one. Call the returned function to stop. */
  observe(model: Model): () => void {
    const previous = this.model;
    this.model = model;
    const listener = () => this.check();
    model.addChangeListener(listener);
    this.check();
    return () => {
      model.removeChangeListener(listener);
      if (this.model === model) this.model = previous;
    };
  }

  /** Record that an open request landed on the order pad in `model`. */
  opened(openerId: string | undefined, model: Model): void {
    if (openerId) this.openerId = openerId;
    if (!this.openerId) return;
    this.ticketTabs = new Set(orderPadTabs(model));
  }

  private check(): void {
    if (!this.model || !this.openerId || this.ticketTabs.size === 0) return;
    const present = new Set(orderPadTabs(this.model));
    if ([...this.ticketTabs].some((id) => present.has(id))) return;
    const openerId = this.openerId;
    this.openerId = undefined;
    this.ticketTabs.clear();
    announceTicketClosed(openerId);
  }
}
