export default function PreviousResultCard({ result, roundNumber }) {
  if (!result || result.roundNumber >= roundNumber) return null;
  return (
    <section aria-label={`Match ${result.roundNumber} result`} className="mt-2 rounded-lg border border-kb-line bg-white px-4 py-3 sm:px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-xs font-semibold text-slate-600">Last result · Match {result.roundNumber}</h2>
        <span className="text-xs font-semibold text-kb-accent">Final</span>
      </div>
      <p role="status" className="mt-1 text-sm font-bold text-kb-ink">{result.text}</p>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums text-slate-700">
        {result.teams.map(team => (
          <span key={team.short} title={team.name}><strong>{team.short}</strong> {team.runs}/{team.wickets} ({team.overs} ov)</span>
        ))}
      </div>
    </section>
  );
}
