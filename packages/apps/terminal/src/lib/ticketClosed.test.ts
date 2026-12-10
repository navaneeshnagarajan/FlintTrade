import { describe, expect, it } from "vitest";
import { Model } from "flexlayout-react";
import {
  TICKET_CLOSED_EVENT,
  TicketCloseWatcher,
  openTicket,
  ticketOpenerFrom,
  type TicketClosedDetail,
} from "./ticketClosed";
import { rowJson, tabJson, tabsetJson, workspaceJson } from "@/layout/flexLayoutAdapter";

function modelWith(components: string[]): Model {
  return Model.fromJson(workspaceJson(rowJson(100, [
    tabsetJson(100, components.map((component, index) => tabJson(component, component, { id: component + "-" + index }))),
  ])));
}

function deleteTab(model: Model, id: string) {
  model.doAction({ type: "FlexLayout_DeleteTab", data: { node: id } } as never);
}

function closedEvents() {
  const seen: TicketClosedDetail[] = [];
  const listener = (event: Event) => seen.push((event as CustomEvent<TicketClosedDetail>).detail);
  window.addEventListener(TICKET_CLOSED_EVENT, listener);
  return { seen, stop: () => window.removeEventListener(TICKET_CLOSED_EVENT, listener) };
}

describe("ticket closed signal", () => {
  it("uses one event name", () => {
    expect(TICKET_CLOSED_EVENT).toBe("flinttrade:ticket-closed");
  });

  it("carries the opener in the open request without putting it in the ticket props", () => {
    const opened: unknown[] = [];
    const listener = (event: Event) => opened.push((event as CustomEvent).detail);
    window.addEventListener("flinttrade:addWidget", listener);
    const ticket = { symbol: "NIFTY25NOVFUT", exchange: "NFO", action: "SELL" as const, orderType: "LIMIT" as const, qty: 65, exitOnly: true as const, openQuantity: 65 };
    openTicket(ticket, "opener-1");
    window.removeEventListener("flinttrade:addWidget", listener);
    expect(opened).toEqual([{ widgetId: "orderpad", props: ticket, openerId: "opener-1" }]);
    expect(ticketOpenerFrom(opened[0])).toBe("opener-1");
  });

  it("reports the opener when the order pad it opened is closed", () => {
    const model = modelWith(["positions", "orderpad"]);
    const watcher = new TicketCloseWatcher();
    watcher.observe(model);
    watcher.opened("opener-1", model);
    const events = closedEvents();
    deleteTab(model, "orderpad-1");
    events.stop();
    expect(events.seen).toEqual([{ openerId: "opener-1" }]);
  });

  it("stays quiet when the order pad was not opened by a control that asked for the signal", () => {
    const model = modelWith(["positions", "orderpad"]);
    const watcher = new TicketCloseWatcher();
    watcher.observe(model);
    const events = closedEvents();
    deleteTab(model, "orderpad-1");
    events.stop();
    expect(events.seen).toEqual([]);
  });

  it("stays quiet when another widget closes", () => {
    const model = modelWith(["positions", "orderpad"]);
    const watcher = new TicketCloseWatcher();
    watcher.observe(model);
    watcher.opened("opener-1", model);
    const events = closedEvents();
    deleteTab(model, "positions-0");
    events.stop();
    expect(events.seen).toEqual([]);
  });

  it("reports a ticket only once", () => {
    const model = modelWith(["orderpad"]);
    const watcher = new TicketCloseWatcher();
    watcher.observe(model);
    watcher.opened("opener-1", model);
    const events = closedEvents();
    deleteTab(model, "orderpad-0");
    watcher.observe(model);
    events.stop();
    expect(events.seen).toHaveLength(1);
  });

  it("keeps the ticket when its model is no longer observed", () => {
    const first = modelWith(["orderpad"]);
    const watcher = new TicketCloseWatcher();
    watcher.observe(first);
    watcher.opened("opener-1", first);
    const second = modelWith(["positions"]);
    watcher.observe(second);
    const events = closedEvents();
    deleteTab(first, "orderpad-0");
    events.stop();
    expect(events.seen).toEqual([]);
  });

  it("treats a replaced layout without the order pad as a closed ticket", () => {
    const first = modelWith(["orderpad"]);
    const watcher = new TicketCloseWatcher();
    watcher.observe(first);
    watcher.opened("opener-1", first);
    const events = closedEvents();
    watcher.observe(modelWith(["positions"]));
    events.stop();
    expect(events.seen).toEqual([{ openerId: "opener-1" }]);
  });

  it("keeps the opener when the order pad is retargeted by a request without one", () => {
    const model = modelWith(["orderpad"]);
    const watcher = new TicketCloseWatcher();
    watcher.observe(model);
    watcher.opened("opener-1", model);
    watcher.opened(undefined, model);
    const events = closedEvents();
    deleteTab(model, "orderpad-0");
    events.stop();
    expect(events.seen).toEqual([{ openerId: "opener-1" }]);
  });
});
