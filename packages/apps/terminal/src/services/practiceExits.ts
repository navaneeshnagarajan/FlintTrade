/**
 * Practice exits API — server-side stop loss, target and trailing stop.
 *
 * Exits live in the Practice book on the server (`/v1/sandbox/exits`). They
 * fire on live prices from tick capture, from the open terminal
 * (`/v1/sandbox/exits/marks`) and from the server price feed when the
 * operator has granted one (`/api/v1/practice/exit-feed`). Live has no exit
 * route: the Live bracket route still refuses a stop and target together and
 * trailing stops.
 */

import { delV1, get, getV1, post, postV1 } from "@/services/ftApi.helpers";

export type PracticeExitScope = "leg" | "position";
export type PracticeExitStatus = "ACTIVE" | "TRIGGERED" | "CLOSED" | "CANCELLED";
export type PracticeExitReason = "stop" | "target" | "trail";

export interface PracticeExitLeg {
  symbol: string;
  exchange: string;
  product: string;
}

export interface PracticeExit {
  exit_id: string;
  scope: PracticeExitScope;
  legs: PracticeExitLeg[];
  stop: number | null;
  target: number | null;
  trail: number | null;
  status: PracticeExitStatus;
  reason: PracticeExitReason | null;
  trigger_value: number | null;
  exit_order_ids: string[];
  created_at: string;
  updated_at: string;
  /** Leg exits only. */
  side?: "LONG" | "SHORT";
  effective_stop?: number | null;
  best_price?: number | null;
  /** Position exits only. */
  best_pnl?: number | null;
}

export interface PracticeExitLevels {
  stop: number | null;
  target: number | null;
  trail: number | null;
}

export async function listPracticeExits(signal?: AbortSignal, all = false): Promise<PracticeExit[]> {
  const data = await getV1<{ exits?: PracticeExit[] }>(`sandbox/exits${all ? "?all=1" : ""}`, signal);
  return Array.isArray(data?.exits) ? data.exits : [];
}

export async function setPracticeLegExit(
  leg: PracticeExitLeg,
  levels: PracticeExitLevels,
  ltp: number | null,
): Promise<PracticeExit> {
  const data = await postV1<{ exit: PracticeExit }>("sandbox/exits", {
    scope: "leg",
    ...leg,
    ...levels,
    ...(ltp !== null && ltp > 0 ? { ltp } : {}),
  });
  return data.exit;
}

export async function setPracticePositionExit(
  legs: PracticeExitLeg[],
  levels: PracticeExitLevels,
  marks: Record<string, number>,
): Promise<PracticeExit> {
  const data = await postV1<{ exit: PracticeExit }>("sandbox/exits", { scope: "position", legs, ...levels, marks });
  return data.exit;
}

export async function removePracticeExit(exitId: string): Promise<PracticeExit> {
  const data = await delV1<{ exit: PracticeExit }>(`sandbox/exits/${encodeURIComponent(exitId)}`);
  return data.exit;
}

export async function postPracticeExitMarks(marks: Record<string, number>): Promise<string[]> {
  const data = await postV1<{ exit_order_ids?: string[] }>("sandbox/exits/marks", { marks });
  return Array.isArray(data?.exit_order_ids) ? data.exit_order_ids : [];
}

// --- Server price feed -------------------------------------------------------

export interface ExitFeedPolicy {
  selector: string;
  valid_until: number;
  max_reads: number;
  interval_seconds: number;
}

export interface ExitFeedState {
  revision: number;
  active: boolean;
  policy: ExitFeedPolicy | null;
  reads: number;
  revoked: boolean;
  last_read_at: number | null;
  last_error: string;
}

export function getExitFeed(signal?: AbortSignal): Promise<ExitFeedState> {
  return get<ExitFeedState>("practice/exit-feed", signal);
}

export function grantExitFeed(policy: ExitFeedPolicy, expectedRevision: number): Promise<ExitFeedState> {
  return post<ExitFeedState>("practice/exit-feed", { expected_revision: expectedRevision, policy });
}

export function revokeExitFeed(expectedRevision: number): Promise<ExitFeedState> {
  return post<ExitFeedState>("practice/exit-feed/revoke", { expected_revision: expectedRevision });
}
