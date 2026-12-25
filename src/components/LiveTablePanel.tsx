interface LiveTablePanelProps {
  liveUrl: string;
  deleting: boolean;
  onDelete: () => void;
}

/** The table itself: the link to come back to it, and the way to delete it. */
export function LiveTablePanel({ liveUrl, deleting, onDelete }: LiveTablePanelProps) {
  return (
    <section aria-labelledby="this-table-heading" className="card">
      <div className="card-head">
        <h2 id="this-table-heading">This table</h2>
      </div>
      <p className="mt-1 text-muted">
        Anyone with the link can change this table. Keep it to come back later. What you enter
        without a connection stays on this device and is saved when you are online again.
      </p>
      <p className="mt-3 break-all rounded-[var(--r-md)] bg-well px-3.5 py-3 text-[0.8125rem] leading-[1.125rem] [font-family:var(--mono)]">
        {liveUrl}
      </p>
      <button
        type="button"
        className="btn btn-danger mt-3 w-full"
        onClick={onDelete}
        disabled={deleting}
        aria-busy={deleting}
      >
        {deleting ? 'Deleting…' : 'Delete table'}
      </button>
    </section>
  );
}
