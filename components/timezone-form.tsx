"use client";

import { useState } from "react";

export function TimezoneForm({ initial, zones }: { initial: string; zones: string[] }) {
  const [value, setValue] = useState(initial);
  const [state, setState] = useState<{ kind: "idle" | "saving" | "saved" | "error"; message?: string }>({ kind: "idle" });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setState({ kind: "saving" });
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      setState({ kind: "saved" });
    } catch (err) {
      setState({ kind: "error", message: (err as Error).message });
    }
  }

  return (
    <form onSubmit={save} className="flex flex-wrap items-center gap-2">
      <label htmlFor="tz" className="sr-only">Timezone</label>
      <select
        id="tz"
        value={value}
        onChange={(e) => { setValue(e.target.value); setState({ kind: "idle" }); }}
        className="field w-64 max-w-full"
      >
        {zones.map((z) => <option key={z} value={z}>{z}</option>)}
      </select>
      <button
        type="submit"
        disabled={state.kind === "saving" || value === initial && state.kind !== "error"}
        className="btn btn-primary"
      >
        {state.kind === "saving" ? "Saving" : "Save timezone"}
      </button>
      <span role="status" className={`text-xs ${state.kind === "error" ? "text-danger" : "text-muted"}`}>
        {state.kind === "saved" && "Saved"}
        {state.kind === "error" && state.message}
      </span>
    </form>
  );
}
