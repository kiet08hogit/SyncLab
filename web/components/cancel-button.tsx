"use client";

import { useActionState } from "react";
import { cancelJob, type RetryJobState } from "@/app/(app)/jobs/[id]/actions";
import { Button } from "@/components/ui/button";

export function CancelButton({ jobId }: { jobId: string }) {
  const [state, action, pending] = useActionState<RetryJobState>(cancelJob.bind(null, jobId), { error: null });
  return <form action={action} onSubmit={(event) => {
    if (!window.confirm("Cancel this migration? The active phase will finish before cleanup. No further phases will start.")) event.preventDefault();
  }} className="flex flex-col gap-2">
    <Button variant="outline" type="submit" disabled={pending}>{pending ? "Cancelling..." : "Cancel migration"}</Button>
    {state.error && <p role="alert" className="max-w-xs text-sm text-status-failed">{state.error}</p>}
  </form>;
}
