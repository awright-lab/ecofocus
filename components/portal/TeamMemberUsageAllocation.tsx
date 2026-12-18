"use client";

import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";

const secondaryButtonClassName = "min-h-9 rounded border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-emerald-400 hover:text-emerald-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700 disabled:cursor-not-allowed disabled:opacity-60";

export function TeamMemberUsageAllocation({
  userId,
  memberName,
  allocatedHours,
  canManage,
  readOnly = false,
}: {
  userId: string;
  memberName: string;
  allocatedHours?: number | null;
  canManage: boolean;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const feedbackId = useId();
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRefreshing, startRefresh] = useTransition();
  const [status, setStatus] = useState<"idle" | "saved" | "invalid" | "error">("idle");
  const showEditor = canManage && isEditing && !readOnly;
  const isBusy = isSaving || isRefreshing;

  useEffect(() => {
    if (showEditor) {
      inputRef.current?.focus();
    } else if (restoreFocus.current) {
      editButtonRef.current?.focus();
      restoreFocus.current = false;
    }
  }, [showEditor]);

  async function saveAllocation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = inputRef.current;
    if (!showEditor || isBusy || !input) return;

    const hours = Number(input.value);
    if (input.validity.badInput || !Number.isFinite(hours) || hours < 0) {
      setStatus("invalid");
      input.focus();
      return;
    }

    setIsSaving(true);
    setStatus("idle");

    try {
      const response = await fetch("/api/portal/usage/allocations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          allocatedHours: hours,
        }),
      });

      if (!response.ok) {
        setStatus("error");
        return;
      }

      startRefresh(() => {
        setIsEditing(false);
        setStatus("saved");
        router.refresh();
      });
    } catch {
      setStatus("error");
    } finally {
      setIsSaving(false);
    }
  }

  function cancelEdit() {
    setStatus("idle");
    setIsEditing(false);
  }

  if (!canManage) return null;

  if (!showEditor) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button
          ref={editButtonRef}
          type="button"
          aria-label={`Edit hours for ${memberName}`}
          onClick={() => {
            restoreFocus.current = true;
            setStatus("idle");
            setIsEditing(true);
          }}
          disabled={readOnly}
          className={secondaryButtonClassName}
        >
          Edit hours
        </button>
        {!readOnly && status === "saved" ? (
          <span role="status" className="text-xs font-medium text-emerald-700">Hours saved</span>
        ) : null}
      </div>
    );
  }

  return (
    <form
      onSubmit={saveAllocation}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !isBusy) {
          event.preventDefault();
          cancelEdit();
        }
      }}
      noValidate
      className="space-y-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="number"
          min="0"
          step="any"
          aria-label={`Allocated hours for ${memberName}`}
          aria-invalid={status === "invalid" || undefined}
          aria-describedby={status === "invalid" ? feedbackId : undefined}
          defaultValue={allocatedHours ?? ""}
          onInput={() => setStatus("idle")}
          disabled={isBusy}
          placeholder="Hours"
          className="h-9 w-24 rounded border border-slate-300 px-3 text-sm text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-tealbrand-700 aria-[invalid=true]:border-rose-600 disabled:bg-slate-100"
        />
        <button
          type="submit"
          disabled={isBusy}
          className="min-h-9 rounded bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isBusy ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={cancelEdit} disabled={isBusy} className={secondaryButtonClassName}>
          Cancel
        </button>
      </div>
      {status === "invalid" || status === "error" ? (
        <p id={feedbackId} role="alert" className="text-xs font-medium text-rose-700">
          {status === "invalid" ? "Enter 0 or more hours." : "Hours couldn’t be saved. Try again."}
        </p>
      ) : null}
    </form>
  );
}
