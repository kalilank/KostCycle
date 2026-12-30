import { useState } from "react";
import { Ban } from "lucide-react";
import { useApp } from "../context/store";

// Students you have blocked, with a way to undo it.
export default function BlockedList() {
  const { state, dispatch, notify } = useApp();
  const [busy, setBusy] = useState("");
  if (!state.blocked.length) return null;
  return (
    <section className="form-section blocked-list">
      <h2>
        <Ban size={19} /> Blocked students
      </h2>
      <p className="small muted">
        You don’t see their listings, and neither of you can reserve the
        other’s items or message each other.
      </p>
      <ul>
        {state.blocked.map((id) => {
          const name =
            state.profiles.find((p) => p.id === id)?.name || "Student";
          return (
            <li key={id}>
              <span>{name}</span>
              <button
                type="button"
                className="button secondary"
                disabled={busy === id}
                onClick={async () => {
                  setBusy(id);
                  try {
                    await dispatch({ type: "unblock", userId: id });
                    notify(`You unblocked ${name}.`);
                  } catch (e) {
                    notify(e.message);
                  } finally {
                    setBusy("");
                  }
                }}
              >
                Unblock
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
