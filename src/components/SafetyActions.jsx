import { useState } from "react";
import { Ban, Flag } from "lucide-react";
import { useApp } from "../context/store";
import { Modal } from "./UI";
import { REPORT_REASONS } from "../lib/marketplaceApi";

// "Report" and "Block" for another student, optionally about one listing.
// Reports go to the KostCycle admins; blocks are private to you.
export default function SafetyActions({ userId, listingId, name = "this student" }) {
  const { state, dispatch, notify } = useApp();
  const [open, setOpen] = useState(null); // "report" | "block" | null
  const [reason, setReason] = useState(REPORT_REASONS[0][0]);
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const me = state.currentUser?.id;
  if (!me || !userId || userId === me) return null;
  const blocked = state.blocked.includes(userId);
  const reported = state.reports.some(
    (r) =>
      r.reporter_id === me &&
      r.status === "OPEN" &&
      r.reported_user_id === userId &&
      (r.listing_id || null) === (listingId || null),
  );
  function show(kind) {
    setError("");
    setOpen(kind);
  }
  async function run(action, done) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await dispatch(action);
      setOpen(null);
      done(result);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="safety-actions">
      <button
        type="button"
        className="text-link"
        disabled={reported}
        onClick={() => show("report")}
      >
        <Flag size={15} /> {reported ? "Reported · under review" : "Report"}
      </button>
      <button
        type="button"
        className="text-link"
        onClick={() =>
          blocked
            ? run({ type: "unblock", userId }, () =>
                notify(`You unblocked ${name}.`),
              )
            : show("block")
        }
      >
        <Ban size={15} /> {blocked ? `Unblock ${name}` : `Block ${name}`}
      </button>
      {open === "report" && (
        <Modal
          title={listingId ? "Report this listing" : `Report ${name}`}
          onClose={() => !busy && setOpen(null)}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              run(
                { type: "report", userId, listingId, reason, details },
                ({ data }) =>
                  notify(
                    data?.hidden
                      ? "Thanks. This listing is now hidden while an admin reviews it."
                      : "Thanks. An admin will review your report.",
                  ),
              );
            }}
          >
            <fieldset className="report-reasons">
              <legend>What is wrong?</legend>
              {REPORT_REASONS.map(([value, label]) => (
                <label key={value} className={reason === value ? "chosen" : ""}>
                  <input
                    type="radio"
                    name="reason"
                    value={value}
                    checked={reason === value}
                    onChange={() => setReason(value)}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            <label className="field">
              Anything else? (optional)
              <textarea
                rows={3}
                maxLength={500}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                placeholder="e.g. Asked me to transfer money before meeting."
              />
            </label>
            <p className="small muted">
              Only KostCycle admins see reports. {name} is not told who
              reported them. If three students report the same listing, it is
              hidden until an admin checks it.
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="button primary full" disabled={busy}>
              {busy ? "Sending…" : "Send report"}
            </button>
          </form>
        </Modal>
      )}
      {open === "block" && (
        <Modal
          title={`Block ${name}?`}
          onClose={() => !busy && setOpen(null)}
        >
          <p>
            You won’t see their listings, and neither of you can reserve the
            other’s items or send messages. Any pickup still pending between
            you is cancelled. They are not notified, and you can unblock them
            from your profile.
          </p>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="button-row">
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => setOpen(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() =>
                run({ type: "block", userId }, ({ data }) =>
                  notify(
                    data
                      ? `Blocked. ${data} pending pickup${data === 1 ? " was" : "s were"} cancelled.`
                      : `You blocked ${name}.`,
                  ),
                )
              }
            >
              {busy ? "Blocking…" : "Block"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
