import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { registerOrderCache } from "@/lib/cancelAllPendingOrders";

/** Lets a cancel-all find the account's last order book read in the app's query cache. */
export function useCancelAllOrderCache(): void {
  const queryClient = useQueryClient();
  useEffect(() => registerOrderCache(queryClient), [queryClient]);
}
