import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { TICK_CAPTURE_OFF } from "./chartOrderEntry";

function StageControl({
  label,
  blocked,
  onClick,
}: {
  label: string;
  blocked: boolean;
  onClick: () => void;
}) {
  const [open, setOpen] = useState(false);
  const focused = useRef(false);
  const handleOpenChange = (next: boolean) => {
    if (!blocked) return;
    if (next) {
      setOpen(true);
      return;
    }
    if (focused.current) return;
    setOpen(false);
  };
  return (
    <TooltipProvider>
      <Tooltip open={blocked && open} onOpenChange={handleOpenChange}>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-disabled={blocked || undefined}
            onFocus={() => {
              if (!blocked) return;
              focused.current = true;
              setOpen(true);
            }}
            onBlur={() => {
              focused.current = false;
              setOpen(false);
            }}
            onClick={() => {
              if (!blocked) onClick();
            }}
          >
            {label}
          </Button>
        </TooltipTrigger>
        {blocked ? <TooltipContent>{TICK_CAPTURE_OFF}</TooltipContent> : null}
      </Tooltip>
    </TooltipProvider>
  );
}

export function ChartOrderStageControls({
  tickCaptureOff,
  onStageLimit,
  onStageStop,
}: {
  tickCaptureOff: boolean;
  onStageLimit: () => void;
  onStageStop: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <StageControl label="Stage LMT" blocked={tickCaptureOff} onClick={onStageLimit} />
      <StageControl label="Stage SL" blocked={tickCaptureOff} onClick={onStageStop} />
    </div>
  );
}
